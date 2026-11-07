import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Acceptance tests for M1-T1-AC4: the engine does not use Math.random.
// D-027: purity lint rules on packages/engine/src (no Math.random, crypto,
// Date.now, new Date()). The test lives in scripts/ to have Node types.
//
// The bypass fixtures go through `lintText` with a virtual path inside
// packages/engine/src, so the engine config applies. No file is written.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const fixturePath = join(repoRoot, "packages/engine/src/__purity_fixture__.ts");

const PURITY_RULES = new Set([
  "no-restricted-properties",
  "no-restricted-globals",
  "no-restricted-syntax",
]);

const ERROR = 2;

function createEslint(): ESLint {
  return new ESLint({ cwd: repoRoot, allowInlineConfig: false });
}

function purityErrors(results: readonly ESLint.LintResult[]) {
  return results.flatMap((result) =>
    result.messages
      .filter(
        (message) =>
          message.severity === ERROR &&
          message.ruleId !== null &&
          PURITY_RULES.has(message.ruleId),
      )
      .map((message) => ({
        file: result.filePath,
        ruleId: message.ruleId,
        line: message.line,
        message: message.message,
      })),
  );
}

async function lintFixture(code: string): Promise<ESLint.LintResult[]> {
  return createEslint().lintText(code, { filePath: fixturePath });
}

const BYPASSES: readonly string[] = [
  "Math.random();",
  'Math["random"]();',
  "const { random } = Math;",
  "const { random: r } = Math;",
  "globalThis.Math.random();",
  "const M = Math;\nM.random();",
  'Math["ran" + "dom"]();',
  "crypto.getRandomValues(new Uint8Array(4));",
  "Date.now();",
  "new Date();",
];

describe("M1-T1 engine purity", () => {
  it("M1-T1-AC4: engine sources pass the purity lint rules", async () => {
    const results = await createEslint().lintFiles([
      "packages/engine/src/**/*.ts",
    ]);

    const linted = results.map((result) => result.filePath);
    expect(
      linted.some((file) => file.endsWith(join("engine", "src", "random.ts"))),
    ).toBe(true);
    expect(purityErrors(results)).toEqual([]);
  });

  it.each(BYPASSES)(
    "M1-T1-AC4: the purity rules catch every bypass (%s)",
    async (code) => {
      const results = await lintFixture(code);
      expect(results).toHaveLength(1);
      expect(purityErrors(results).length).toBeGreaterThanOrEqual(1);
    },
  );

  it("M1-T1-AC4: the purity rules allow deterministic Math and Date", async () => {
    const results = await lintFixture(
      "export const x = Math.imul(1, 2) + new Date(5).getTime();\n",
    );
    expect(results).toHaveLength(1);
    expect(purityErrors(results)).toEqual([]);
  });
});
