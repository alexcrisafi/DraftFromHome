/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

// Acceptance test for M3-T3-AC8, static part (design: Import del cubo >
// Scryfall; D-025). The import reaches card data only through the
// CardCatalog interface: no module of the import (apps/worker/src/import/**
// and the route apps/worker/src/api/draft-import.ts), directly or through
// other Worker modules, imports the Scryfall implementation
// (apps/worker/src/catalog/scryfall*.ts) or anything named after Scryfall.
// The wiring of the default catalog belongs to createApp (app.ts).
//
// The behavioural part (the import works the same with a fake CardCatalog)
// is in test/m3-t3-import.test.ts.

// Sources of the Worker, as text, keyed by their path relative to this file.
const SOURCES: Record<string, string> = import.meta.glob<string>(
  "../../src/**/*.ts",
  { query: "?raw", import: "default", eager: true },
);

const SRC = "../../src/";
const IMPORT_ROUTE = `${SRC}api/draft-import.ts`;
const IMPORT_DIR = `${SRC}import/`;
const SCRYFALL_CATALOG = `${SRC}catalog/scryfall.ts`;
const SCRYFALL_MODULE = /^\.\.\/\.\.\/src\/catalog\/scryfall[^/]*\.ts$/;

// Comments may mention modules without importing them.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
}

// Module specifiers of static imports and re-exports, side-effect imports
// and dynamic imports.
function specifiers(source: string): string[] {
  const code = stripComments(source);
  const patterns = [
    /\b(?:import|export)\s[^;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return patterns.flatMap((pattern) =>
    [...code.matchAll(pattern)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
}

// Joins a relative specifier to the importing module's directory.
function joinPath(from: string, specifier: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") {
      const last = parts.at(-1);
      if (last === undefined || last === "..") {
        parts.push("..");
      } else {
        parts.pop();
      }
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

// The Worker source a relative specifier points to, if any.
function resolve(from: string, specifier: string): string | undefined {
  const base = joinPath(from, specifier).replace(/\.(?:js|ts)$/, "");
  return [`${base}.ts`, `${base}/index.ts`].find((path) => path in SOURCES);
}

type Violation = { module: string; specifier: string };

// Walks the imports from the roots through the Worker sources and lists the
// imports of a Scryfall module.
function scryfallImports(roots: readonly string[]): Violation[] {
  const violations: Violation[] = [];
  const seen = new Set<string>();
  const queue = [...roots];
  for (
    let module = queue.shift();
    module !== undefined;
    module = queue.shift()
  ) {
    if (seen.has(module)) {
      continue;
    }
    seen.add(module);
    for (const specifier of specifiers(SOURCES[module] ?? "")) {
      if (!specifier.startsWith(".")) {
        if (/scryfall/i.test(specifier)) {
          violations.push({ module, specifier });
        }
        continue;
      }
      const target = resolve(module, specifier);
      if (target === undefined) {
        continue;
      }
      if (SCRYFALL_MODULE.test(target) || /scryfall/i.test(specifier)) {
        violations.push({ module, specifier });
        continue;
      }
      queue.push(target);
    }
  }
  return violations;
}

describe("M3-T3 catalog boundary", () => {
  it("M3-T3-AC8: the import modules do not depend on the Scryfall catalog", () => {
    const roots = Object.keys(SOURCES).filter(
      (path) => path === IMPORT_ROUTE || path.startsWith(IMPORT_DIR),
    );
    // The modules under test and the Scryfall catalog exist: an empty walk
    // would prove nothing.
    expect(roots).toContain(IMPORT_ROUTE);
    expect(roots).toContain(`${IMPORT_DIR}batch.ts`);
    expect(Object.keys(SOURCES)).toContain(SCRYFALL_CATALOG);
    expect(Object.keys(SOURCES)).toContain(`${SRC}catalog/catalog.ts`);

    expect(scryfallImports(roots)).toEqual([]);
  });

  it("M3-T3-AC8: the boundary check finds a Scryfall import", () => {
    // The checker itself, on the app module, which wires the Scryfall catalog
    // as the default (D-037).
    expect(Object.keys(SOURCES)).toContain(`${SRC}app.ts`);
    const violations = scryfallImports([`${SRC}app.ts`]);
    expect(violations.length).toBeGreaterThan(0);
  });
});
