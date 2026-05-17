import axios from "axios";

export interface BazaarService {
  id: string;
  name: string;
  url: string;
  price_usdc: number;
  description: string;
  owner_address: string;
  tags: string[];
  verified_status: string;
  status: string;
  trust_score: number;
  last_checked_at?: string;
  required_parameters?: Record<string, any> | null;
  [key: string]: any;
}

const BAZAAR_API_URL = "https://x402-api.onrender.com/api/services";

/**
 * Wait for a specified number of milliseconds.
 */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch all pages from the x402 Bazaar API with robust retry and exponential backoff.
 */
export async function fetchBazaarDirectory(
  onAttemptFailure?: (attempt: number, error: any) => void
): Promise<BazaarService[]> {
  const allServices: BazaarService[] = [];
  let page = 1;
  let totalPages = 1;

  // Outer loop to handle paginated retrieval
  while (page <= totalPages) {
    let success = false;
    let attempt = 0;
    const maxAttempts = 10;
    let lastError: any;

    while (attempt < maxAttempts) {
      attempt++;
      try {
        const response = await axios.get(BAZAAR_API_URL, {
          params: { page, limit: 50 },
          timeout: 10000, // 10s timeout
        });

        if (response.data && Array.isArray(response.data.data)) {
          allServices.push(...response.data.data);
          if (response.data.pagination && response.data.pagination.pages) {
            totalPages = response.data.pagination.pages;
          }
          success = true;
          break;
        } else {
          throw new Error("Invalid API response format");
        }
      } catch (err: any) {
        lastError = err;
        if (onAttemptFailure) {
          onAttemptFailure(attempt, err);
        }

        if (attempt >= maxAttempts) {
          break;
        }

        // Backoff progression:
        // Attempt 1: 1000ms + jitter
        // Attempt 2: 2000ms + jitter
        // Attempt 3: 4000ms + jitter
        // Attempt 4+: 8000ms + jitter (capped)
        const baseDelay = Math.min(8000, 1000 * Math.pow(2, attempt - 1));
        const jitter = Math.random() * 200; // 200ms random jitter
        await delay(baseDelay + jitter);
      }
    }

    if (!success) {
      throw lastError || new Error(`Failed to fetch page ${page} after ${maxAttempts} attempts`);
    }

    page++;
  }

  return allServices;
}
