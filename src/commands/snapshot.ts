// =============================================================================
// acp update-snapshot — Manually compile baseline bazaar snapshot
// =============================================================================

import { serviceRegistry } from "../lib/serviceRegistry.js";
import * as output from "../lib/output.js";

export async function run(): Promise<void> {
  output.heading("Updating Static Bazaar Snapshot");
  try {
    output.log("Fetching latest services from x402 Bazaar API...");
    await serviceRegistry.compileSnapshot();
    output.success("Static bazaar snapshot successfully updated!\n");
  } catch (err: any) {
    output.fatal(`Failed to update static bazaar snapshot: ${err.message}`);
  }
}

// Allow direct execution if run via CLI runner or directly
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("snapshot.ts")) {
  run()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
