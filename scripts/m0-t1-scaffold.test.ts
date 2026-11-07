import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

// Acceptance tests for M0-T1 (monorepo scaffold).
//
// These tests spawn npm in the repository root. Some of them run
// `npm run check`, and later tasks add `test:unit` to `check`. To avoid an
// endless recursion (check -> test:unit -> this file -> check ...), every
// spawned process gets NESTED_ENV_FLAG and this suite skips itself when the
// flag is set.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const NESTED_ENV_FLAG = "AC_M0_T1_NESTED";
const isNested = process.env[NESTED_ENV_FLAG] === "1";
const TEST_TIMEOUT_MS = 120_000;
const FIXTURE_PREFIX = "__ac_fixture_";

const WORKSPACES = [
  "apps/worker",
  "apps/web",
  "packages/engine",
  "packages/shared",
  "fakes",
] as const;

// Relative path from a workspace folder to the root tsconfig.base.json:
// "../../" for apps/* and packages/*, "../" for fakes.
function expectedBaseTsconfig(workspace: string): string {
  const depth = workspace.split("/").length;
  return `${"../".repeat(depth)}tsconfig.base.json`;
}

interface RunResult {
  status: number | null;
  output: string;
}

function runNpm(args: readonly string[]): RunResult {
  const result = spawnSync("npm", args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: TEST_TIMEOUT_MS - 5_000,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      [NESTED_ENV_FLAG]: "1",
    },
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Removes comments and trailing commas so tsconfig files (JSONC) can be parsed
// with JSON.parse. Strings are copied verbatim.
function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        j += text[j] === "\\" ? 2 : 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        i += 1;
      }
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function readJsonFile(relativePath: string): Record<string, unknown> {
  const fullPath = join(repoRoot, relativePath);
  expect(existsSync(fullPath), `${relativePath} must exist`).toBe(true);
  const parsed: unknown = JSON.parse(
    stripJsonc(readFileSync(fullPath, "utf8")),
  );
  if (!isRecord(parsed)) {
    throw new Error(`${relativePath} is not a JSON object`);
  }
  return parsed;
}

function readRootScripts(): Record<string, unknown> {
  const scripts = readJsonFile("package.json").scripts;
  if (!isRecord(scripts)) {
    throw new Error("package.json has no scripts object");
  }
  return scripts;
}

const createdFixtures: string[] = [];

function writeFixture(relativePath: string, content: string): void {
  const fullPath = join(repoRoot, relativePath);
  const dir = dirname(relativePath);
  expect(existsSync(join(repoRoot, dir)), `${dir} must exist`).toBe(true);
  createdFixtures.push(fullPath);
  writeFileSync(fullPath, content, "utf8");
}

function removeCreatedFixtures(): void {
  for (const fullPath of createdFixtures.splice(0)) {
    rmSync(fullPath, { force: true });
  }
}

// Removes fixtures left behind by a crashed earlier run.
function removeStaleFixtures(): void {
  for (const workspace of WORKSPACES) {
    const srcDir = join(repoRoot, workspace, "src");
    if (!existsSync(srcDir)) {
      continue;
    }
    for (const name of readdirSync(srcDir)) {
      if (name.startsWith(FIXTURE_PREFIX)) {
        rmSync(join(srcDir, name), { force: true });
      }
    }
  }
}

