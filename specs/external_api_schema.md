# Specification: External API Schema & Interface Contract (v1.0)

This document defines the strict API schema for the `x402-discovery` service exposed by Broker Bot to downstream client agents. It outlines request shapes, success/error responses, and the detailed structure of the calculated Trust Score.

## 1. Discovery Endpoint Definition

- **Path**: `POST /discover/x402`
- **Content-Type**: `application/json`
- **Authentication**: Optional (supports standard ACP agent auth token if query volume limits apply)

## 2. Request Schema

Downstream client agents query Broker Bot using a structured JSON body.

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "X402DiscoveryRequest",
  "type": "OBJECT",
  "properties": {
    "query": {
      "type": "STRING",
      "description": "Natural language query describing the desired service, e.g., 'high-speed image classification'."
    },
    "filters": {
      "type": "OBJECT",
      "properties": {
        "minTrustScore": {
          "type": "INTEGER",
          "minimum": 0,
          "maximum": 100,
          "description": "Excludes endpoints below this trust score threshold."
        },
        "maxPriceUSD": {
          "type": "NUMBER",
          "description": "Filter by maximum price per transaction/request in USD equivalent."
        },
        "network": {
          "type": "STRING",
          "enum": ["base", "ethereum", "arbitrum"],
          "description": "Target blockchain network for the service provider."
        }
      },
      "additionalProperties": false
    },
    "limit": {
      "type": "INTEGER",
      "minimum": 1,
      "maximum": 50,
      "default": 10,
      "description": "Maximum number of returned service providers."
    }
  },
  "required": ["query"],
  "additionalProperties": false
}
```

## 3. Response Schema (Success)

On success, Broker Bot returns a list of matching service providers ranked by their computed Trust Score.

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "X402DiscoveryResponse",
  "type": "OBJECT",
  "properties": {
    "services": {
      "type": "ARRAY",
      "items": {
        "type": "OBJECT",
        "properties": {
          "id": {
            "type": "STRING",
            "description": "Unique identifier of the service provider."
          },
          "name": {
            "type": "STRING",
            "description": "Human-readable name of the service."
          },
          "endpoint": {
            "type": "STRING",
            "format": "uri",
            "description": "The exact URL endpoint that processes the x402 requests."
          },
          "walletAddress": {
            "type": "STRING",
            "pattern": "^0x[a-fA-F0-9]{40}$",
            "description": "On-chain recipient wallet for payments."
          },
          "pricing": {
            "type": "OBJECT",
            "properties": {
              "priceUSD": {
                "type": "NUMBER"
              },
              "token": {
                "type": "STRING",
                "description": "Ticker symbol of accepted payment token, e.g., 'USDC', 'ETH'."
              }
            },
            "required": ["priceUSD", "token"]
          },
          "trustScore": {
            "type": "INTEGER",
            "minimum": 0,
            "maximum": 100,
            "description": "The current dynamic trust ranking computed by Broker Bot."
          },
          "trustScoreDetails": {
            "type": "OBJECT",
            "properties": {
              "uptimePercent": { "type": "NUMBER" },
              "avgLatencyMs": { "type": "INTEGER" },
              "transactionSuccessRate": { "type": "NUMBER" },
              "registeredDays": { "type": "INTEGER" },
              "complaintsCount": { "type": "INTEGER" }
            },
            "required": [
              "uptimePercent",
              "avgLatencyMs",
              "transactionSuccessRate",
              "registeredDays",
              "complaintsCount"
            ]
          }
        },
        "required": [
          "id",
          "name",
          "endpoint",
          "walletAddress",
          "pricing",
          "trustScore",
          "trustScoreDetails"
        ]
      }
    }
  },
  "required": ["services"]
}
```

## 4. Response Schema (Error)

Standardized HTTP error responses are returned when queries fail.

```json
{
  "error": {
    "code": "INVALID_QUERY_PARAMETERS",
    "message": "The minimum trust score cannot exceed 100.",
    "details": [
      {
        "field": "filters.minTrustScore",
        "issue": "must be less than or equal to 100"
      }
    ]
  }
}
```

Common Error Codes:

- `INVALID_QUERY_PARAMETERS` (HTTP 400)
- `RATE_LIMIT_EXCEEDED` (HTTP 429)
- `INTERNAL_ROUTING_FAILURE` (HTTP 500)
