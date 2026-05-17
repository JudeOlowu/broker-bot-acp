# Specification: Service Matching Strategy (v1.0)

To guarantee high efficiency and maintain a sub-200ms p99 query latency target, Broker Bot employs a hybrid keyword-semantic service matching engine. We explicitly defer expensive LLM-based routing to v1.2, focusing instead on a robust, deterministic hybrid model for v1.0.

---

## 1. The Hybrid Match Pipeline

Every query received by the `/discover/x402` endpoint is processed through a three-stage matching pipeline:

```mermaid
graph TD
    A[Incoming Query] --> B[Stage 1: Keyword Exact Filter]
    B -- Matches Found >= 3 --> Return[Return Results]
    B -- Matches < 3 --> C[Stage 2: Semantic Fuzzy Search]
    C -- Matches Found --> Return
    C -- No Matches --> D[Stage 3: Graceful Degraded Match]
    D --> Return
```

---

## 2. Technical Pipeline Breakdown

### 2.1 Stage 1: Exact Keyword Filtering (Fast & Cheap)

- **Action**: Performs exact token matching against service `name`, `tags`, and specific query terms.
- **Indexing**: The cache indexes all tags and names in lowercase maps upon startup/sync.
- **Latency**: `<5ms`.
- **Coverage**: Catches standard queries (e.g. "finance", "bitcoin", "social", "reddit").

### 2.2 Stage 2: Semantic Fuzzy Matching (BM25 / TF-IDF)

If keyword filters return fewer than 3 results, the fuzzy engine is invoked:

- **Method**: A lightweight, in-memory BM25 (Best Matching 25) text relevance algorithm runs on the `description` and `required_parameters` fields.
- **Embedding Alternative**: We use a fast, local embedding layer (using a lightweight WASM/JS model or local cosine similarity calculation on term frequencies) rather than hitting external OpenAI/Cohere API endpoints. This protects our API budget and guarantees speed.
- **Latency**: `<30ms`.

### 2.3 Stage 3: Graceful Degraded Fallbacks

If a query returns zero results because the user's constraints (e.g. `minTrustScore` or `maxPriceUSD`) are too tight:

- **Behavior**: Rather than returning an empty list, the engine relaxes the filters automatically.
- **Response Payload**: It returns the closest matching services but flags the specific breached constraint, e.g.:
  ```json
  {
    "id": "...",
    "name": "Satoshi Block Explainer",
    "warning": "Exceeds maxPriceUSD constraint of 0.005 (Service price: 0.01)"
  }
  ```
  This informs client agents how they can adjust their parameters to transact successfully.

---

## 3. Concrete Edge Case Matching Test

To verify the constraint relaxation behavior under tight parameters, Phase 4 includes the following target validation test:

### 3.1 Scenario: "Under Budget Request"

- **Query**: `"sentiment analysis under 0.001 USDC"`
- **User Constraints**: `maxPriceUSD: 0.001`
- **Directory State**: The cheapest match is `SentimentAlpha.ai` priced at `0.015 USDC`.
- **Expected Engine Behavior**:
  1.  Stage 1 and 2 return `SentimentAlpha.ai` as highly relevant but filtered due to the `maxPriceUSD` constraint.
  2.  Stage 3 catches the empty output, relaxes the filter, and serves the match with a explicit warning code.
- **Expected JSON Response**:
  ```json
  {
    "results": [
      {
        "id": "07160bd9-9e27-4c9b-a5c5-ebba0a0e869f",
        "name": "SentimentAlpha.ai",
        "endpoint": "https://sentimentalpha.ai/v1/narrative-alpha",
        "price_usdc": 0.015,
        "warning": "PRICE_EXCEEDED: Requested 0.001, closest match 0.015"
      }
    ],
    "constraint_violations": ["price"]
  }
  ```
