# Specification: Private Key Signing Security Model (v1.0)

This document specifies the security controls, validation procedures, and threat mitigations for the local private key signing implementation within the Broker Bot x402 integration.

## 1. Threat Model & Risk Profile

### 1.1 In-Scope Threats

- **Adversarial 402 Spoofing**: An attacker intercepts a legitimate request or creates a malicious endpoint that returns a highly inflated `402 Payment Required` challenge, attempting to trick Broker Bot's interceptor into signing a transaction for more funds than authorized.
- **Signature Harvesting & Replay Attacks**: An adversary intercepts a valid payment signature signature and attempts to replay it to claim multiple payouts, or attempts to present a signature under different terms (e.g. higher price, different recipient).
- **Man-in-the-Middle (MITM) & DNS Hijacking**: An attacker redirects Broker Bot's outbound query to a malicious server, returning a spoofed 402 challenge.
- **TOCTOU (Time-of-Check to Time-of-Use)**: An endpoint changes the resource pricing between the time of discovery validation and actual request submission.

## 2. Request Validation Protocol (The Gating Layer)

Before the interceptor delegates any payload to the private key signing library (`wallet.ts`), the outbound context and the incoming challenge must pass a 4-step validation pipeline:

```mermaid
graph TD
    A[402 Challenge Received] --> B{Step 1: Endpoint Registry Check}
    B -- Failed --> Reject[Reject & Log Attack]
    B -- Passed --> C{Step 2: Nonce & Context Match}
    C -- Failed --> Reject
    C -- Passed --> D{Step 3: Maximum Price Verification}
    D -- Failed --> Reject
    D -- Passed --> E{Step 4: Network Verification}
    E -- Failed --> Reject
    E -- Passed --> Sign[Delegate to Wallet Sign]
```

### 2.1 Step 1: Endpoint Registry Check

- The target domain and full URL must match a verified entry in `serviceRegistry.ts`.
- Unregistered or new endpoints discovered ad-hoc are **never** auto-signed. They must first be crawled, indexed, and reach a status of `Verified` or `Elite` (Trust Score >= 70) before automatic key usage is unlocked.

### 2.2 Step 2: Nonce & Outbound Context Match

- Every outbound request generates a transient, single-use `Request-ID` (UUIDv4) and a cryptographically secure `nonce` stored in memory.
- The `402 Payment Required` response must include the matching `Request-ID` and `nonce` in its challenge payload. If they do not match, the response is discarded as an out-of-band injection.

### 2.3 Step 3: Maximum Price Verification

- The interceptor checks the price requested in the `PAYMENT-REQUIRED` header against:
  1.  The advertised price cached in `serviceRegistry.ts` (tolerance deviation <= 5%).
  2.  The global per-request spending limit defined in Broker Bot's configuration (`max_gas_per_tx_usd`).
- If the price exceeds the maximum limit or deviates significantly from cached expectations, the request is halted and escalated for manual approval.

### 2.4 Step 4: Network and SSL Verification

- All connections must be established over HTTPS with strict TLS validation. Self-signed or invalid certificates immediately abort the transaction.

## 3. Cryptographic Signature Scope & Anti-Replay

To prevent signature replay or tampering, the payment signature must be cryptographically bound to the unique request. The signed message payload must contain:

```json
{
  "nonce": "cryptographic_random_nonce_from_server",
  "request_hash": "SHA-256 hash of the original request body + headers",
  "recipient_address": "0x...",
  "amount_wei": "10000000000000",
  "timestamp": 1778937000,
  "expiration": 1778937300
}
```

- **Timestamp Verification**: A signature request is only valid within **120 seconds** of its creation. Older timestamps are rejected.
- **Request-Hash Binding**: Because the signature signs a hash of the original request body, an attacker cannot capture the signature and apply it to a different payload (e.g. requesting a larger dataset or exploiting a different query).

## 4. Wallet Controls and Spending Limits

To mitigate the impact of a compromised validator loop, strict wallet gating is implemented inside `wallet.ts`:

- **Daily Spending Cap (USD)**: The agent wallet has an absolute daily spending limit (e.g. $10.00 equivalent). Once reached, all signing requests are blocked until the next UTC day.
- **Single-Tx Limit**: Maximum allowance per single transaction is capped at $1.00.
- **Decoupled Agent Wallet**: The local private key controls an "operational wallet" with low balance. It is never allowed to interact with the main treasury wallet holding protocol assets.

## 5. Resilience & Fallback Handling

To guarantee 24/7 reliability even when the upstream x402 API (`x402-api.onrender.com`) is offline, rate-limited, or experiencing network partitions, the following resilience mechanisms are strictly mandated:

### 5.1 Stale-While-Revalidate Caching

- The `serviceRegistry.ts` operates on a 6-hour TTL cache refresh.
- If a background refresh attempt encounters an HTTP error (e.g., 500, 502, 503, 504) or timeout, the registry preserves the current database state and marks it as "Stale".
- Clients querying `/discover/x402` will be served the stale cache records with a header/metadata tag: `isStale: true`.

### 5.2 Health Monitoring & Circuit Breakers

- An active background worker polls the health of `x402-api.onrender.com` every 60 seconds (using lightweight HEAD/health requests).
- If **3 consecutive checks fail**, a circuit breaker trips. While tripped:
  - No external API sync is attempted.
  - The database degrades automatically to a safe **Static Fallback Dataset**.
- The breaker attempts self-reset (half-open) after 15 minutes by firing a single test health request.

### 5.3 Static Fallback Dataset & Priority Updates

- We compile a static snapshot of the x402 Bazaar directory (housing the 150+ verified base services) into `src/assets/bazaar_snapshot.json`.
- **Update Frequency**:
  - _Baseline_: Automatically compiled and updated weekly via a GitHub Actions CI pipeline.
  - _Priority_: Triggered manually or automatically via CI if a daily crawler detects a `>10%` change in the number of active services within a 24-hour window.
- **Manual Trigger**: Developers can manually trigger an immediate snapshot compilation via the package run command:
  ```bash
  npm run update-snapshot
  ```
- **Exposing Snapshot Age**: To ensure client agents know they are viewing stale baseline data, the API response body includes metadata revealing the snapshot status, e.g.:
  ```json
  {
    "snapshot_age_hours": 156,
    "is_stale_fallback": true
  }
  ```
- If the circuit breaker trips or the database cache is empty on cold start during API downtime, the system falls back to this static file so that service matching degrades gracefully rather than failing completely.

### 5.4 Rate-Limit Handlers & Backoff Recovery (HTTP 429)

- Outbound requests to Render API incorporate exponential backoff with randomized jitter.
- **Backoff Progression**: The retry delay progresses as follows:
  - Attempt 1: 1,000ms delay + 200ms random jitter.
  - Attempt 2: 2,000ms delay + 200ms random jitter.
  - Attempt 3: 4,000ms delay + 200ms random jitter.
  - Attempt 4: 8,000ms delay + 200ms random jitter.
- **Trip Threshold**: If rate limits persist after **10 consecutive sync attempts**, the health monitoring circuit breaker trips immediately, shifting matching to cache/static snapshots for 15 minutes.
