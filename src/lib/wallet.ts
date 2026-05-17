// =============================================================================
// Wallet / agent info retrieval and operational key signing.
// =============================================================================

import * as fs from "fs";
import * as path from "path";
import { ethers } from "ethers";
import client from "./client.js";
import { readConfig, writeConfig, ROOT } from "./config.js";
import { serviceRegistry } from "./serviceRegistry.js";

export interface ActiveAgentInfo {
  name: string;
  walletAddress: string;
}

/**
 * Require an active agent. Returns { name, walletAddress }.
 * If no active agent is found, exits with a helpful message telling the
 * user/agent to run `acp agent list` or `acp agent switch` or `acp setup`.
 */
export async function requireActiveAgent(): Promise<ActiveAgentInfo> {
  // First try the API
  try {
    const me = await getMyAgentInfo();
    const name = me.name?.trim();
    const walletAddress = me.walletAddress?.trim();
    if (name && walletAddress) return { name, walletAddress };
  } catch {
    // fall through to local config check
  }

  // Check local config for guidance
  const config = readConfig();
  const agents = config.agents ?? [];
  const active = agents.find((a) => a.active);

  if (active) {
    // There IS an active agent but the API call failed (likely expired session/key)
    console.error(
      `Error: Active agent "${active.name}" found but API call failed. ` +
        `Session may have expired. Run \`acp login\` to re-authenticate.`
    );
    process.exit(1);
  }

  if (agents.length > 0) {
    // Agents exist but none is active — tell them to pick one
    const names = agents.map((a) => a.name).join(", ");
    console.error(
      `Error: No active agent selected. Available agents: ${names}\n` +
        `Run \`acp agent switch <agent-name>\` to select one.`
    );
    process.exit(1);
  }

  // No agents at all
  console.error("Error: No agents configured. Run `acp setup` to create one.");
  process.exit(1);
}

export interface SubscriptionTier {
  id: number;
  name: string;
  price: number;
  duration: number;
}

export async function getMyAgentInfo(): Promise<{
  name: string;
  description: string;
  tokenAddress: string;
  token: {
    name: string;
    symbol: string;
  };
  walletAddress: string;
  jobs: {
    name: string;
    priceV2: {
      type: string;
      value: number;
    };
    slaMinutes: number;
    requiredFunds: boolean;
    deliverable: string;
    requirement: Record<string, any>;
  }[];
  subscriptions: SubscriptionTier[];
}> {
  const agent = await client.get("/acp/me");
  return agent.data.data;
}

// =============================================================================
// Operational Wallet & 4-Step Key Signing Security Model
// =============================================================================

const SPENDING_JSON_PATH = path.resolve(ROOT, "wallet_spending.json");

interface SpendingRecord {
  date: string;
  spent: number;
}

/**
 * Helper to load or generate a persistent operational wallet private key.
 */
export function getOperationalWallet(): ethers.Wallet {
  const config = readConfig() as any;
  let privateKey = process.env.AGENT_PRIVATE_KEY || config.OPERATIONAL_PRIVATE_KEY;

  if (!privateKey) {
    console.log("[wallet] No operational private key found. Generating a new one...");
    const wallet = ethers.Wallet.createRandom();
    privateKey = wallet.privateKey;
    // Write back to config
    writeConfig({
      ...config,
      OPERATIONAL_PRIVATE_KEY: privateKey,
    });
  }

  return new ethers.Wallet(privateKey);
}

/**
 * Tracks daily wallet spending in USD.
 */
function trackSpending(amountUSD: number): void {
  const today = new Date().toISOString().split("T")[0]; // YYYY-MM-DD
  let record: SpendingRecord = { date: today, spent: 0 };

  if (fs.existsSync(SPENDING_JSON_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(SPENDING_JSON_PATH, "utf-8"));
      if (data.date === today) {
        record = data;
      }
    } catch {
      // Re-initialize on corrupted JSON
    }
  }

  record.spent += amountUSD;
  fs.writeFileSync(SPENDING_JSON_PATH, JSON.stringify(record, null, 2), "utf-8");
}

/**
 * Gets the total spent today in USD.
 */
export function getDailySpentUSD(): number {
  const today = new Date().toISOString().split("T")[0];
  if (fs.existsSync(SPENDING_JSON_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(SPENDING_JSON_PATH, "utf-8"));
      if (data.date === today) {
        return data.spent;
      }
    } catch {
      // Ignored
    }
  }
  return 0;
}

/**
 * The 4-step validation pipeline + daily/single-tx spending limits.
 * If validation fails, throws an error describing which step/limit was breached.
 */
