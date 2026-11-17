import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Acceptance tests for M10-T39, unit part: the two themes «Chiaro» and
// «Scuro» (D-097, A-083; they change the colours of D-038). The values come
// from docs/prototipi-tema.html ("pergamena" = light, "scuro" = dark).
//
// Contract of apps/web/src/styles.css:
// - Every interface colour is a custom property (token) defined in two
//   rules, `html[data-theme="light"]` and `html[data-theme="dark"]` (a
//   selector list that contains them is fine, e.g. `:root,
//   html[data-theme="light"]`). Both rules define the same colour tokens.
// - Outside those two rules no declaration holds a colour literal (hex,
//   rgb(), rgba(), hsl(), hsla() or a named colour): rules use var(--…).
//   Non-colour tokens (space, radius, font sizes) stay in :root.
// - Tokens this test relies on (both themes):
//     --color-bg, --color-surface, --color-text, --color-muted,
//     --color-border (dividers), --color-field-border (input/select
//     borders, AC4), --color-primary (accent), --color-primary-text,
//     --color-primary-hover, --color-error, --color-badge-bg,
//     --color-badge-text, --color-ring (lit seat ring), --color-timer (the
//     amber timer ring and bar), --color-table (the table fill: wood /
//     green felt gradient), --color-table-edge, --font-title (h1, h2).
// - h1 and h2 use font-family var(--font-title); input/select borders use
//   var(--color-field-border); .table-oval uses var(--color-table) and
//   var(--color-table-edge).
// - TS/TSX under apps/web/src hold no colour literal either, except the
//   card mana symbols (allowlist below): the timer ring stroke of
//   DraftTable.tsx becomes var(--color-timer).

const WEB_ROOT = join(import.meta.dirname, "..");
const CSS_PATH = join(WEB_ROOT, "src", "styles.css");

// Card mana symbols stay as they are (AC1): their colours are not UI
// colours.
const COLOUR_ALLOWLIST: readonly string[] = [
  "src/components/ManaCost.tsx",
  "src/mana-glyphs.ts",
];

type Theme = "light" | "dark";
const THEMES: readonly Theme[] = ["light", "dark"];

// ---- A tiny CSS reader -------------------------------------------------------

type Rule = { selectors: string[]; body: string; media: string | null };

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function normaliseSelector(selector: string): string {
  return selector.replace(/\s+/g, " ").replace(/'/g, '"').trim();
}

// Style rules, with the @media (or other at-rule) they sit in.
function parseRules(css: string, media: string | null = null): Rule[] {
  const rules: Rule[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open === -1) {
      break;
    }
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth += 1;
      if (css[j] === "}") depth -= 1;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1);
    if (prelude.startsWith("@")) {
      if (body.includes("{")) {
        rules.push(...parseRules(body, prelude));
      }
    } else {
      rules.push({
        selectors: prelude.split(",").map(normaliseSelector),
        body,
        media,
      });
    }
    i = j;
  }
  return rules;
}

type Declaration = { property: string; value: string };

function declarations(body: string): Declaration[] {
  return body
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.includes(":"))
    .map((part) => {
      const colon = part.indexOf(":");
      return {
        property: part.slice(0, colon).trim(),
        value: part.slice(colon + 1).trim(),
      };
    });
}

const CSS = stripComments(readFileSync(CSS_PATH, "utf8"));
const RULES = parseRules(CSS);

function themeSelector(theme: Theme): string {
  return `html[data-theme="${theme}"]`;
}

function isThemeRule(rule: Rule): boolean {
  return THEMES.some((theme) => rule.selectors.includes(themeSelector(theme)));
}

// The tokens of a theme: every custom property of the rules whose selector
// list holds html[data-theme="<theme>"], outside any @media.
function tokensOf(theme: Theme): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rule of RULES) {
    if (rule.media !== null || !rule.selectors.includes(themeSelector(theme))) {
      continue;
    }
    for (const { property, value } of declarations(rule.body)) {
      if (property.startsWith("--")) {
        tokens.set(property, value.toLowerCase());
      }
    }
  }
  return tokens;
}

function token(theme: Theme, name: string): string {
  const value = tokensOf(theme).get(name);
  if (value === undefined) {
    throw new Error(`${name} missing in html[data-theme="${theme}"]`);
  }
  return value;
}

// Rules whose selector list contains `selector`.
function rulesFor(selector: string): Rule[] {
  return RULES.filter((rule) => rule.selectors.includes(selector));
}

function valuesOf(selector: string, property: string): string[] {
  return rulesFor(selector).flatMap((rule) =>
    declarations(rule.body)
      .filter((d) => d.property === property)
      .map((d) => d.value),
  );
}

// ---- Colour literals ---------------------------------------------------------

