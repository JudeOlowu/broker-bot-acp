import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import axios from "axios";
import { fetchBazaarDirectory, type BazaarService } from "./bazaarFetcher.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServiceRegistryResponse {
  services: BazaarService[];
  isStale: boolean;
  is_stale_fallback?: boolean;
  snapshot_age_hours?: number;
}

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF-OPEN";

class ServiceRegistry {
  private servicesCache: BazaarService[] = [];
  private cacheTimestamp: number = 0;
  private isCacheStale: boolean = false;
  private ttlMs = 6 * 60 * 60 * 1000; // 6 hours

  // Circuit Breaker
  private cbState: CircuitBreakerState = "CLOSED";
  private consecutiveFailures: number = 0;
  private trippedTime: number = 0;
  private cbOpenDurationMs = 15 * 60 * 1000; // 15 minutes

  // Background Health Check
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private isSyncing = false;
  private activeSyncPromise: Promise<void> | null = null;

  private snapshotPath = path.resolve(__dirname, "..", "assets", "bazaar_snapshot.json");

  constructor() {
    // Initial sync attempt in background
    this.syncWithBazaar().catch((err) => {
      console.warn("[serviceRegistry] Initial sync failed:", err.message);
    });
  }

  /**
   * Get all service listings, handles cache logic and circuit breaker fallbacks.
   */
  public async getServices(): Promise<ServiceRegistryResponse> {
    const now = Date.now();

    // Check circuit breaker status
    this.checkCircuitBreakerReset();

    if (this.cbState === "OPEN") {
      // Circuit breaker is OPEN, degrade gracefully to stale cache or static snapshot
      return this.getFallbackResponse();
    }

    // If cache is empty, wait for an initial sync (or use fallback if it fails)
    if (this.servicesCache.length === 0) {
      try {
        await this.syncWithBazaar();
      } catch (err) {
        return this.getFallbackResponse();
      }
    }

    // Stale-While-Revalidate logic
    const cacheAge = now - this.cacheTimestamp;
    if (cacheAge > this.ttlMs) {
      console.log(
        "[serviceRegistry] Cache expired, returning stale and triggering background refresh"
      );
      this.isCacheStale = true;
      // Trigger background sync, do not wait for it
      this.syncWithBazaar().catch((err) => {
        console.error("[serviceRegistry] Background sync failed:", err.message);
      });
      return {
        services: this.servicesCache,
        isStale: true,
      };
    }

    return {
      services: this.servicesCache,
      isStale: this.isCacheStale,
    };
  }

  /**
   * Force an immediate cache sync.
   */
  public async forceSync(): Promise<void> {
    await this.syncWithBazaar();
  }

