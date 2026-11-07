import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T5-AC5: the repository has no real secrets, and
// apps/worker/.dev.vars.example lists the variables the Worker needs (D-020).
//
// Only `git` is spawned, never npm: `npm run check` runs test:unit, so
// spawning npm here could recurse.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const devVarsExample = join(repoRoot, "apps/worker/.dev.vars.example");

// Active KEY=VALUE assignments, with placeholder values.
const REQUIRED_VARS = [
  "DISCORD_CLIENT_ID",
  "DISCORD_CLIENT_SECRET",
  "WEBHOOK_ENCRYPTION_KEY",
  "APP_BASE_URL",
] as const;

// Present only as commented-out lines ("# ENV=local", "# EXTERNALS=fake"),
// never as active assignments: `vite build` copies .dev.vars into dist, and an
// active ENV=local or EXTERNALS=fake would switch the built preview to local
// mode. The commented value must still be the local one.
const COMMENTED_VARS: Record<string, readonly string[]> = {
  ENV: ["", "local"],
  EXTERNALS: ["", "fake"],
};

// A placeholder value is one of:
// - empty;
// - a value that says it is not real: it contains "fake", "local",
//   "localhost", "example", "placeholder", "changeme" or "dummy";
// - only zeros ("000000"), or all-zero base64 ("AAAA...", "AAAA...=").
const PLACEHOLDER_WORDS = [
  "fake",
  "local",
  "localhost",
  "example",
  "placeholder",
  "changeme",
  "dummy",
];

function isPlaceholder(value: string): boolean {
  if (value === "") {
    return true;
  }
  const lower = value.toLowerCase();
  if (PLACEHOLDER_WORDS.some((word) => lower.includes(word))) {
    return true;
  }
  return /^0+$/.test(value) || /^A+={0,2}$/.test(value);
}

// Parses KEY=VALUE lines, like .dev.vars (dotenv syntax). Comments and blank
// lines are skipped; one level of matching quotes is removed.
function parseDotenv(text: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
      line,
    );
    if (match === null) {
      throw new Error(`.dev.vars.example: cannot parse line "${line}"`);
    }
    const key = match[1] ?? "";
    let value = (match[2] ?? "").trim();
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted !== null) {
      value = quoted[2] ?? "";
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    vars.set(key, value);
  }
  return vars;
}

// Parses commented-out assignments ("# KEY=VALUE"), the form used to document
// a variable without setting it.
function parseCommentedAssignments(text: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match =
      /^#\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S*)\s*$/.exec(
        rawLine.trim(),
      );
    if (match !== null) {
      vars.set(
        match[1] ?? "",
        (match[2] ?? "").replace(/^(["'])(.*)\1$/, "$2"),
      );
    }
  }
  return vars;
}

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

// Tracked files plus untracked files that git does not ignore: everything a
// commit could contain.
function repositoryFiles(): string[] {
  const listed = [
    ...git(["ls-files", "-z"]).split("\0"),
    ...git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"),
  ];
  return [...new Set(listed)]
    .filter((file) => file !== "")
    .filter((file) => existsSync(join(repoRoot, file)))
    .sort();
}

function isEnvFile(file: string): boolean {
  const name = basename(file);
  return (
    name === ".dev.vars" ||
    name.startsWith(".dev.vars.") ||
    name === ".env" ||
    name.startsWith(".env.")
  );
}

function isExampleFile(file: string): boolean {
  return basename(file).endsWith(".example");
}

const SKIPPED_FILES = new Set(["package-lock.json"]);
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".gz",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".sqlite",
]);
const MAX_SCANNED_BYTES = 5 * 1024 * 1024;

function scannedFiles(): string[] {
  return repositoryFiles().filter(
    (file) =>
      !file.split("/").includes("node_modules") &&
      !SKIPPED_FILES.has(basename(file)) &&
      !BINARY_EXTENSIONS.has(extname(file).toLowerCase()) &&
      statSync(join(repoRoot, file)).size <= MAX_SCANNED_BYTES,
  );
}

// Built from parts so that this file does not match its own patterns.
const SECRET_PATTERNS: [string, RegExp][] = [
  [
    "Discord bot token",
    new RegExp("[MN][A-Za-z\\d]{23,25}" + "\\.[\\w-]{6}" + "\\.[\\w-]{27,}"),
  ],
  [
    "Discord webhook URL with token",
    new RegExp(
      "discord(app)?\\.com/api/(v\\d+/)?" + "webhooks/\\d+/[\\w-]{60,}",
    ),
  ],
  ["PEM private key", new RegExp("-----BEGIN [A-Z ]*" + "PRIVATE KEY-----")],
];

describe("M0-T5 secrets", () => {
  it("M0-T5-AC5: .dev.vars.example lists the needed variables with placeholder values", () => {
    expect(existsSync(devVarsExample), devVarsExample).toBe(true);
    const text = readFileSync(devVarsExample, "utf8");
    const vars = parseDotenv(text);
    const commented = parseCommentedAssignments(text);

    for (const key of REQUIRED_VARS) {
      expect(vars.has(key), `${key} in .dev.vars.example`).toBe(true);
    }
    for (const [key, value] of vars) {
      expect(isPlaceholder(value), `${key}=${value} is not a placeholder`).toBe(
        true,
      );
    }
    for (const [key, allowed] of Object.entries(COMMENTED_VARS)) {
      expect(
        vars.has(key),
        `${key} must not be an active assignment in .dev.vars.example`,
      ).toBe(false);
      expect(
        commented.has(key),
        `"# ${key}=..." commented line in .dev.vars.example`,
      ).toBe(true);
      expect(allowed, `# ${key} value`).toContain(commented.get(key));
    }
  });

  it("M0-T5-AC5: no real secrets in the repository", () => {
    const files = repositoryFiles();
    expect(files).toContain("package.json");

    // Local secret files are git-ignored; only *.example may be committed.
    const envFiles = files.filter(
      (file) => isEnvFile(file) && !isExampleFile(file),
    );
    expect(envFiles).toEqual([]);
    for (const file of ["apps/worker/.dev.vars", ".dev.vars", ".env"]) {
      expect(
        spawnSync("git", ["check-ignore", "-q", file], { cwd: repoRoot })
          .status,
        `${file} must be git-ignored`,
      ).toBe(0);
    }

    const findings: string[] = [];
    for (const file of scannedFiles()) {
      const buffer = readFileSync(join(repoRoot, file));
      if (buffer.includes(0)) {
        continue; // binary
      }
      const text = buffer.toString("utf8");
      for (const [label, pattern] of SECRET_PATTERNS) {
        if (pattern.test(text)) {
          findings.push(`${file}: ${label}`);
        }
      }
    }
    expect(findings).toEqual([]);
  });
});