const NAMED_COLOURS = [
  "white",
  "black",
  "red",
  "green",
  "blue",
  "gray",
  "grey",
  "orange",
  "yellow",
  "purple",
  "pink",
  "brown",
  "silver",
  "gold",
  "navy",
  "teal",
  "maroon",
];
const HEX = /#[0-9a-f]{3,8}\b/i;
const FUNCTIONAL = /\b(?:rgba?|hsla?)\(/i;
const NAMED = new RegExp(
  `(?<![\\w-])(?:${NAMED_COLOURS.join("|")})(?![\\w-])`,
  "i",
);

function hasColourLiteral(value: string): boolean {
  return HEX.test(value) || FUNCTIONAL.test(value) || NAMED.test(value);
}

// ---- WCAG contrast -----------------------------------------------------------

type Rgba = { r: number; g: number; b: number; a: number };

function parseColour(raw: string): Rgba {
  const value = raw.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex !== null) {
    let digits = hex[1] ?? "";
    if (digits.length === 3 || digits.length === 4) {
      digits = [...digits].map((d) => d + d).join("");
    }
    if (digits.length !== 6 && digits.length !== 8) {
      throw new Error(`bad hex colour ${raw}`);
    }
    const n = (k: number): number => parseInt(digits.slice(k, k + 2), 16);
    return {
      r: n(0),
      g: n(2),
      b: n(4),
      a: digits.length === 8 ? n(6) / 255 : 1,
    };
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(value);
  if (fn !== null) {
    const parts = (fn[1] ?? "")
      .replace("/", " ")
      .split(/[\s,]+/)
      .filter((p) => p !== "");
    const channel = (p: string | undefined, max: number): number => {
      if (p === undefined) return max === 1 ? 1 : 0;
      return p.endsWith("%") ? (parseFloat(p) / 100) * max : parseFloat(p);
    };
    return {
      r: channel(parts[0], 255),
      g: channel(parts[1], 255),
      b: channel(parts[2], 255),
      a: channel(parts[3], 1),
    };
  }
  throw new Error(`not a plain colour: ${raw}`);
}

// The colour of a token, following var(--x) inside the same theme.
function resolveColour(theme: Theme, name: string, seen = 0): Rgba {
  if (seen > 10) {
    throw new Error(`var() loop at ${name}`);
  }
  const value = token(theme, name);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref !== null) {
    return resolveColour(theme, ref[1] ?? "", seen + 1);
  }
  return parseColour(value);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a);
  const mix = (t: number, b: number): number =>
    (t * top.a + b * bottom.a * (1 - top.a)) / a;
  return {
    r: mix(top.r, bottom.r),
    g: mix(top.g, bottom.g),
    b: mix(top.b, bottom.b),
    a,
  };
}

function luminance({ r, g, b }: Rgba): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

// Foreground over background over the page background; translucent tokens
// (a badge background, for example) are composed over --color-surface.
function pairContrast(theme: Theme, fg: string, bg: string): number {
  const surface = resolveColour(theme, "--color-surface");
  const back = over(resolveColour(theme, bg), surface);
  const front = over(resolveColour(theme, fg), back);
  return contrast(front, back);
}

// ---- Expected values (AC1, prototype) ---------------------------------------

const EXPECTED: Readonly<Record<Theme, Readonly<Record<string, string>>>> = {
  light: {
    "--color-bg": "#f3ead8",
    "--color-surface": "#fbf6ec",
    "--color-text": "#2b2118",
    "--color-muted": "#6e5d4b",
    "--color-border": "#d8c7a6",
    "--color-primary": "#8b2d2d",
    "--color-primary-text": "#fff8ee",
    "--color-table-edge": "#7a5a32",
  },
  dark: {
    "--color-bg": "#121417",
    "--color-surface": "#1c1f24",
    "--color-text": "#eceae4",
    "--color-muted": "#9ba0a8",
    "--color-border": "#2e333b",
    "--color-primary": "#d4a64a",
    "--color-primary-text": "#1a1406",
    "--color-table-edge": "#0e2219",
  },
};

// The table: wood (light) and green felt (dark), the prototype gradients.
const TABLE_COLOURS: Readonly<Record<Theme, readonly string[]>> = {
  light: ["#d9b98a", "#c29a64", "#a57f4c"],
  dark: ["#2b6a50", "#1f4d3a", "#173a2c"],
};

const REQUIRED_TOKENS = [
  "--color-bg",
  "--color-surface",
  "--color-text",
  "--color-muted",
  "--color-border",
  "--color-field-border",
  "--color-primary",
  "--color-primary-text",
  "--color-primary-hover",
  "--color-error",
  "--color-badge-bg",
  "--color-badge-text",
  "--color-ring",
  "--color-timer",
  "--color-table",
  "--color-table-edge",
  "--font-title",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(entry) ? [path] : [];
  });
}

