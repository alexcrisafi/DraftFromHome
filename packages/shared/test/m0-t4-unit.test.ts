import { describe, expect, it } from "vitest";
import { SHARED_NAME } from "../src/index";

// Acceptance test for M0-T4 (test harness): `npm run test:unit` runs the
// shared package tests with Vitest in Node. No Node types here: the package
// tsconfig has `types: []`, so the Node check reads `process` through a
// narrow type.

describe("M0-T4 unit harness (shared)", () => {
  it("M0-T4-AC1: shared tests run in Node with Vitest", () => {
    const nodeVersion = (
      globalThis as { process?: { versions?: { node?: unknown } } }
    ).process?.versions?.node;

    expect(typeof nodeVersion).toBe("string");
    expect(SHARED_NAME).toBe("mtg-draft-shared");
  });
});