  /**
   * Perform background health checks every 60 seconds.
   */
  public startHealthCheck(intervalMs: number = 60000): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
    this.healthCheckInterval = setInterval(async () => {
      await this.runHealthCheck();
    }, intervalMs);
  }

  /**
   * Stop background health checks.
   */
  public stopHealthCheck(): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  /**
   * Get the current circuit breaker status for debugging/logging.
   */
  public getCircuitBreakerStatus() {
    return {
      state: this.cbState,
      consecutiveFailures: this.consecutiveFailures,
      trippedTime: this.trippedTime,
    };
  }

  /**
   * Compile and update the static snapshot file from live API.
   */
  public async compileSnapshot(): Promise<void> {
    console.log("[serviceRegistry] Compiling static bazaar snapshot...");
    const services = await fetchBazaarDirectory();
    if (services && services.length > 0) {
      // Ensure folder exists
      const dir = path.dirname(this.snapshotPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.snapshotPath, JSON.stringify(services, null, 2), "utf-8");
      console.log(
        `[serviceRegistry] Successfully compiled snapshot of ${services.length} services to ${this.snapshotPath}`
      );
    } else {
      throw new Error("No services retrieved to build snapshot");
    }
  }

  // --- Private Helpers ---

  private async syncWithBazaar(): Promise<void> {
    if (this.activeSyncPromise) {
      return this.activeSyncPromise;
    }

    this.activeSyncPromise = (async () => {
      this.isSyncing = true;
      try {
        console.log("[serviceRegistry] Syncing with x402 Bazaar API...");
        const services = await fetchBazaarDirectory((attempt, err) => {
          console.warn(`[serviceRegistry] Fetch attempt ${attempt} failed: ${err.message}`);
        });

        this.servicesCache = services;
        this.cacheTimestamp = Date.now();
        this.isCacheStale = false;
        this.consecutiveFailures = 0;

        if (this.cbState === "HALF-OPEN") {
          console.log("[serviceRegistry] Health restored. Closing circuit breaker.");
          this.cbState = "CLOSED";
        }
        console.log(`[serviceRegistry] Sync complete. Indexed ${services.length} services.`);
      } catch (err: any) {
        this.handleSyncFailure(err);
        throw err;
      } finally {
        this.isSyncing = false;
        this.activeSyncPromise = null;
      }
    })();

    return this.activeSyncPromise;
  }

  private handleSyncFailure(err: any): void {
    this.consecutiveFailures++;
    console.error(`[serviceRegistry] Sync failure #${this.consecutiveFailures}: ${err.message}`);

    if (this.cbState === "CLOSED" && this.consecutiveFailures >= 3) {
      this.tripCircuitBreaker();
    } else if (this.cbState === "HALF-OPEN") {
      this.tripCircuitBreaker();
    }
  }

  private tripCircuitBreaker(): void {
    console.error("[serviceRegistry] Circuit breaker tripped! Transitioning to OPEN.");
    this.cbState = "OPEN";
    this.trippedTime = Date.now();
  }

  private checkCircuitBreakerReset(): void {
    if (this.cbState === "OPEN") {
      const elapsed = Date.now() - this.trippedTime;
      if (elapsed >= this.cbOpenDurationMs) {
        console.log(
          "[serviceRegistry] Cooldown period finished. Testing health in HALF-OPEN state."
        );
        this.cbState = "HALF-OPEN";
      }
    }
  }

  private async runHealthCheck(): Promise<void> {
    this.checkCircuitBreakerReset();

    if (this.cbState === "OPEN") {
      console.log("[serviceRegistry] Health check skipped. Circuit breaker is OPEN.");
      return;
    }

    try {
      // Small probe request to confirm API health
      await axios.get("https://x402-api.onrender.com/api/services", {
        params: { page: 1, limit: 1 },
        timeout: 5000,
      });

      if (this.cbState === "HALF-OPEN") {
        console.log(
          "[serviceRegistry] Health check probe succeeded in HALF-OPEN. Closing circuit."
        );
        this.cbState = "CLOSED";
        this.consecutiveFailures = 0;
        // Trigger sync
        this.syncWithBazaar().catch(() => {});
      } else {
        // Normal success in CLOSED
        this.consecutiveFailures = 0;
      }
    } catch (err: any) {
      console.warn(`[serviceRegistry] Health check probe failed: ${err.message}`);
      this.handleSyncFailure(err);
    }
  }

  private getFallbackResponse(): ServiceRegistryResponse {
    // If we have stale cache, use it
    if (this.servicesCache.length > 0) {
      return {
        services: this.servicesCache,
        isStale: true,
      };
    }

    // If cache is completely empty (cold start + API down), read from the static snapshot
    if (fs.existsSync(this.snapshotPath)) {
      try {
        const stats = fs.statSync(this.snapshotPath);
        const snapshotAgeHours = Math.round((Date.now() - stats.mtimeMs) / (3600 * 1000));
        const data: BazaarService[] = JSON.parse(fs.readFileSync(this.snapshotPath, "utf-8"));

        // Append warning tag fallback to each fallback service
        const fallbackServices = data.map((service) => ({
          ...service,
          warning: "FALLBACK_SNAPSHOT: Served from offline static snapshot",
        }));

        return {
          services: fallbackServices,
          isStale: true,
          is_stale_fallback: true,
          snapshot_age_hours: snapshotAgeHours,
        };
      } catch (err: any) {
        console.error("[serviceRegistry] Error loading static snapshot:", err.message);
      }
    }

    return {
      services: [],
      isStale: true,
      is_stale_fallback: true,
      snapshot_age_hours: 999, // Unknown age
    };
  }
}

export const serviceRegistry = new ServiceRegistry();
