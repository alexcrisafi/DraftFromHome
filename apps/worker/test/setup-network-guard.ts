import { afterEach } from "vitest";
import { installNetworkGuard, takeBlockedRequests } from "./network-guard";

// First setup file of test:int (D-019): blocks real external hosts in every
// integration test file.
installNetworkGuard();

// A blocked request fails the test even if the code caught the error.
afterEach(() => {
  const blocked = takeBlockedRequests();
  if (blocked.length > 0) {
    throw new Error(
      `Test made blocked network requests: ${blocked.join(", ")}. ` +
        "Use a fake; allowed hosts are in apps/worker/test/network-allowlist.ts.",
    );
  }
});
