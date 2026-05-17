// =============================================================================
// Automated Test Suite for x402 Discovery & Payment Integration
// =============================================================================

import * as assert from "assert";
import { validateAndSignChallenge } from "../lib/wallet.js";
import { createX402Client } from "../lib/api.js";
import { serviceRegistry } from "../lib/serviceRegistry.js";
import { ethers } from "ethers";

async function runTests() {
  console.log("\n==================================================");
  console.log("x402 discovery & Matchmaking Upgrade Test Suite");
  console.log("==================================================");

  // Load the snapshot to make sure target service is available for step 1 check
  const reg = await serviceRegistry.getServices();
  console.log(`Loaded ${reg.services.length} services from registry.`);
  console.log("First 5 service URLs:");
  reg.services.slice(0, 5).forEach((s) => console.log(`  - ${s.url}`));

  const mockContext = {
    url: "https://cdp.bitcoinsapi.com/api/v1/fees/observatory/estimates",
    method: "GET",
    nonce: "test-nonce-123",
    requestId: "test-request-id-456",
  };

  const getValidChallenge = () => ({
    nonce: "test-nonce-123",
    request_hash: "0xabc123456789012345678901234567890123456789012345678901234567890f",
    recipient_address: "0xe166267c3648b5ca4419f2c58faed8cd4df87d54",
    amount_wei: "5000", // 0.005 USD (within limit and matches estimates registry price)
    timestamp: Math.floor(Date.now() / 1000),
    expiration: Math.floor(Date.now() / 1000) + 120,
  });

  // ---------------------------------------------------------------------------
  // Test 1: validateAndSignChallenge Success Path
  // ---------------------------------------------------------------------------
  console.log("\n[Test 1] validateAndSignChallenge — Success Path");
  try {
    const challenge = getValidChallenge();
    const result = await validateAndSignChallenge(challenge, mockContext);

    assert.ok(result.signature, "Should generate a non-empty signature");
    assert.ok(result.walletAddress, "Should return operational wallet address");

    // Cryptographic proof verification
    const messagePayload = JSON.stringify({
      nonce: challenge.nonce,
      request_hash: challenge.request_hash,
      recipient_address: challenge.recipient_address,
      amount_wei: String(challenge.amount_wei),
      timestamp: challenge.timestamp,
      expiration: challenge.expiration,
    });
    const recovered = ethers.verifyMessage(messagePayload, result.signature);
    assert.strictEqual(
      recovered.toLowerCase(),
      result.walletAddress.toLowerCase(),
      "Recovered address must match signing wallet address"
    );
    console.log("  => PASS: Challenge successfully validated and signed!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 2: validateAndSignChallenge — HTTPS Check (Step 4)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 2] validateAndSignChallenge — Network HTTPS Check (Step 4)");
  try {
    const challenge = getValidChallenge();
    const badContext = { ...mockContext, url: "http://cdp.bitcoinsapi.com/api" };
    await assert.rejects(
      validateAndSignChallenge(challenge, badContext),
      /SSL_REQUIRED/,
      "Should reject HTTP requests"
    );
    console.log("  => PASS: HTTP endpoints correctly blocked!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 3: validateAndSignChallenge — Registry Check (Step 1)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 3] validateAndSignChallenge — Service Registry Check (Step 1)");
  try {
    const challenge = getValidChallenge();
    const badContext = { ...mockContext, url: "https://unknown-service.com/api" };
    await assert.rejects(
      validateAndSignChallenge(challenge, badContext),
      /SERVICE_NOT_FOUND/,
      "Should reject unregistered endpoints"
    );
    console.log("  => PASS: Unregistered service correctly blocked!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 4: validateAndSignChallenge — Nonce Mismatch (Step 2)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 4] validateAndSignChallenge — Nonce Context Match (Step 2)");
  try {
    const challenge = getValidChallenge();
    const badContext = { ...mockContext, nonce: "wrong-nonce" };
    await assert.rejects(
      validateAndSignChallenge(challenge, badContext),
      /CONTEXT_MISMATCH/,
      "Should reject mismatched nonces"
    );
    console.log("  => PASS: Nonce mismatch correctly identified and blocked!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 5: validateAndSignChallenge — Single-Tx Price Limit (Step 3)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 5] validateAndSignChallenge — Single-Tx Price Cap ($1.00 USD) (Step 3)");
  try {
    const challenge = getValidChallenge();
    challenge.amount_wei = "1050000"; // $1.05 USD

    // Pass high price deviation limit context to bypass deviation and trigger single-tx limit
    const deviationsContext = { ...mockContext, price_usdc: 2.0 };
    await assert.rejects(
      validateAndSignChallenge(challenge, deviationsContext),
      /SINGLE_TX_LIMIT_EXCEEDED/,
      "Should reject payments exceeding $1.00 single transaction cap"
    );
    console.log("  => PASS: Single transaction spending limits enforced!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 6: validateAndSignChallenge — Price Deviation Check (Step 3)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 6] validateAndSignChallenge — Registry Price Deviation (Step 3)");
  try {
    const challenge = getValidChallenge();
    challenge.amount_wei = "6000"; // $0.006 USD, registry matches $0.005 USD (> 5% deviation)
    await assert.rejects(
      validateAndSignChallenge(challenge, mockContext),
      /PRICE_DEVIATION_EXCEEDED/,
      "Should reject payments deviating by >5% from registry cached price"
    );
    console.log("  => PASS: Price gouging and deviation checks enforced!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 7: validateAndSignChallenge — Challenge Timestamp Check (Step 3)
  // ---------------------------------------------------------------------------
  console.log("\n[Test 7] validateAndSignChallenge — Timestamp Verification");
  try {
    const challenge = getValidChallenge();
    challenge.timestamp = Math.floor(Date.now() / 1000) - 150; // 150s old
    await assert.rejects(
      validateAndSignChallenge(challenge, mockContext),
      /SIGNATURE_EXPIRED/,
      "Should reject expired challenges (> 120s old)"
    );
    console.log("  => PASS: Expired challenges correctly rejected!");
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  // ---------------------------------------------------------------------------
  // Test 8: createX402Client Axios Interceptor Integration
  // ---------------------------------------------------------------------------
  console.log("\n[Test 8] createX402Client — 402 Challenge-Retry E2E Integration");
  try {
    // Set up mock adapter inside Axios to simulate 402 payment required flow
    const customClient = createX402Client({
      adapter: async (config: any) => {
        if (!config._isRetry) {
          // Reject with a mock Axios 402 error structure to invoke the response error interceptor
          const err: any = new Error("Request failed with status code 402");
          err.config = config;
          err.response = {
            status: 402,
            statusText: "Payment Required",
            headers: {
              "x-challenge-nonce": config.headers["X-Nonce"],
              "x-challenge-request-hash":
                "0xabc123456789012345678901234567890123456789012345678901234567890f",
              "x-challenge-recipient-address": "0xe166267c3648b5ca4419f2c58faed8cd4df87d54",
              "x-challenge-amount-wei": "5000",
              "x-challenge-timestamp": String(Math.floor(Date.now() / 1000)),
              "x-challenge-expiration": String(Math.floor(Date.now() / 1000) + 120),
            },
            data: {},
            config,
          };
          return Promise.reject(err);
        } else {
          // Check that retry headers are properly configured
          assert.ok(
            config.headers["Authorization"],
            "Retry request must contain Authorization header"
          );
          assert.ok(
            config.headers["x402-Signature"],
            "Retry request must contain x402-Signature header"
          );
          assert.ok(config.headers["x402-Wallet"], "Retry request must contain x402-Wallet header");

          return {
            status: 200,
            statusText: "OK",
            headers: {},
            data: { success: true, payload: "Hello Satoshi Estimates!" },
            config,
          };
        }
      },
    });

    const response = await customClient.get(
      "https://cdp.bitcoinsapi.com/api/v1/fees/observatory/estimates"
    );
    assert.strictEqual(response.status, 200, "Should resolve to 200 OK after retry");
    assert.strictEqual(response.data.success, true, "Should receive successful data payload");
    assert.strictEqual(
      response.data.payload,
      "Hello Satoshi Estimates!",
      "Should receive expected data"
    );

    console.log(
      "  => PASS: Interceptor intercepted 402, generated signature, and resolved request successfully!"
    );
  } catch (err: any) {
    console.error("  => FAIL:", err);
    process.exit(1);
  }

  console.log("\n==================================================");
  console.log("All x402 Tests Passed Successfully! (8/8)");
  console.log("==================================================");
}

runTests().catch((e) => {
  console.error("Unhandle test failure:", e);
  process.exit(1);
});
