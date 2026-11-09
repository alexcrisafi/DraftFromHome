import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Acceptance test for M10-T15 part b (D-069, A-066): no text of the app and
// no Discord message says «gruppo» or «gruppi» any more; they say
// «playgroup». Code, API, routes and technical documents keep «group».
//
// The scan reads the sources with the TypeScript parser (as
// scripts/ac-coverage.ts does) and checks only text that can reach a user:
// string literals, template literals without and with substitutions (each
// literal part) and JSX text, which also covers attributes such as
// aria-label, title, alt and placeholder. Comments, identifiers and import
// paths are not scanned. Route paths stay Italian («/gruppi/nuovo», D-065):
// a `/gruppi` path segment is not a text and is removed before the check.
//
// Scanned: the web app (apps/web/src), the Worker (apps/worker/src, where
// the Discord messages are built: notify/ and discord/) and the shared
// package (packages/shared/src). Test files are skipped.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const SCANNED_ROOTS = [
  join("apps", "web", "src"),
  join("apps", "worker", "src"),
  join("packages", "shared", "src"),
] as const;
// The Discord messages are built here: the scan must reach them.
const REQUIRED_FILES = [
  join("apps", "worker", "src", "notify", "messages.ts"),
] as const;
const REQUIRED_DIRS = [
  join("apps", "worker", "src", "notify"),
  join("apps", "worker", "src", "discord"),
] as const;

const SOURCE_FILE = /\.tsx?$/;
const TEST_FILE = /\.(test|spec)\.tsx?$/;
const DECLARATION_FILE = /\.d\.ts$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", ".vite"]);

const FORBIDDEN_WORD = /\bgrupp[oi]\b/i;
// A route path segment, e.g. "/gruppi/nuovo" or `${base}/gruppi`.
const ROUTE_SEGMENT = /\/gruppi(?=[/?#]|$)/g;

type Hit = { file: string; line: number; kind: string; text: string };

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        out.push(...listSources(path));
      }
    } else if (
      SOURCE_FILE.test(entry.name) &&
      !TEST_FILE.test(entry.name) &&
      !DECLARATION_FILE.test(entry.name)
    ) {
      out.push(path);
    }
  }
  return out;
}

// The literal text of a node that can reach a user, or null.
function textOf(node: ts.Node): { kind: string; text: string } | null {
  if (ts.isStringLiteral(node)) {
    // An import or export path is code, not text.
    const parent = node.parent;
    if (
      ts.isImportDeclaration(parent) ||
      ts.isExportDeclaration(parent) ||
      ts.isExternalModuleReference(parent) ||
      (parent.parent !== undefined && ts.isImportTypeNode(parent.parent))
    ) {
      return null;
    }
    return { kind: "string", text: node.text };
  }
  if (ts.isNoSubstitutionTemplateLiteral(node)) {
    return { kind: "template", text: node.text };
  }
  if (
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return { kind: "template part", text: node.text };
  }
  if (ts.isJsxText(node)) {
    return { kind: "jsx text", text: node.text };
  }
  return null;
}

function scanFile(absolute: string): Hit[] {
  const source = readFileSync(absolute, "utf8");
  const kind = absolute.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(
    absolute,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    const found = textOf(node);
    if (found !== null) {
      const text = found.text.replace(ROUTE_SEGMENT, "");
      if (FORBIDDEN_WORD.test(text)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        hits.push({
          file: relative(repoRoot, absolute).split(sep).join("/"),
          line: line + 1,
          kind: found.kind,
          text: found.text.replace(/\s+/g, " ").trim(),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

function scannedFiles(): string[] {
  return SCANNED_ROOTS.flatMap((root) => listSources(join(repoRoot, root)));
}

function scanTexts(source: string, name = "probe.tsx"): string[] {
  const file = ts.createSourceFile(
    name,
    source,
    ts.ScriptTarget.Latest,
    true,
    name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    const found = textOf(node);
    if (found !== null) {
      const text = found.text.replace(ROUTE_SEGMENT, "");
      if (FORBIDDEN_WORD.test(text)) {
        texts.push(found.text.trim());
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return texts;
}

describe("M10-T15 «playgroup» in every text", () => {
  // The scanner itself: it finds the word in every kind of text and ignores
  // comments, identifiers, import paths and route paths.
  it("M10-T15-AC12: the scanner sees strings, templates, JSX text and attributes, not comments, code or routes", () => {
    const probe = [
      "// Il gruppo: a comment is not scanned.",
      "/* I tuoi gruppi */",
      'import { GroupPage } from "./gruppo";',
      "const groupId = 1;",
      'const path = "/gruppi/nuovo";',
      "const nested = `${base}/gruppi`;",
      'const a = "Nuovo gruppo";',
      "const b = `Canale collegato al gruppo **${name}**.`;",
      "const c = `I tuoi gruppi`;",
      'const d = <p title="Gruppo">Unisciti al gruppo</p>;',
      'const e = <a aria-label="Torna ai tuoi gruppi">x</a>;',
      'const f = "Raggruppa"; // not the word',
    ].join("\n");
    expect(scanTexts(probe)).toEqual([
      "Nuovo gruppo",
      "Canale collegato al gruppo **",
      "I tuoi gruppi",
      "Gruppo",
      "Unisciti al gruppo",
      "Torna ai tuoi gruppi",
    ]);
  });

  it("M10-T15-AC12: the scan covers the web app, the Worker and the Discord messages", () => {
    const files = scannedFiles().map((path) =>
      relative(repoRoot, path).split(sep).join("/"),
    );
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((file) => file.startsWith("apps/web/src/pages/"))).toBe(
      true,
    );
    for (const required of REQUIRED_FILES) {
      expect(files).toContain(required.split(sep).join("/"));
    }
    for (const dir of REQUIRED_DIRS) {
      const prefix = `${dir.split(sep).join("/")}/`;
      expect(
        files.some((file) => file.startsWith(prefix)),
        `files under ${prefix}`,
      ).toBe(true);
    }
  });

  it("M10-T15-AC12: no text of the web app nor Discord message says «gruppo» or «gruppi»", () => {
    const hits = scannedFiles().flatMap(scanFile);
    const report = hits.map(
      (hit) => `${hit.file}:${hit.line} (${hit.kind}): ${hit.text}`,
    );
    expect(report).toEqual([]);
  });
});
