import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectTestFiles,
  extractTestIds,
  findMissingAcs,
  parseDoneTasks,
  parsePlanAcs,
  runAcCoverage,
  type PlanAc,
} from "./ac-coverage.ts";

// Acceptance tests for M0-T7 (AC coverage).
//
// Fixture plans, progress tables and test sources use made-up ids (M9-T*-AC*)
// and live only inside string literals or in temporary directories outside
// the repository. The scanner ignores ids inside string literals, so these
// fixtures never count as real coverage.
//
// The CLI is spawned with `node` directly, never with npm: `npm run check`
// runs test:unit, so spawning npm here could recurse.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const scriptPath = join(repoRoot, "scripts", "ac-coverage.ts");
const CLI_TIMEOUT_MS = 60_000;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Creates a temporary directory with the given files (paths use "/").
function makeTempRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ac-coverage-"));
  tempDirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    const fullPath = join(root, ...path.split("/"));
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return root;
}

interface CliResult {
  status: number | null;
  output: string;
}

function runCli(args: readonly string[]): CliResult {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: CLI_TIMEOUT_MS,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

function byId(a: PlanAc, b: PlanAc): number {
  return a.id.localeCompare(b.id);
}

function sortedIds(ids: Iterable<string>): string[] {
  return [...ids].sort();
}

function toRelative(root: string, file: string): string {
  const rel = isAbsolute(file) ? relative(root, file) : file;
  return rel.split(sep).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRootScripts(): Record<string, unknown> {
  const fullPath = join(repoRoot, "package.json");
  expect(existsSync(fullPath), "package.json must exist").toBe(true);
  const pkg: unknown = JSON.parse(readFileSync(fullPath, "utf8"));
  const scripts = isRecord(pkg) ? pkg.scripts : undefined;
  if (!isRecord(scripts)) {
    throw new Error("package.json has no scripts object");
  }
  return scripts;
}

// --- Fixtures ---------------------------------------------------------------

const PLAN_FIXTURE = [
  "# Piano",
  "",
  "Prose mentions M9-T9-AC20 inline and must be ignored.",
  "M9-T9-AC21: a line without a bullet is not an AC.",
  "",
  "### M9-T8 Earlier task",
  "",
  "Design: —. Dipende da: M9-T7 (see M9-T7-AC1).",
  "",
  "- M9-T8-AC1: first AC of the earlier task.",
  "",
  "### M9-T9 Some task",
  "",
  "- M9-T9-AC1: first AC, its text mentions M9-T9-AC22 and must not add it.",
  "- M9-T9-AC2 (manuale): manual AC.",
  "- M9-T9-AC3 (e2e): end-to-end AC.",
  "- M9-T9-AC4 (int): integration AC.",
  "- M9-T9-AC5 ( Manuale ): manual AC with spaces and a capital letter.",
  "* M9-T9-AC6: star bullet.",
  "  - M9-T9-AC7: indented bullet.",
  "- M9-T9-AC10: two-digit AC number.",
  "- A list item about M9-T9-AC23: the id is not at the start.",
  "| M9-T9-AC24 | a table cell is not an AC |",
  "",
].join("\n");

const PROGRESS_FIXTURE = [
  "# Avanzamento",
  "",
  "Stati: `todo`, `doing`, `blocked`, `done`.",
  "",
  "| Task | Titolo | Stato | Commit | Note |",
  "| --- | --- | --- | --- | --- |",
  "| M9-T1 | First | done | abc1234 | |",
  "| M9-T2 | Second | doing | | done soon |",
  "| M9-T3 | Third | todo | | done |",
  "| M9-T4a | Split part | done | def5678 | |",
  "| M9-T5 | Fifth | blocked | | |",
  "| M9-T6 |  Sixth  |  done  | | Notes |",
  "| done | Not a task id | done | | |",
  "",
].join("\n");

// The same kind of table with the columns in another order.
const PROGRESS_REORDERED_FIXTURE = [
  "| Titolo | Stato | Commit | Task |",
  "| --- | --- | --- | --- |",
  "| First | done | abc1234 | M9-T1 |",
  "| Second | doing | | M9-T2 |",
  "| Third | done | | M9-T3 |",
  "",
].join("\n");

const TITLES_SOURCE = [
  'import { describe, expect, it, test } from "vitest";',
  "",
  'describe("M9-T9-AC1: describe title", () => {',
  '  it("M9-T9-AC2: plain it", () => {});',
  "  test('M9-T9-AC3: single quotes', () => {});",
  '  it.each([1, 2])("M9-T9-AC4: each case %s", () => {});',
  '  test.describe("M9-T9-AC5: playwright describe", () => {});',
  '  test.skip("M9-T9-AC6: skipped test", () => {});',
  '  it.skipIf(true)("M9-T9-AC7: skipIf", () => {});',
  "  it(`M9-T9-AC8: no-substitution template`, () => {});",
  "  const n = 2;",
  "  it(`M9-T9-AC9: template ${n} and M9-T9-AC11 in a span`, () => {});",
  '  it("M9-T9-AC12 and M9-T9-AC13: two ids in one title", () => {',
  "    expect(n).toBe(2);",
  "  });",
  "});",
  "",
].join("\n");

const IGNORED_SOURCE = [
  'import { expect, it, test } from "vitest";',
  "",
  '// it("M9-T9-AC1: inside a line comment", () => {});',
  '/* test("M9-T9-AC2: inside a block comment", () => {}); */',
  'it("a title without ids", () => {',
  '  expect(1, "M9-T9-AC3: an expect message").toBe(1);',
  "  const code = 'it(\"M9-T9-AC4: test code inside a string\", () => {})';",
  '  const more = `test("M9-T9-AC5: test code inside a template")`;',
  '  console.log("M9-T9-AC6", code, more);',
  "});",
  'helper("M9-T9-AC7: first argument of another call");',
  'const title = "M9-T9-AC8: a variable used as title";',
  "test(title, () => {});",
  'it("XM9-T9-AC9: id glued to a word", () => {});',
  "",
].join("\n");

const CLI_PLAN = [
  "# Piano",
  "",
  "### M9-T1 Done task",
  "",
  "- M9-T1-AC1: covered by a unit test.",
  "- M9-T1-AC2 (e2e): covered by a test too.",
  "- M9-T1-AC3 (manuale): checked by hand.",
  "",
  "### M9-T2 Doing task",
  "",
  "- M9-T2-AC1: no test yet, the task is not done.",
  "",
].join("\n");

const CLI_PROGRESS = [
  "# Avanzamento",
  "",
  "| Task | Titolo | Stato | Commit | Note |",
  "| --- | --- | --- | --- | --- |",
  "| M9-T1 | Done task | done | abc1234 | |",
  "| M9-T2 | Doing task | doing | | |",
  "",
].join("\n");

const CLI_TEST_ALL = [
  'import { describe, expect, it } from "vitest";',
  "",
  'describe("M9-T1 done task", () => {',
  '  it("M9-T1-AC1: unit test", () => {',
  "    expect(1).toBe(1);",
  "  });",
  '  it("M9-T1-AC2: second test", () => {',
  "    expect(2).toBe(2);",
  "  });",
  "});",
  "",
].join("\n");

const CLI_TEST_ONLY_AC1 = [
  'import { expect, it } from "vitest";',
  "",
  '// it("M9-T1-AC2: only in a comment", () => {});',
  'it("M9-T1-AC1: unit test", () => {',
  '  expect(1, "M9-T1-AC2").toBe(1);',
  "});",
  "",
].join("\n");

// --- Tests -------------------------------------------------------------------

describe("M0-T7 AC coverage: reading AC ids and test names", () => {
  it("M0-T7-AC1: parsePlanAcs reads list-item AC ids with task id and manual flag", () => {
    const acs = parsePlanAcs(PLAN_FIXTURE);

    const expected: PlanAc[] = [
      { id: "M9-T8-AC1", taskId: "M9-T8", manual: false },
      { id: "M9-T9-AC1", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC2", taskId: "M9-T9", manual: true },
      { id: "M9-T9-AC3", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC4", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC5", taskId: "M9-T9", manual: true },
      { id: "M9-T9-AC6", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC7", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC10", taskId: "M9-T9", manual: false },
    ];
    expect([...acs].sort(byId)).toEqual([...expected].sort(byId));
  });

  it("M0-T7-AC1: parsePlanAcs ignores ids in prose, in AC text and in table cells", () => {
    const ids = parsePlanAcs(PLAN_FIXTURE).map((ac) => ac.id);

    for (const ignored of [
      "M9-T7-AC1",
      "M9-T9-AC20",
      "M9-T9-AC21",
      "M9-T9-AC22",
      "M9-T9-AC23",
      "M9-T9-AC24",
    ]) {
      expect(ids, ignored).not.toContain(ignored);
    }
  });

  it("M0-T7-AC1: parsePlanAcs reads the real plan, including this task", () => {
    const plan = readFileSync(
      join(repoRoot, "docs", "03-piano-milestone.md"),
      "utf8",
    );
    const acs = parsePlanAcs(plan);
    const ids = acs.map((ac) => ac.id);

    expect(ids).toEqual(
      expect.arrayContaining(["M0-T7-AC1", "M0-T7-AC2", "M0-T7-AC3"]),
    );
    expect(new Set(ids).size, "AC ids are unique").toBe(ids.length);
    const manualIds = acs.filter((ac) => ac.manual).map((ac) => ac.id);
    expect(manualIds).toEqual(
      expect.arrayContaining(["M0-T6-AC2", "M0-T6-AC3"]),
    );
    expect(manualIds).not.toContain("M0-T6-AC1");
  });

  it("M0-T7-AC1: extractTestIds finds ids in it, test and describe titles", () => {
    const ids = extractTestIds(TITLES_SOURCE, "fixture.test.ts");

    expect(sortedIds(ids)).toEqual(
      sortedIds([
        "M9-T9-AC1",
        "M9-T9-AC2",
        "M9-T9-AC3",
        "M9-T9-AC4",
        "M9-T9-AC5",
        "M9-T9-AC6",
        "M9-T9-AC7",
        "M9-T9-AC8",
        "M9-T9-AC9",
        "M9-T9-AC11",
        "M9-T9-AC12",
        "M9-T9-AC13",
      ]),
    );
  });

  it("M0-T7-AC1: extractTestIds reads tsx sources", () => {
    const source = [
      'import { it } from "vitest";',
      "const view = <div>hello</div>;",
      'it("M9-T9-AC1: renders", () => {',
      "  void view;",
      "});",
      "",
    ].join("\n");

    expect(sortedIds(extractTestIds(source, "view.test.tsx"))).toEqual([
      "M9-T9-AC1",
    ]);
  });

  it("M0-T7-AC1: extractTestIds ignores comments, expect messages, other calls and test code inside strings", () => {
    const ids = extractTestIds(IGNORED_SOURCE, "ignored.test.ts");

    expect(sortedIds(ids)).toEqual([]);
  });

  it("M0-T7-AC1: an id matches exactly, so AC10 in a title does not cover AC1", () => {
    const source = [
      'import { it } from "vitest";',
      'it("M9-T9-AC10: the tenth AC", () => {});',
      'it("M19-T9-AC1: a longer milestone number", () => {});',
      "",
    ].join("\n");

    const covered = extractTestIds(source, "exact.test.ts");
    expect(covered.has("M9-T9-AC10")).toBe(true);
    expect(covered.has("M19-T9-AC1")).toBe(true);
    expect(covered.has("M9-T9-AC1")).toBe(false);

    const acs: PlanAc[] = [
      { id: "M9-T9-AC1", taskId: "M9-T9", manual: false },
      { id: "M9-T9-AC10", taskId: "M9-T9", manual: false },
    ];
    const result = findMissingAcs(acs, new Set(["M9-T9"]), covered);
    expect(result.missing.map((ac) => ac.id)).toEqual(["M9-T9-AC1"]);
    expect(result.tasksWithoutAcs).toEqual([]);
  });

  it("M0-T7-AC1: collectTestFiles finds test files only in scripts, packages, apps and fakes", () => {
    const body = 'import { it } from "vitest";\nit("x", () => {});\n';
    const root = makeTempRepo({
      "scripts/a.test.ts": body,
      "scripts/helper.ts": "export const x = 1;\n",
      "packages/engine/test/b.test.ts": body,
      "packages/shared/src/c.spec.ts": body,
      "apps/web/e2e/d.spec.ts": body,
      "apps/web/src/e.test.tsx": body,
      "fakes/test/f.test.ts": body,
      "fakes/src/g.ts": "export const g = 1;\n",
      "apps/worker/test/h.test.js": body,
      "node_modules/pkg/i.test.ts": body,
      "packages/engine/node_modules/pkg/j.test.ts": body,
      "apps/web/dist/k.test.ts": body,
      "apps/web/build/l.test.ts": body,
      "apps/web/.vite/m.test.ts": body,
      "apps/worker/.wrangler/n.test.ts": body,
      "packages/engine/coverage/o.test.ts": body,
      "docs/p.test.ts": body,
      "other/q.test.ts": body,
      "r.test.ts": body,
    });

    const files = collectTestFiles(root)
      .map((file) => toRelative(root, file))
      .sort();

    expect(files).toEqual(
      [
        "apps/web/e2e/d.spec.ts",
        "apps/web/src/e.test.tsx",
        "fakes/test/f.test.ts",
        "packages/engine/test/b.test.ts",
        "packages/shared/src/c.spec.ts",
        "scripts/a.test.ts",
      ].sort(),
    );
  });

  it("M0-T7-AC1: runAcCoverage passes when every AC of a done task has a test in any test folder", () => {
    const root = makeTempRepo({
      "docs/03-piano-milestone.md": CLI_PLAN,
      "docs/progress.md": CLI_PROGRESS,
      "packages/engine/test/unit.test.ts": [
        'import { it } from "vitest";',
        'it("M9-T1-AC1: unit test", () => {});',
        "",
      ].join("\n"),
      "apps/web/e2e/flow.spec.ts": [
        'import { test } from "@playwright/test";',
        'test("M9-T1-AC2: e2e flow", async () => {});',
        "",
      ].join("\n"),
    });

    const result = runAcCoverage(root);

    expect(result.exitCode, result.report).toBe(0);
    expect(result.report).toMatch(/^ac:coverage: OK/m);
  });

  it("M0-T7-AC1: the CLI with --root exits 0 when every AC is covered", () => {
    const root = makeTempRepo({
      "docs/03-piano-milestone.md": CLI_PLAN,
      "docs/progress.md": CLI_PROGRESS,
      "scripts/x.test.ts": CLI_TEST_ALL,
    });

    const result = runCli(["--root", root]);

    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/^ac:coverage: OK/m);
  });
});

describe("M0-T7 AC coverage: failing on missing tests", () => {
  it("M0-T7-AC2: parseDoneTasks returns only done rows with a plain task id", () => {
    const done = parseDoneTasks(PROGRESS_FIXTURE);

    expect(sortedIds(done)).toEqual(["M9-T1", "M9-T6"]);
  });

  it("M0-T7-AC2: parseDoneTasks finds the Task and Stato columns from the header", () => {
    const done = parseDoneTasks(PROGRESS_REORDERED_FIXTURE);

    expect(sortedIds(done)).toEqual(["M9-T1", "M9-T3"]);
  });

  it("M0-T7-AC2: parseDoneTasks reads the real progress table", () => {
    const progress = readFileSync(
      join(repoRoot, "docs", "progress.md"),
      "utf8",
    );
    const done = parseDoneTasks(progress);

    expect(done.has("M0-T1")).toBe(true);
    for (const id of done) {
      expect(id).toMatch(/^M\d+-T\d+$/);
    }

    // Independent row parse, assuming the documented column order
    // `| Task | Titolo | Stato | ...`, to find rows that are not done.
    const notDone = progress.split(/\r?\n/).flatMap((line) => {
      const match = /^\|\s*(M\d+-T\d+)\s*\|[^|]*\|\s*([^|\s]+)\s*\|/.exec(line);
      return match?.[1] !== undefined && match[2] !== "done" ? [match[1]] : [];
    });
    // When every task is done there is no row left to check, so this part
    // is skipped on purpose.
    for (const id of notDone) {
      expect(done.has(id)).toBe(false);
    }
  });

  it("M0-T7-AC2: a non-manual AC of a done task without a test is missing", () => {
    const acs: PlanAc[] = [
      { id: "M9-T1-AC1", taskId: "M9-T1", manual: false },
      { id: "M9-T1-AC2", taskId: "M9-T1", manual: false },
    ];

    const result = findMissingAcs(
      acs,
      new Set(["M9-T1"]),
      new Set(["M9-T1-AC1"]),
    );

    expect(result.missing).toEqual([
      { id: "M9-T1-AC2", taskId: "M9-T1", manual: false },
    ]);
    expect(result.tasksWithoutAcs).toEqual([]);
  });

  it("M0-T7-AC2: (manuale) ACs are skipped, (e2e) and (int) ACs still need a test", () => {
    const acs = parsePlanAcs(
      [
        "### M9-T1 Task",
        "",
        "- M9-T1-AC1 (manuale): checked by hand.",
        "- M9-T1-AC2 (e2e): needs an end-to-end test.",
        "- M9-T1-AC3 (int): needs an integration test.",
        "- M9-T1-AC4: covered.",
        "",
      ].join("\n"),
    );

    const result = findMissingAcs(
      acs,
      new Set(["M9-T1"]),
      new Set(["M9-T1-AC4"]),
    );

    expect(result.missing.map((ac) => ac.id).sort()).toEqual([
      "M9-T1-AC2",
      "M9-T1-AC3",
    ]);
    expect(result.tasksWithoutAcs).toEqual([]);
  });

  it("M0-T7-AC2: ACs of tasks that are not done are not required", () => {
    const acs: PlanAc[] = [
      { id: "M9-T1-AC1", taskId: "M9-T1", manual: false },
      { id: "M9-T2-AC1", taskId: "M9-T2", manual: false },
      { id: "M9-T3-AC1", taskId: "M9-T3", manual: false },
    ];

    const result = findMissingAcs(acs, new Set(["M9-T1"]), new Set());

    expect(result.missing.map((ac) => ac.id)).toEqual(["M9-T1-AC1"]);
  });

  it("M0-T7-AC2: a done task without ACs in the plan is reported", () => {
    const acs: PlanAc[] = [{ id: "M9-T1-AC1", taskId: "M9-T1", manual: false }];

    const result = findMissingAcs(
      acs,
      new Set(["M9-T1", "M9-T7"]),
      new Set(["M9-T1-AC1"]),
    );

    expect(result.missing).toEqual([]);
    expect(result.tasksWithoutAcs).toEqual(["M9-T7"]);
  });

  it("M0-T7-AC2: runAcCoverage fails and lists the missing ids by task", () => {
    const root = makeTempRepo({
      "docs/03-piano-milestone.md": CLI_PLAN,
      "docs/progress.md": CLI_PROGRESS,
      "scripts/x.test.ts": CLI_TEST_ONLY_AC1,
      "node_modules/pkg/covered.test.ts": [
        'import { it } from "vitest";',
        'it("M9-T1-AC2: inside node_modules", () => {});',
        "",
      ].join("\n"),
    });

    const result = runAcCoverage(root);

    expect(result.exitCode).toBe(1);
    expect(result.report).toContain("M9-T1");
    expect(result.report).toContain("M9-T1-AC2");
    expect(result.report).not.toContain("M9-T1-AC3");
    expect(result.report).not.toContain("M9-T2-AC1");
    expect(result.report).not.toMatch(/^ac:coverage: OK/m);
  });

  it("M0-T7-AC2: runAcCoverage fails when a done task has no ACs in the plan", () => {
    const root = makeTempRepo({
      "docs/03-piano-milestone.md": CLI_PLAN,
      "docs/progress.md": [
        CLI_PROGRESS.trimEnd(),
        "| M9-T3 | Task without ACs | done | | |",
        "",
      ].join("\n"),
      "scripts/x.test.ts": CLI_TEST_ALL,
    });

    const result = runAcCoverage(root);

    expect(result.exitCode).toBe(1);
    expect(result.report).toContain("M9-T3");
    expect(result.report).not.toMatch(/^ac:coverage: OK/m);
  });

  it("M0-T7-AC2: the CLI with --root exits 1 and prints the missing id", () => {
    const root = makeTempRepo({
      "docs/03-piano-milestone.md": CLI_PLAN,
      "docs/progress.md": CLI_PROGRESS,
      "scripts/x.test.ts": CLI_TEST_ONLY_AC1,
    });

    const result = runCli(["--root", root]);

    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("M9-T1-AC2");
  });

  it("M0-T7-AC2: the CLI passes on the real repository", () => {
    const result = runCli([]);

    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/^ac:coverage: OK/m);
  });
});

describe("M0-T7 AC coverage: wiring into check", () => {
  it("M0-T7-AC3: the ac:coverage script runs scripts/ac-coverage.ts", () => {
    const script = readRootScripts()["ac:coverage"];

    expect(typeof script, 'package.json scripts["ac:coverage"]').toBe("string");
    expect(String(script)).toMatch(/^node\s+scripts\/ac-coverage\.ts\b/);
  });

  it("M0-T7-AC3: check runs ac:coverage after lint and before test:unit", () => {
    const check = readRootScripts().check;
    expect(typeof check, "package.json scripts.check").toBe("string");
    const checkScript = String(check);

    const lintAt = checkScript.indexOf("npm run lint");
    const coverageAt = checkScript.indexOf("npm run ac:coverage");
    const unitAt = checkScript.indexOf("npm run test:unit");

    expect(lintAt, "check must run lint").toBeGreaterThanOrEqual(0);
    expect(coverageAt, "check must run ac:coverage after lint").toBeGreaterThan(
      lintAt,
    );
    expect(
      unitAt,
      "check must run test:unit after ac:coverage",
    ).toBeGreaterThan(coverageAt);
  });
});
