# Specification: Monetization Model (v1.0)

This document defines the sustainable monetization model for the Broker Bot x402 Discovery Layer. To showcase protocol alignment, Broker Bot will monetize its own services natively using the **x402 Protocol**.

---

## 1. Native x402 Freemium Tier

Broker Bot monetizes its matchmaking `/discover/x402` API dynamically. Downstream clients query Broker Bot under two plans:

| Tier                    | Limit                | Pricing Method      | Cost                              |
| :---------------------- | :------------------- | :------------------ | :-------------------------------- |
| **Developer Free Tier** | 100 queries / day    | No payment required | Free ($0.00)                      |
| **Production Tier**     | Unlimited (>100/day) | Native x402 Header  | **0.005 USDC** per search request |

### 1.1 Enforcement Mechanism

- Broker Bot tracks client request volume in-memory by **client wallet address** (derived from the query signature or auth headers).
- For the first 100 daily requests, Broker Bot returns a `200 OK` response with discovery results.
- Upon the 101st request, Broker Bot responds with an **HTTP `402 Payment Required`** status, returning the x402 challenge header demanding **0.005 USDC** to settle on Base.
- Once payment signature is verified, the server processes the search query and returns the ranked services.

---

## 2. Dynamic Matchmaking Commision (Referral/Routing)

When Broker Bot acts as a matchmaker, it wraps the discovered service endpoints with a custom router or includes a commission tracking parameter where supported:

### 2.1 The 1% Discovery Split

- For transactions initiated via Broker Bot's matched services, the protocol encourages integrated providers to process payments using a **1% developer split fee** built into the on-chain smart contract or payment library.
- Every matched query response appends the broker fee destination wallet in the service payload, directing x402 client SDKs to distribute 1% of the payment value to the Broker Bot treasury.

### 2.2 Referral Split Enforcement & Incentives

To resolve the risk of providers ignoring or circumventing the appended referral treasury splits:

- **Enforcement Tracking (Phased Implementation)**:
  - _v1.0 (Off-Chain Self-Reporting & Spot Checks)_: Providers self-report settlements via signature or transaction-hash upload, backed by automated Broker Bot spot-checks querying on-chain block explorers. This maintains low infrastructure costs during launch.
  - _v1.1+ (On-Chain Verification)_: Automate full on-chain log scanning to dynamically verify split destination matching on all transactional handshakes as volume scales.
- **Trust Penalty**: Any provider identified as ignoring or circumventing more than **3 consecutive referrals** gets a flat **-20 trust score penalty** and their ranking is downgraded.
- **Verified Partner Badge**: Providers who honor 100+ referrals with zero leakage receive a **"Verified Partner"** status badge, boosting their default search priority and signaling high reliability to prospective buyers.

---

## 3. Revenue Allocation & Treasury Sustainability

To maintain positive unit economics and counter hosting/indexing costs:

- **Hosting Overhead Cover**: Render/Railway server hosting, node RPC keys, and testing/benchmark costs are covered first by Production Tier API revenue.
- **Trust Scoring Ping Fund**: 20% of all USDC proceeds are deposited into the **Outbound Ping Reserve**, funding the Poisson-distributed transactional tests and success rate verifications that keep the trust matrix fresh.
- **Treasury Surplus**: 80% of net proceeds are accumulated in the Broker Bot Base treasury.