// Tests in this suite must never run concurrently: they share the repository
// working tree and write fixture files into it.
describe(
  "M0-T1 monorepo scaffold",
  { concurrent: false, skip: isNested },
  () => {
    beforeAll(() => {
      removeStaleFixtures();
    });

    afterEach(() => {
      removeCreatedFixtures();
    });

    it(
      "M0-T1-AC1: typecheck and lint exit 0 and check runs both",
      () => {
        const check = readRootScripts().check;
        expect(typeof check, "package.json scripts.check").toBe("string");
        const checkScript = String(check);
        const typecheckAt = checkScript.indexOf("typecheck");
        const lintAt = checkScript.indexOf(
          "lint",
          typecheckAt + "typecheck".length,
        );
        expect(typecheckAt, "check must run typecheck").toBeGreaterThanOrEqual(
          0,
        );
        expect(lintAt, "check must run lint after typecheck").toBeGreaterThan(
          typecheckAt,
        );

        // `npm run check` itself is not spawned here: later tasks add
        // test:unit to it, so its two M0-T1 steps are run directly.
        const typecheck = runNpm(["run", "typecheck"]);
        expect(typecheck.status, typecheck.output).toBe(0);

        const lint = runNpm(["run", "lint"]);
        expect(lint.status, lint.output).toBe(0);
      },
      TEST_TIMEOUT_MS,
    );

    it.each([".", ...WORKSPACES])(
      "M0-T1-AC2: every package resolves strict: true (%s)",
      (project) => {
        expect(
          existsSync(join(repoRoot, project, "tsconfig.json")),
          `${project}/tsconfig.json must exist`,
        ).toBe(true);
        const result = spawnSync(
          "npx",
          ["--no", "--", "tsc", "--showConfig", "-p", project],
          {
            cwd: repoRoot,
            encoding: "utf8",
            timeout: TEST_TIMEOUT_MS - 5_000,
            env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
          },
        );
        if (result.error) {
          throw result.error;
        }
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
        const config: unknown = JSON.parse(result.stdout);
        const compilerOptions = isRecord(config)
          ? config.compilerOptions
          : undefined;
        expect(
          isRecord(compilerOptions) ? compilerOptions.strict : undefined,
        ).toBe(true);
      },
      TEST_TIMEOUT_MS,
    );

    // One `npm run check` per workspace, with a type error only in that
    // workspace. This does not depend on how the implementer chains the
    // workspace typechecks (npm stops at the first failing workspace), and it
    // does not require a `typecheck` script in each workspace.
    it.each(WORKSPACES)(
      "M0-T1-AC2: a type error in %s fails npm run check",
      (workspace) => {
        const slug = workspace.replace("/", "_");
        const fileName = `${FIXTURE_PREFIX}type_${slug}__.ts`;
        expect(
          existsSync(join(repoRoot, workspace, "src")),
          `${workspace}/src must exist`,
        ).toBe(true);
        writeFixture(
          join(workspace, "src", fileName),
          "export function identity(value) {\n  return value;\n}\n",
        );
        try {
          const check = runNpm(["run", "check"]);
          expect(check.status, check.output).not.toBe(0);
          expect(check.output).toContain("TS7006");
          expect(check.output).toContain(fileName);
        } finally {
          removeCreatedFixtures();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "M0-T1-AC3: an eslint error fails npm run check",
      () => {
        const fileName = `${FIXTURE_PREFIX}lint__.ts`;
        // Valid TypeScript and Prettier-clean: only ESLint must reject it.
        writeFixture(
          join("packages/shared/src", fileName),
          "export function pause(): void {\n  debugger;\n}\n",
        );
        try {
          const check = runNpm(["run", "check"]);
          expect(check.status, check.output).not.toBe(0);
          expect(check.output).toContain("no-debugger");
        } finally {
          removeCreatedFixtures();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "M0-T1-AC3: a prettier violation fails npm run check",
      () => {
        const fileName = `${FIXTURE_PREFIX}fmt__.ts`;
        // Valid TypeScript with no ESLint problem: only the format is wrong.
        writeFixture(
          join("packages/shared/src", fileName),
          "export const a  =  1\n",
        );
        try {
          const check = runNpm(["run", "check"]);
          expect(check.status, check.output).not.toBe(0);
          expect(check.output).toContain(fileName);
        } finally {
          removeCreatedFixtures();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it("M0-T1-AC4: repository folders follow the plan structure", () => {
      const folders = [...WORKSPACES, "scripts", "docs"];
      for (const folder of folders) {
        const fullPath = join(repoRoot, folder);
        expect(
          existsSync(fullPath) && statSync(fullPath).isDirectory(),
          `${folder}/ must exist`,
        ).toBe(true);
      }

      const workspaces = readJsonFile("package.json").workspaces;
      expect(
        Array.isArray(workspaces),
        "package.json workspaces must be an array",
      ).toBe(true);
      expect(workspaces).toEqual(
        expect.arrayContaining(["apps/*", "packages/*", "fakes"]),
      );

      expect(
        existsSync(join(repoRoot, "tsconfig.base.json")),
        "tsconfig.base.json must exist",
      ).toBe(true);

      for (const workspace of WORKSPACES) {
        const pkg = readJsonFile(join(workspace, "package.json"));
        expect(typeof pkg.name, `${workspace}/package.json name`).toBe(
          "string",
        );
        const tsconfig = readJsonFile(join(workspace, "tsconfig.json"));
        expect(tsconfig.extends, `${workspace}/tsconfig.json extends`).toBe(
          expectedBaseTsconfig(workspace),
        );
      }
    });
  },
);
