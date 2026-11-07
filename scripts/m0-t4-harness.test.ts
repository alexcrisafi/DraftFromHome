import { existsSync, readdirSync, statSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import rootVitestConfig from "../vitest.config";

// Acceptance tests for M0-T4 (test harness), unit part.
//
// File reads only. This suite never spawns npm: `npm run check` runs
// test:unit, so spawning npm here could recurse.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The root config may be an object or a function (defineConfig accepts both).
async function resolveRootTestConfig(): Promise<Record<string, unknown>> {
  const raw: unknown = rootVitestConfig;
  const resolved: unknown =
    typeof raw === "function"
      ? await (raw as (env: Record<string, unknown>) => unknown)({
          command: "serve",
          mode: "test",
        })
      : await raw;
  const test = isRecord(resolved) ? resolved.test : undefined;
  if (!isRecord(test)) {
    throw new Error("vitest.config.ts has no test object");
  }
  return test;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function packageDirs(): string[] {
  const packagesDir = join(repoRoot, "packages");
  return readdirSync(packagesDir)
    .filter((name) => statSync(join(packagesDir, name)).isDirectory())
    .map((name) => `packages/${name}`);
}

function unitTestFiles(packageDir: string): string[] {
  const testDir = join(repoRoot, packageDir, "test");
  if (!existsSync(testDir)) {
    return [];
  }
  return readdirSync(testDir)
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => `${packageDir}/test/${name}`);
}

describe("M0-T4 unit harness", () => {
  it("M0-T4-AC1: test:unit covers every package in Node", async () => {
    const test = await resolveRootTestConfig();
    expect(test.environment).toBe("node");

    const include = stringList(test.include);
    expect(include).toContain("packages/**/*.test.ts");

    const packages = packageDirs();
    expect(packages).toEqual(
      expect.arrayContaining(["packages/engine", "packages/shared"]),
    );
    for (const packageDir of packages) {
      const files = unitTestFiles(packageDir);
      expect(files, `${packageDir}/test/*.test.ts`).not.toEqual([]);
      for (const file of files) {
        expect(
          include.some((pattern) => matchesGlob(file, pattern)),
          `${file} must match the root include`,
        ).toBe(true);
      }
    }

    // Worker tests run only in the Workers runtime (test:int), never in Node.
    for (const file of ["apps/worker/test/health.test.ts"]) {
      expect(
        include.some((pattern) => matchesGlob(file, pattern)),
        `${file} must not match the root include`,
      ).toBe(false);
    }
  });
});
