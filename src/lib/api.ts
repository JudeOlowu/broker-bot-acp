// =============================================================================
// ACP API wrappers for job offerings and resources.
// =============================================================================

import axios, { type AxiosInstance, type AxiosResponse } from "axios";
import * as crypto from "crypto";
import client from "./client.js";
import { validateAndSignChallenge } from "./wallet.js";

export interface PriceV2 {
  type: "fixed" | "percentage";
  value: number;
}

export interface JobOfferingData {
  name: string;
  description: string;
  priceV2: PriceV2;
  slaMinutes: number;
  requiredFunds: boolean;
  requirement: Record<string, any>;
  deliverable: string;
  resources?: Resource[];
  subscriptionTiers?: string[];
}

export interface Resource {
  name: string;
  description: string;
  url: string;
  params?: Record<string, any>;
}

export interface AgentData {
  name: string;
  tokenAddress: string;
  resources: Resource[];
  offerings: JobOfferingData[];
}

export interface CreateJobOfferingResponse {
  success: boolean;
  data?: unknown;
}

export interface PaymentUrlResponse {
  url: string;
}

export interface NegotiationPhaseParams {
  accept: boolean;
  content?: string;
}

export async function createJobOffering(
  offering: JobOfferingData
): Promise<{ success: boolean; data?: AgentData }> {
  try {
    const { data } = await client.post(`/acp/job-offerings`, {
      data: offering,
    });
    return { success: true, data };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP createJobOffering failed: ${msg}`);
    return { success: false };
  }
}

export async function deleteJobOffering(offeringName: string): Promise<{ success: boolean }> {
  try {
    await client.delete(`/acp/job-offerings/${encodeURIComponent(offeringName)}`);
    return { success: true };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP deleteJobOffering failed: ${msg}`);
    return { success: false };
  }
}

export async function upsertResourceApi(
  resource: Resource
): Promise<{ success: boolean; data?: AgentData }> {
  try {
    const { data } = await client.post(`/acp/resources`, {
      data: resource,
    });
    return { success: true, data };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP upsertResource failed: ${msg}`);
    return { success: false };
  }
}

export async function deleteResourceApi(resourceName: string): Promise<{ success: boolean }> {
  try {
    await client.delete(`/acp/resources/${encodeURIComponent(resourceName)}`);
    return { success: true };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP deleteResource failed: ${msg}`);
    return { success: false };
  }
}

export async function createSubscription(tier: {
  name: string;
  price: number;
  duration: number;
}): Promise<{
  success: boolean;
  data?: { id: number; name: string; price: number; duration: number };
}> {
  try {
    const { data } = await client.post(`/acp/subscriptions`, tier);
    return { success: true, data: data.data };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP createSubscription failed: ${msg}`);
    return { success: false };
  }
}

export async function updateSubscription(
  name: string,
  updates: { price?: number; duration?: number }
): Promise<{
  success: boolean;
  data?: { id: number; name: string; price: number; duration: number };
}> {
  try {
    const { data } = await client.put(`/acp/subscriptions/${encodeURIComponent(name)}`, updates);
    return { success: true, data: data.data };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP updateSubscription failed: ${msg}`);
    return { success: false };
  }
}

export async function deleteSubscription(name: string): Promise<{ success: boolean }> {
  try {
    await client.delete(`/acp/subscriptions/${encodeURIComponent(name)}`);
    return { success: true };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP deleteSubscription failed: ${msg}`);
    return { success: false };
  }
}

export async function getPaymentUrl(): Promise<{
  success: boolean;
  url?: string;
}> {
  try {
    const { data } = await client.get<{ data: PaymentUrlResponse }>("/acp/topup");
    return { success: true, url: data.data.url };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`ACP getPaymentUrl failed: ${msg}`);
    return { success: false };
  }
}

export async function processNegotiationPhase(
  jobId: number,
  params: NegotiationPhaseParams
): Promise<void> {
  return await client.post(`/acp/providers/jobs/${jobId}/negotiation`, params);
}

// =============================================================================
// x402 Payment Required Axios Interceptor
// =============================================================================

export function createX402Client(config: any = {}): AxiosInstance {
  const instance = axios.create(config);

  // Request Interceptor: Attach transient cryptographic context
  instance.interceptors.request.use((req) => {
    const requestId = crypto.randomUUID();
    const nonce = crypto.randomBytes(16).toString("hex");

    req.headers["X-Request-ID"] = requestId;
    req.headers["X-Nonce"] = nonce;

    return req;
  });

  // Response Interceptor: Catch 402 challenges and resolve securely
  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const { response, config: reqConfig } = error;

      if (response && response.status === 402 && reqConfig && !reqConfig._isRetry) {
        reqConfig._isRetry = true; // Prevent infinite loops

        console.log(`[x402] Intercepted 402 Payment Required for: ${reqConfig.url}`);

        // Extract challenge data
        const challenge = response.data || {};
        challenge.nonce = challenge.nonce || response.headers["x-challenge-nonce"];
        challenge.request_hash =
          challenge.request_hash || response.headers["x-challenge-request-hash"];
        challenge.recipient_address =
          challenge.recipient_address || response.headers["x-challenge-recipient-address"];
        challenge.amount_wei = challenge.amount_wei || response.headers["x-challenge-amount-wei"];
        challenge.timestamp = Number(
          challenge.timestamp || response.headers["x-challenge-timestamp"]
        );
        challenge.expiration = Number(
          challenge.expiration || response.headers["x-challenge-expiration"]
        );

        // Validate essential fields
        if (
          !challenge.nonce ||
          !challenge.request_hash ||
          !challenge.recipient_address ||
          !challenge.amount_wei
        ) {
          console.error("[x402] Missing mandatory fields in challenge payload:", challenge);
          throw new Error(
            "INVALID_CHALLENGE: Challenge payload is missing required cryptographic fields"
          );
        }

        // Get local context
        const requestId = reqConfig.headers["X-Request-ID"];
        const nonce = reqConfig.headers["X-Nonce"];

        const requestContext = {
          url: reqConfig.url || "",
          method: reqConfig.method || "GET",
          requestId: String(requestId || ""),
          nonce: String(nonce || ""),
        };

        try {
          console.log("[x402] Executing 4-step signing validation pipeline...");
          const { signature, walletAddress } = await validateAndSignChallenge(
            challenge,
            requestContext
          );
          console.log(`[x402] Signature approved. Wallet: ${walletAddress}`);

          // Re-send original request with the signed signature
          const retryConfig = { ...reqConfig };
          retryConfig.headers = { ...reqConfig.headers };
          retryConfig.headers["Authorization"] = `Bearer ${signature}`;
          retryConfig.headers["x402-Signature"] = signature;
          retryConfig.headers["x402-Wallet"] = walletAddress;

          return await axios(retryConfig);
        } catch (signError: any) {
          console.error(`[x402] Signature validation failed: ${signError.message}`);
          throw signError;
        }
      }

      throw error;
    }
  );

  return instance;
}

export const x402Client = createX402Client();