describe("M10-T39 theme tokens (styles.css)", () => {
  it('M10-T39-AC1: html[data-theme="light"] and html[data-theme="dark"] each define every required token', () => {
    for (const theme of THEMES) {
      const tokens = tokensOf(theme);
      expect(
        tokens.size,
        `rules for html[data-theme="${theme}"]`,
      ).toBeGreaterThan(0);
      const missing = REQUIRED_TOKENS.filter((name) => !tokens.has(name));
      expect(missing, `tokens missing in ${theme}`).toEqual([]);
    }
  });

  it("M10-T39-AC1: both themes define the same colour tokens", () => {
    const names = (theme: Theme): string[] =>
      [...tokensOf(theme).keys()]
        .filter((n) => n.startsWith("--color-"))
        .sort();
    expect(names("light").length).toBeGreaterThan(0);
    expect(names("dark")).toEqual(names("light"));
  });

  it("M10-T39-AC1: light is the parchment theme and dark the dark-table theme, with the prototype values", () => {
    for (const theme of THEMES) {
      for (const [name, value] of Object.entries(EXPECTED[theme])) {
        expect(tokensOf(theme).get(name), `${theme} ${name}`).toBe(value);
      }
    }
  });

  it("M10-T39-AC1: the table is wood in light and green felt in dark; the oval uses the table tokens", () => {
    for (const theme of THEMES) {
      const table = tokensOf(theme).get("--color-table") ?? "";
      for (const colour of TABLE_COLOURS[theme]) {
        expect(table, `${theme} --color-table`).toContain(colour);
      }
    }
    const oval = rulesFor(".table-oval")
      .map((rule) => rule.body)
      .join(";");
    expect(oval).toContain("var(--color-table)");
    expect(oval).toContain("var(--color-table-edge)");
  });

  it("M10-T39-AC1: titles are in Georgia in light and in the system font in dark; h1 and h2 use --font-title", () => {
    expect(tokensOf("light").get("--font-title") ?? "").toMatch(/georgia/);
    const dark = tokensOf("dark").get("--font-title") ?? "";
    expect(dark).not.toMatch(/georgia/);
    expect(dark).toMatch(/system-ui/);
    for (const heading of ["h1", "h2"]) {
      expect(
        valuesOf(heading, "font-family"),
        `${heading} font-family`,
      ).toContain("var(--font-title)");
    }
  });

  it("M10-T39-AC1: outside the two theme rules no declaration in styles.css holds a colour literal", () => {
    const offenders: string[] = [];
    for (const rule of RULES) {
      const theme = isThemeRule(rule) && rule.media === null;
      for (const { property, value } of declarations(rule.body)) {
        if (theme && property.startsWith("--")) {
          continue;
        }
        if (hasColourLiteral(value)) {
          offenders.push(
            `${rule.selectors.join(", ")} { ${property}: ${value} }`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("M10-T39-AC1: the web sources hold no colour literal outside the mana symbol allowlist", () => {
    const literal = /["'`]#[0-9a-fA-F]{3,8}["'`]|\b(?:rgba?|hsla?)\(/;
    const offenders: string[] = [];
    for (const path of sourceFiles(join(WEB_ROOT, "src"))) {
      const relative = path.slice(WEB_ROOT.length + 1).replaceAll("\\", "/");
      if (COLOUR_ALLOWLIST.includes(relative)) {
        continue;
      }
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (literal.test(line)) {
            offenders.push(`${relative}:${index + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});

describe("M10-T39 contrast (WCAG AA, from the tokens)", () => {
  // [foreground, background, minimum ratio]
  const PAIRS: readonly (readonly [string, string, number])[] = [
    ["--color-text", "--color-bg", 4.5],
    ["--color-text", "--color-surface", 4.5],
    ["--color-muted", "--color-bg", 4.5],
    ["--color-muted", "--color-surface", 4.5],
    ["--color-primary-text", "--color-primary", 4.5],
    ["--color-primary-text", "--color-primary-hover", 4.5],
    ["--color-error", "--color-bg", 4.5],
    ["--color-error", "--color-surface", 4.5],
    ["--color-badge-text", "--color-badge-bg", 4.5],
    ["--color-field-border", "--color-bg", 3],
    ["--color-field-border", "--color-surface", 3],
    ["--color-ring", "--color-bg", 3],
    ["--color-timer", "--color-bg", 3],
    // Seat initials (avatars without a Discord picture).
    ["--color-off-text", "--color-off", 4.5],
    ["--color-primary-text", "--color-ring", 4.5],
  ];

  for (const theme of THEMES) {
    for (const [fg, bg, min] of PAIRS) {
      it(`M10-T39-AC4: ${theme}: ${fg} on ${bg} has a contrast of at least ${min}:1`, () => {
        const ratio = pairContrast(theme, fg, bg);
        expect(ratio, `${theme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(min);
      });
    }
  }

  it("M10-T39-AC4: input and select borders use --color-field-border", () => {
    const borders = [
      ...valuesOf("input", "border"),
      ...valuesOf("input", "border-color"),
    ];
    expect(borders.some((v) => v.includes("var(--color-field-border)"))).toBe(
      true,
    );
  });
});
