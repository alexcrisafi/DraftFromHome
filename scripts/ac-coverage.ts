// Checks that every acceptance criterion (AC) of a `done` task has a test.
//
// AC ids come from list items in docs/03-piano-milestone.md, task states from
// the table in docs/progress.md. A test covers an AC when the AC id appears in
// the title of an `it`, `test` or `describe` call (including chained forms
// such as `it.each(...)(title)` or `test.describe(title)`).
//
// Run with Node's native type stripping: `node scripts/ac-coverage.ts`.
// Optional flag: `--root <dir>` to check another repository root.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export type PlanAc = {
  id: string;
  taskId: string;
  manual: boolean;
};

export type MissingAcs = {
  missing: PlanAc[];
  tasksWithoutAcs: string[];
};

export type AcCoverageResult = {
  exitCode: 0 | 1;
  report: string;
};

const PLAN_PATH = ["docs", "03-piano-milestone.md"] as const;
const PROGRESS_PATH = ["docs", "progress.md"] as const;

// Only these top-level folders hold tests.
const TEST_ROOTS = ["scripts", "packages", "apps", "fakes"] as const;
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".vite",
  ".wrangler",
  "coverage",
]);
const TEST_FILE_PATTERN = /\.(test|spec)\.tsx?$/;

// A list item that starts with an AC id, an optional marker in parentheses
// and a colon, e.g. `- M1-T3-AC2 (manuale): ...`.
const PLAN_AC_PATTERN =
  /^[ \t]*[-*][ \t]+((M\d+-T\d+)-AC\d+)[ \t]*(?:\(([^)\n]*)\))?[ \t]*:/gm;
const MANUAL_MARKER = "manuale";

const TASK_ID_PATTERN = /^M\d+-T\d+$/;
const DONE_STATUS = "done";
const TASK_COLUMN = "Task";
const STATUS_COLUMN = "Stato";

// An AC id not glued to a word or a longer number on either side.
const TEST_AC_PATTERN = /(?<![\w-])M\d+-T\d+-AC\d+(?!\d)/g;
const TEST_FUNCTIONS = new Set(["it", "test", "describe"]);

export function parsePlanAcs(markdown: string): PlanAc[] {
  const acs: PlanAc[] = [];
  for (const match of markdown.matchAll(PLAN_AC_PATTERN)) {
    const [, id, taskId, marker] = match;
    if (id === undefined || taskId === undefined) {
      continue;
    }
    acs.push({
      id,
      taskId,
      manual: marker?.trim().toLowerCase() === MANUAL_MARKER,
    });
  }
  return acs;
}

function tableCells(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) {
    return undefined;
  }
  const inner = trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed.slice(1);
  return inner.split("|").map((cell) => cell.trim());
}

export function parseDoneTasks(markdown: string): Set<string> {
  const done = new Set<string>();
  let columns: { task: number; status: number } | undefined;

  for (const line of markdown.split(/\r?\n/)) {
    const cells = tableCells(line);
    if (cells === undefined) {
      columns = undefined;
      continue;
    }
    if (columns === undefined) {
      const task = cells.indexOf(TASK_COLUMN);
      const status = cells.indexOf(STATUS_COLUMN);
      if (task >= 0 && status >= 0) {
        columns = { task, status };
      }
      continue;
    }
    const taskId = cells[columns.task] ?? "";
    const status = cells[columns.status] ?? "";
    if (TASK_ID_PATTERN.test(taskId) && status === DONE_STATUS) {
      done.add(taskId);
    }
  }
  return done;
}

