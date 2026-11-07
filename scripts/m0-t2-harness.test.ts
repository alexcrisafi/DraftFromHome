import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T2 (test harness for int and e2e).
//
// File reads only. This suite never spawns npm: `npm run check` runs
// test:unit, so spawning npm here could recurse.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(relativePath: string): string {
  const fullPath = join(repoRoot, relativePath);
  expect(existsSync(fullPath), `${relativePath} must exist`).toBe(true);
  return readFileSync(fullPath, "utf8");
}

function readRootScripts(): Record<string, unknown> {
  const pkg: unknown = JSON.parse(readText("package.json"));
  const scripts = isRecord(pkg) ? pkg.scripts : undefined;
  if (!isRecord(scripts)) {
    throw new Error("package.json has no scripts object");
  }
  return scripts;
}

describe("M0-T2 test harness", () => {
  it("M0-T2-AC4: test:int and test:e2e scripts exist and use the right tools", () => {
    const scripts = readRootScripts();
    for (const name of ["test:int", "test:e2e"]) {
      const script = scripts[name];
      expect(typeof script, `package.json scripts["${name}"]`).toBe("string");
      expect(String(script).trim(), `scripts["${name}"]`).not.toBe("");
    }

    const vitestConfig = readText("apps/worker/vitest.config.ts");
    expect(vitestConfig).toContain("@cloudflare/vitest-plugin");

    const playwrightConfig = readText("playwright.config.ts");
    expect(playwrightConfig).toContain("390");
    expect(playwrightConfig).toContain("844");
  });
});
