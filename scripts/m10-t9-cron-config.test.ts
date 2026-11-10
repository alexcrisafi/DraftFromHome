import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

// Acceptance test for M10-T9-AC18, config part (D-059, DEV-015): two Cron
// Triggers, the hourly reminders and the autopicks every 5 minutes. The
// dispatch on controller.cron is tested in the Workers runtime
// (apps/worker/test/m10-t9-cron.test.ts); wrangler.jsonc is read here, in Node, with
// wrangler's own config reader, as in m0-t5-config.test.ts.

const configPath = fileURLToPath(
  new URL("../apps/worker/wrangler.jsonc", import.meta.url),
);

describe("M10-T9 cron triggers", () => {
  it("M10-T9-AC18: wrangler.jsonc has exactly the crons 0 * * * * and */5 * * * *", () => {
    const config = unstable_readConfig(
      { config: configPath },
      { hideWarnings: true },
    );
    expect([...config.triggers.crons].sort()).toEqual(
      ["*/5 * * * *", "0 * * * *"].sort(),
    );
  });
});
