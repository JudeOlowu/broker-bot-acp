# Specification: Broker Bot Trust Score Algorithm (v1.0)

This document defines the algorithm used by Broker Bot to calculate the "Trust Score" for x402 services. The score is a dynamic indicator of a service's reliability, performance, and integrity.

## 1. Input Metrics (The Raw Signals)

| Metric                      | Definition                                                                      | Source                         |
| :-------------------------- | :------------------------------------------------------------------------------ | :----------------------------- |
| **Uptime (U)**              | Percentage of successful 'heartbeat' pings over the last 7 days.                | Broker Bot Crawler             |
| **Latency (L)**             | Average response time (ms) for successful pings.                                | Broker Bot Crawler             |
| **Transaction Success (S)** | Ratio of successful x402 handshakes to total attempts.                          | Broker Bot Payment Interceptor |
| **Complaint Volume (C)**    | Number of 'Malformed Response' or 'Service Failure' reports from client agents. | Broker Bot Feedback Loop       |
| **Recency (R)**             | Days since the service was first indexed (rewarding established services).      | Broker Bot Registry            |

## 2. Weighting & Calculation

The Trust Score (**T**) is a weighted average on a scale of **0–100**.

**Algorithm:**
`T = (S * 0.40) + (U * 0.30) + (L_norm * 0.15) + (R_norm * 0.10) - (C * 5)`

- **S (Transaction Success)**: 40% weight. The most critical signal.
- **U (Uptime)**: 30% weight. Measures availability.
- **L_norm (Normalized Latency)**: 15% weight. `100 * (1 - (AvgLatency / 2000ms))`. Max cap at 2000ms.
- **R_norm (Normalized Recency)**: 10% weight. Logarithmic scale favoring the first 30 days.
- **C (Complaints)**: Penalty. Each verified complaint subtracts 5 points from the total.

## 3. Anti-Gaming Mechanisms & Ping Budget

- **Poisson-Distributed Pings**: Verification pings are sent according to a Poisson process with an average rate of $\lambda = 4$ pings per day (mean 1 ping every 6 hours), with a randomized $\pm60$ minute jitter added to each scheduled event to prevent server-side fingerprinting or predictable scheduling optimizations.
- **Ping Budget & Volumetric Capping**: To protect our hosting and API budget limits, we partition the directory:
  - **Active Set (Top 50)**: Up to 50 services ranked by query volume over the past 7 days undergo the active Poisson ping verification schedule.
  - **Baseline Set (Rest of Directory)**: All other services receive a flat baseline trust score of `43` (the fallback x402 bazaar registry baseline) and do not trigger active outbound ping costs until their query volume triggers active promotion.
- **Sybil Resistance (Transaction Overlap Detection)**:
  - If two or more service endpoints exhibit a greater than `70%` wallet/transaction source overlap (suggesting a single entity cross-reviewing or self-funding clone listings), they are flagged as a Sybil cluster.
  - **Penalty**: A Sybil flag imposes an immediate flat penalty of `-50` points or results in absolute blacklisting if malicious wallet draining is verified.
- **Advanced Sybil Detection (Roadmap v1.1+)**:
  - _Clique Detection_: Build an on-chain transactional graph mapper. Flag mutual cliques where multiple registered provider wallets exhibit closed circular funding loops and overlap >50% mutually.
  - _Wallet Age Check_: Query Base network block explorers. Any service registered with a wallet age `<7 days` old exhibiting a transaction overlap `>60%` triggers an immediate **-75 point penalty**.
- **Proof of Service**: High Trust Scores (80+) require a minimum of 50 successfully processed x402 transactions recorded by the Broker Bot network.
- **Identity Pinning**: Services are tied to a unique x402 wallet address. If a service changes its endpoint but keeps its wallet, its score persists. If it changes its wallet, it is treated as a new (untrusted) service.

## 4. Score Decay

- Scores are recalculated every 6 hours.
- Inactivity Decay: If a service is unreachable for >24 hours, its score decays by 10 points per day until it reaches 0.

## 5. Trust Ranges

| Range      | Level         | Meaning                                                 |
| :--------- | :------------ | :------------------------------------------------------ |
| **90–100** | **Elite**     | Highly reliable, low latency, established reputation.   |
| **70–89**  | **Verified**  | Reliable for general use, meeting all basic SLAs.       |
| **40–69**  | **Uncertain** | New service or recent performance degradation.          |
| **0–39**   | **Untrusted** | High failure rate, persistent downtime, or blacklisted. |