// The only place that touches the TypeScript compiler API.
export function extractTestIds(source: string, fileName: string): Set<string> {
  const ids = new Set<string>();
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const rootIdentifier = (expression: ts.Expression): string | undefined => {
    let current = expression;
    for (;;) {
      if (ts.isCallExpression(current)) {
        current = current.expression;
      } else if (ts.isPropertyAccessExpression(current)) {
        current = current.expression;
      } else if (ts.isIdentifier(current)) {
        return current.text;
      } else {
        return undefined;
      }
    }
  };

  const titleParts = (argument: ts.Expression): string[] => {
    if (
      ts.isStringLiteral(argument) ||
      ts.isNoSubstitutionTemplateLiteral(argument)
    ) {
      return [argument.text];
    }
    if (ts.isTemplateExpression(argument)) {
      return [
        argument.head.text,
        ...argument.templateSpans.map((span) => span.literal.text),
      ];
    }
    return [];
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = rootIdentifier(node.expression);
      const title = node.arguments[0];
      if (name !== undefined && TEST_FUNCTIONS.has(name) && title) {
        for (const part of titleParts(title)) {
          for (const match of part.matchAll(TEST_AC_PATTERN)) {
            ids.add(match[0]);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return ids;
}

export function findMissingAcs(
  acs: readonly PlanAc[],
  doneTasks: ReadonlySet<string>,
  covered: ReadonlySet<string>,
): MissingAcs {
  const missing = acs.filter(
    (ac) => doneTasks.has(ac.taskId) && !ac.manual && !covered.has(ac.id),
  );
  const tasksWithAcs = new Set(acs.map((ac) => ac.taskId));
  const tasksWithoutAcs = [...doneTasks].filter(
    (taskId) => !tasksWithAcs.has(taskId),
  );
  return { missing, tasksWithoutAcs };
}

export function collectTestFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          walk(fullPath);
        }
      } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  for (const folder of TEST_ROOTS) {
    walk(join(root, folder));
  }
  return files.sort();
}

export function runAcCoverage(root: string): AcCoverageResult {
  const acs = parsePlanAcs(readFileSync(join(root, ...PLAN_PATH), "utf8"));
  const doneTasks = parseDoneTasks(
    readFileSync(join(root, ...PROGRESS_PATH), "utf8"),
  );

  const covered = new Set<string>();
  for (const file of collectTestFiles(root)) {
    for (const id of extractTestIds(readFileSync(file, "utf8"), file)) {
      covered.add(id);
    }
  }

  const { missing, tasksWithoutAcs } = findMissingAcs(acs, doneTasks, covered);

  if (missing.length === 0 && tasksWithoutAcs.length === 0) {
    const doneAcs = acs.filter((ac) => doneTasks.has(ac.taskId));
    const manual = doneAcs.filter((ac) => ac.manual).length;
    return {
      exitCode: 0,
      report:
        `ac:coverage: OK (${doneAcs.length - manual} AC in ` +
        `${doneTasks.size} done tasks, ${manual} manual skipped)`,
    };
  }

  const lines: string[] = [];
  if (missing.length > 0) {
    lines.push(`ac:coverage: ${missing.length} AC without a test`);
    const byTask = new Map<string, string[]>();
    for (const ac of missing) {
      const ids = byTask.get(ac.taskId) ?? [];
      ids.push(ac.id);
      byTask.set(ac.taskId, ids);
    }
    for (const [taskId, ids] of byTask) {
      lines.push(`  ${taskId}: ${ids.join(", ")}`);
    }
  }
  if (tasksWithoutAcs.length > 0) {
    lines.push(
      `ac:coverage: ${tasksWithoutAcs.length} done task(s) without ACs in the plan`,
    );
    for (const taskId of tasksWithoutAcs) {
      lines.push(`  ${taskId}`);
    }
  }
  return { exitCode: 1, report: lines.join("\n") };
}

function parseRoot(args: readonly string[]): string {
  const flagAt = args.indexOf("--root");
  if (flagAt >= 0) {
    const value = args[flagAt + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error("--root needs a directory");
    }
    return resolve(value);
  }
  return fileURLToPath(new URL("..", import.meta.url));
}

function main(): void {
  try {
    const result = runAcCoverage(parseRoot(process.argv.slice(2)));
    if (result.exitCode === 0) {
      console.log(result.report);
    } else {
      console.error(result.report);
    }
    process.exitCode = result.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`ac:coverage: ${message}`);
    process.exitCode = 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main();
}
