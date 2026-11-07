import { describe, expect, it } from "vitest";
import { ENGINE_NAME } from "../src/index";

// Acceptance test for M0-T4 (test harness): `npm run test:unit` runs the
// engine tests with Vitest in Node. No Node types here: the package tsconfig
// has `types: []`, so the Node check reads `process` through a narrow type.

describe("M0-T4 unit harness (engine)", () => {
  it("M0-T4-AC1: engine tests run in Node with Vitest", () => {
    const nodeVersion = (
      globalThis as { process?: { versions?: { node?: unknown } } }
    ).process?.versions?.node;

    expect(typeof nodeVersion).toBe("string");
    expect(ENGINE_NAME).toBe("mtg-draft-engine");
  });
});
