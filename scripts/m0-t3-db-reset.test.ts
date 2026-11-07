import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Acceptance tests for M0-T3 (D1 migrations): `npm run db:reset`.
//
// The reset runs against a temporary directory passed in D1_PERSIST_DIR, so
// the developer's local D1 in apps/worker/.wrangler/state is never touched.
// Everything stays local: wrangler only uses --local and gets no Cloudflare
// credentials.
//
// This suite spawns npm. Like the M0-T1 suite, it skips itself when
// AC_M0_T1_NESTED is set, so that a nested `npm run check` never runs it.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const workerDir = join(repoRoot, "apps", "worker");
const NESTED_ENV_FLAG = "AC_M0_T1_NESTED";
const isNested = process.env[NESTED_ENV_FLAG] === "1";
const TEST_TIMEOUT_MS = 120_000;
const STEP_TIMEOUT_MS = 60_000;
// 0001 is the first migration; db:reset applies every file in
// apps/worker/migrations, in order (D-039).
const FIRST_MIGRATION = "0001_init.sql";
const MIGRATION_NAMES = readdirSync(join(workerDir, "migrations"))
  .filter((name) => name.endsWith(".sql"))
  .sort();

interface RunResult {
  status: number | null;
  stdout: string;
  output: string;
}

function localEnv(persistDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FORCE_COLOR: "0",
    NO_COLOR: "1",
    CI: "1",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    WRANGLER_SEND_METRICS: "false",
    // Without this, wrangler checks registry.npmjs.org for a newer version:
    // a real network call.
    WRANGLER_HIDE_BANNER: "true",
    D1_PERSIST_DIR: persistDir,
    [NESTED_ENV_FLAG]: "1",
  };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  return env;
}

function run(
  command: string,
  args: readonly string[],
  cwd: string,
  persistDir: string,
): RunResult {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: STEP_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    env: localEnv(persistDir),
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    stdout: result.stdout,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

function dbReset(persistDir: string): void {
  const reset = run("npm", ["run", "db:reset"], repoRoot, persistDir);
  expect(reset.status, reset.output).toBe(0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Runs one SQL statement on the local D1 in persistDir and returns its rows.
function query(persistDir: string, sql: string): Record<string, unknown>[] {
  const result = run(
    "npx",
    [
      "--no",
      "--",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      persistDir,
      "--json",
      "--command",
      sql,
    ],
    workerDir,
    persistDir,
  );
  expect(result.status, result.output).toBe(0);
  const parsed: unknown = JSON.parse(result.stdout);
  expect(Array.isArray(parsed), result.output).toBe(true);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  const rows: unknown = isRecord(first) ? first.results : undefined;
  expect(Array.isArray(rows), result.output).toBe(true);
  return (Array.isArray(rows) ? rows : []).filter(isRecord);
}

function names(rows: readonly Record<string, unknown>[]): unknown[] {
  return rows.map((row) => row.name);
}

const TABLES_SQL =
  "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";

describe("M0-T3 db:reset", { concurrent: false, skip: isNested }, () => {
  let persistDir = "";

  beforeAll(() => {
    persistDir = mkdtempSync(join(tmpdir(), "mtg-draft-d1-"));
  });

  afterAll(() => {
    if (persistDir !== "") {
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it(
    "M0-T3-AC4: npm run db:reset recreates the local D1 from scratch",
    () => {
      expect(MIGRATION_NAMES[0]).toBe(FIRST_MIGRATION);

      // First run: the directory is empty, nothing to delete.
      dbReset(persistDir);

      expect(
        names(query(persistDir, "SELECT name FROM d1_migrations ORDER BY id")),
      ).toEqual(MIGRATION_NAMES);
      expect(names(query(persistDir, TABLES_SQL))).toEqual(
        expect.arrayContaining(["picks", "users"]),
      );

      // Data written after the reset.
      const markerId = "00000000-0000-4000-8000-00000000a3c4";
      query(
        persistDir,
        `INSERT INTO users (id, discord_id, username, display_name, avatar, timezone) VALUES ('${markerId}', 'marker-discord', 'marker', 'Marker', 'marker-avatar', 'Europe/Rome')`,
      );
      expect(
        query(persistDir, `SELECT id FROM users WHERE id = '${markerId}'`),
      ).toEqual([{ id: markerId }]);

      // Second run: the existing state is dropped and rebuilt.
      dbReset(persistDir);

      expect(query(persistDir, "SELECT COUNT(*) AS n FROM users")).toEqual([
        { n: 0 },
      ]);
      expect(names(query(persistDir, TABLES_SQL))).toEqual(
        expect.arrayContaining(["picks", "users"]),
      );
      expect(
        names(query(persistDir, "SELECT name FROM d1_migrations ORDER BY id")),
      ).toEqual(MIGRATION_NAMES);
    },
    TEST_TIMEOUT_MS,
  );
});

// The default local D1 state of both commands (D-038): vite.config.ts passes
// `persistState: { path: d1PersistPath() }` to the Cloudflare plugin, and
// db:reset (run in apps/worker) uses `${D1_PERSIST_DIR:-<default>}`. Both
// must land in apps/worker/.wrangler/state; D1_PERSIST_DIR overrides both.
const DEFAULT_STATE_DIR = join(workerDir, ".wrangler", "state");

function captured(text: string, pattern: RegExp, label: string): string {
  const value = pattern.exec(text)?.[1];
  expect(value, `${label}: no match for ${String(pattern)}`).toBeDefined();
  return value ?? "";
}

describe("M0-T3 local D1 state", () => {
  it("M0-T3-AC4: npm run dev and db:reset share the same local D1 state", () => {
    const webDir = join(repoRoot, "apps", "web");
    const path = join(webDir, "vite.config.ts");
    expect(existsSync(path), "apps/web/vite.config.ts must exist").toBe(true);
    const viteConfig = readFileSync(path, "utf8");

    // npm run dev: the plugin persists to d1PersistPath(), which honours
    // D1_PERSIST_DIR and otherwise gives a default under .wrangler/state.
    expect(viteConfig).toMatch(
      /persistState:\s*\{\s*path:\s*d1PersistPath\(\)\s*\}/,
    );
    expect(viteConfig).toContain("process.env.D1_PERSIST_DIR");
    // The default literal: a path relative to the Vite root (apps/web, where
    // `npm run dev` runs) or to the worker directory.
    const viteDefault = captured(
      viteConfig,
      /"((?:\.\.\/worker\/)?\.wrangler\/state)\/?"/,
      "vite.config.ts default state path",
    );
    const viteResolved = viteDefault.startsWith("../worker/")
      ? resolve(webDir, viteDefault)
      : resolve(workerDir, viteDefault);
    expect(viteResolved, "npm run dev default").toBe(DEFAULT_STATE_DIR);

    // npm run db:reset (and db:migrate, which it runs): apps/worker, same
    // default.
    const workerPackage = JSON.parse(
      readFileSync(join(workerDir, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    const scripts = workerPackage.scripts ?? {};
    for (const name of ["db:reset", "db:migrate"]) {
      const scriptDefault = captured(
        scripts[name] ?? "",
        /\$\{D1_PERSIST_DIR:-([^}]+)\}/,
        `apps/worker ${name}`,
      );
      expect(resolve(workerDir, scriptDefault), name).toBe(DEFAULT_STATE_DIR);
    }
  });
});