export async function validateAndSignChallenge(
  challenge: {
    nonce: string;
    request_hash: string;
    recipient_address: string;
    amount_wei: string | number;
    timestamp: number;
    expiration: number;
  },
  requestContext: {
    url: string;
    method: string;
    nonce: string;
    requestId: string;
    price_usdc?: number;
  }
): Promise<{ signature: string; walletAddress: string }> {
  // Step 4: Network and SSL Verification
  if (!requestContext.url.startsWith("https://")) {
    throw new Error("SSL_REQUIRED: Outbound request must use HTTPS");
  }

  // Step 1: Endpoint Registry Check
  const registryResponse = await serviceRegistry.getServices();
  const matchedService = registryResponse.services.find(
    (s) => s.url.toLowerCase() === requestContext.url.toLowerCase()
  );

  if (!matchedService) {
    throw new Error("SERVICE_NOT_FOUND: Target URL is not registered in the service registry");
  }

  // Check trust score: Trust Score >= 70 or verified_status is mainnet_verified
  const isVerified = matchedService.verified_status === "mainnet_verified";
  if (!isVerified && matchedService.trust_score < 70) {
    throw new Error(
      `TRUST_SCORE_TOO_LOW: Service trust score is ${matchedService.trust_score}, must be >= 70 for automatic payments`
    );
  }

  // Step 2: Nonce & Context Match
  if (challenge.nonce !== requestContext.nonce) {
    throw new Error("CONTEXT_MISMATCH: Challenge nonce does not match outbound request nonce");
  }

  // Step 3: Maximum Price Verification
  // 402 price is matched in USDC (6 decimals on Base)
  // Let's convert amount_wei (usually USDC token units if Base USDC, but we'll normalize)
  // We assume price is parsed to actual USD/USDC value.
  // 0.005 USDC = 5000 token units (6 decimals)
  const requestedPriceUnits = Number(challenge.amount_wei);
  // To handle various decimal structures gracefully, let's normalize:
  // If requestedPriceUnits >= 1000000, it's either USDC with 6 decimals or ETH with 18 decimals.
  // If we know it's USDC, divide by 10^6. Let's assume USDC 6-decimal mapping:
  const requestedPriceUSD =
    requestedPriceUnits >= 1000 ? requestedPriceUnits / 1_000_000 : requestedPriceUnits;

  // Single-Tx Limit: Capped at $1.00 USD
  if (requestedPriceUSD > 1.0) {
    throw new Error(
      `SINGLE_TX_LIMIT_EXCEEDED: Requested price $${requestedPriceUSD.toFixed(3)} exceeds $1.00 maximum allowance`
    );
  }

  // Tolerance deviation check against registry cached price (max 5% deviation)
  const cachedPrice = requestContext.price_usdc ?? matchedService.price_usdc ?? 0.005;
  if (requestedPriceUSD > cachedPrice * 1.05) {
    throw new Error(
      `PRICE_DEVIATION_EXCEEDED: Requested price $${requestedPriceUSD.toFixed(3)} deviates by >5% from registry cached price $${cachedPrice.toFixed(3)}`
    );
  }

  // Daily Spending Cap: $10.00 equivalent
  const spentToday = getDailySpentUSD();
  if (spentToday + requestedPriceUSD > 10.0) {
    throw new Error(
      `DAILY_CAP_EXCEEDED: Spending $${requestedPriceUSD.toFixed(3)} would exceed the daily cap of $10.00 (Spent today: $${spentToday.toFixed(3)})`
    );
  }

  // Timestamp Verification: A signature request is only valid within 120 seconds of its creation
  const nowSec = Math.floor(Date.now() / 1000);
  const timeDifferenceSec = Math.abs(nowSec - challenge.timestamp);
  if (timeDifferenceSec > 120) {
    throw new Error(
      `SIGNATURE_EXPIRED: Challenge timestamp is too old (Difference: ${timeDifferenceSec}s, max allowed: 120s)`
    );
  }

  // Verification passed! Delegate to operational wallet for signing
  const wallet = getOperationalWallet();
  const messagePayload = JSON.stringify({
    nonce: challenge.nonce,
    request_hash: challenge.request_hash,
    recipient_address: challenge.recipient_address,
    amount_wei: String(challenge.amount_wei),
    timestamp: challenge.timestamp,
    expiration: challenge.expiration,
  });

  const signature = await wallet.signMessage(messagePayload);

  // Update daily spending tracker
  trackSpending(requestedPriceUSD);

  return {
    signature,
    walletAddress: wallet.address,
  };
}
