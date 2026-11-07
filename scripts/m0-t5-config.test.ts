import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

// Acceptance test for M0-T5-AC4, config part (D-020): the deployed Worker must
// never run dev-login or the fakes. wrangler.jsonc sets ENV=production and
// EXTERNALS=real; `npm run dev` and the tests override them with local/fake.
//
// The file is read with wrangler's own config reader, the same parser that
// deploy uses (JSONC with comments and trailing commas).

const configPath = fileURLToPath(
  new URL("../apps/worker/wrangler.jsonc", import.meta.url),
);

describe("M0-T5 Worker config", () => {
  it("M0-T5-AC4: wrangler.jsonc defaults are ENV=production and EXTERNALS=real", () => {
    const config = unstable_readConfig(
      { config: configPath },
      { hideWarnings: true },
    );

    expect(config.vars).toMatchObject({
      ENV: "production",
      EXTERNALS: "real",
    });
  });
});
