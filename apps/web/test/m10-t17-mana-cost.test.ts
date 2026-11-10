import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { manaCostLabel, parseManaCost } from "../src/mana-cost.ts";

// Acceptance tests for M10-T17 (AC1, AC2, AC5), unit part: the mana symbols
// (D-071, A-067; D-054).
//
// - parseManaCost(cost: string | null): one entry per face, each entry the
//   list of the symbols of that face, in order:
//   {kind:"generic",value} for {0}..{20}; {kind:"color",color} for W U B R G;
//   {kind:"colorless"} for {C}; {kind:"x"}; {kind:"snow"} for {S};
//   {kind:"hybrid",left,right} for {W/U} (left a colour) and {2/W} (left the
//   number 2); {kind:"phyrexian",colors} for {W/P} and {W/U/P};
//   {kind:"text",text} for any other symbol, braces included.
//   "" and null give []. Faces are split on " // "; an empty face is dropped.
// - manaCostLabel(cost): the Italian reading, symbols joined by ", ", faces
//   joined by " oppure ". An unknown symbol is read without its braces.
// - apps/web/src/mana-glyphs.ts names where the glyphs come from (AC5).

const COLORS = ["W", "U", "B", "R", "G"] as const;
type Color = (typeof COLORS)[number];

const COLOR_NAMES: Readonly<Record<Color, string>> = {
  W: "bianco",
  U: "blu",
  B: "nero",
  R: "rosso",
  G: "verde",
};

// The ten two-colour hybrids printed on cards.
const HYBRID_PAIRS: readonly (readonly [Color, Color])[] = [
  ["W", "U"],
  ["W", "B"],
  ["U", "B"],
  ["U", "R"],
  ["B", "R"],
  ["B", "G"],
  ["R", "G"],
  ["R", "W"],
  ["G", "W"],
  ["G", "U"],
];

const UNKNOWN_SYMBOLS = ["{21}", "{HW}", "{T}", "{Y}", "{C/W}", "{½}"] as const;

const color = (c: Color) => ({ kind: "color", color: c });
const generic = (value: number) => ({ kind: "generic", value });

describe("M10-T17-AC1: parseManaCost", () => {
  it("M10-T17-AC1: {2}{W}{U} gives one face with generic 2, white, blue", () => {
    expect(parseManaCost("{2}{W}{U}")).toEqual([
      [generic(2), color("W"), color("U")],
    ]);
  });

  it("M10-T17-AC1: the five colours, {C}, {X} and {S}", () => {
    expect(parseManaCost("{W}{U}{B}{R}{G}")).toEqual([COLORS.map(color)]);
    expect(parseManaCost("{C}")).toEqual([[{ kind: "colorless" }]]);
    expect(parseManaCost("{X}{X}{R}")).toEqual([
      [{ kind: "x" }, { kind: "x" }, color("R")],
    ]);
    expect(parseManaCost("{S}{S}")).toEqual([
      [{ kind: "snow" }, { kind: "snow" }],
    ]);
  });

  it("M10-T17-AC1: the numbers from 0 to 20 are generic", () => {
    for (let value = 0; value <= 20; value += 1) {
      expect(parseManaCost(`{${value}}`), `{${value}}`).toEqual([
        [generic(value)],
      ]);
    }
  });

  it("M10-T17-AC1: the hybrids {W/U} … {G/U} and {2/W} … {2/G}", () => {
    for (const [left, right] of HYBRID_PAIRS) {
      expect(parseManaCost(`{${left}/${right}}`), `{${left}/${right}}`).toEqual(
        [[{ kind: "hybrid", left, right }]],
      );
    }
    for (const right of COLORS) {
      expect(parseManaCost(`{2/${right}}`), `{2/${right}}`).toEqual([
        [{ kind: "hybrid", left: 2, right }],
      ]);
    }
    // The fixture hybrid card (D-026).
    expect(parseManaCost("{1}{R/W}{R/W}")).toEqual([
      [
        generic(1),
        { kind: "hybrid", left: "R", right: "W" },
        { kind: "hybrid", left: "R", right: "W" },
      ],
    ]);
  });

  it("M10-T17-AC1: the phyrexians {W/P} … {G/P} and the hybrid phyrexians {W/U/P}", () => {
    for (const c of COLORS) {
      expect(parseManaCost(`{${c}/P}`), `{${c}/P}`).toEqual([
        [{ kind: "phyrexian", colors: [c] }],
      ]);
    }
    for (const [left, right] of HYBRID_PAIRS) {
      expect(
        parseManaCost(`{${left}/${right}/P}`),
        `{${left}/${right}/P}`,
      ).toEqual([[{ kind: "phyrexian", colors: [left, right] }]]);
    }
    // The fixture phyrexian card (D-026).
    expect(parseManaCost("{1}{B/P}")).toEqual([
      [generic(1), { kind: "phyrexian", colors: ["B"] }],
    ]);
  });

  it("M10-T17-AC1: an unknown symbol stays a piece of text with its braces", () => {
    for (const symbol of UNKNOWN_SYMBOLS) {
      expect(parseManaCost(symbol), symbol).toEqual([
        [{ kind: "text", text: symbol }],
      ]);
    }
    expect(parseManaCost("{2}{HW}{W}")).toEqual([
      [generic(2), { kind: "text", text: "{HW}" }, color("W")],
    ]);
  });

  it("M10-T17-AC1: an empty cost and null give an empty list", () => {
    expect(parseManaCost("")).toEqual([]);
    expect(parseManaCost(null)).toEqual([]);
  });

  it("M10-T17-AC1: a card with two faces « // » gives two separate costs", () => {
    expect(parseManaCost("{3}{U} // {4}{U}{U}")).toEqual([
      [generic(3), color("U")],
      [generic(4), color("U"), color("U")],
    ]);
  });

  it("M10-T17-AC1: an empty face of a « // » cost is dropped", () => {
    expect(parseManaCost("{2}{G} // ")).toEqual([[generic(2), color("G")]]);
    expect(parseManaCost(" // {2}{G}")).toEqual([[generic(2), color("G")]]);
  });

  it("M10-T17-AC1: property: every symbol of every face comes back, in order", () => {
    const known = fc.constantFrom(
      ...Array.from({ length: 21 }, (_, n) => `{${n}}`),
      ...COLORS.map((c) => `{${c}}`),
      "{C}",
      "{X}",
      "{S}",
      ...HYBRID_PAIRS.map(([l, r]) => `{${l}/${r}}`),
      ...COLORS.map((c) => `{2/${c}}`),
      ...COLORS.map((c) => `{${c}/P}`),
      ...HYBRID_PAIRS.map(([l, r]) => `{${l}/${r}/P}`),
    );
    const symbol = fc.oneof(known, fc.constantFrom(...UNKNOWN_SYMBOLS));
    const face = fc.array(symbol, { minLength: 1, maxLength: 10 });
    fc.assert(
      fc.property(fc.array(face, { minLength: 1, maxLength: 2 }), (faces) => {
        const cost = faces.map((symbols) => symbols.join("")).join(" // ");
        const parsed = parseManaCost(cost);
        expect(parsed.map((symbols) => symbols.map(toSymbolText))).toEqual(
          faces,
        );
      }),
    );
  });
});

// Writes a parsed symbol back as Scryfall text, for the round trip.
function toSymbolText(symbol: unknown): string {
  const s = symbol as {
    kind: string;
    value?: number;
    color?: string;
    left?: string | number;
    right?: string;
    colors?: string[];
    text?: string;
  };
  switch (s.kind) {
    case "generic":
      return `{${String(s.value)}}`;
    case "color":
      return `{${String(s.color)}}`;
    case "colorless":
      return "{C}";
    case "x":
      return "{X}";
    case "snow":
      return "{S}";
    case "hybrid":
      return `{${String(s.left)}/${String(s.right)}}`;
    case "phyrexian":
      return `{${(s.colors ?? []).join("/")}/P}`;
    case "text":
      return String(s.text);
    default:
      throw new Error(`unknown kind ${s.kind}`);
  }
}

describe("M10-T17-AC2: manaCostLabel", () => {
  it("M10-T17-AC2: {2}{W}{U} reads «2, bianco, blu»", () => {
    expect(manaCostLabel("{2}{W}{U}")).toBe("2, bianco, blu");
  });

  it("M10-T17-AC2: the five colours read bianco, blu, nero, rosso, verde", () => {
    expect(manaCostLabel("{W}{U}{B}{R}{G}")).toBe(
      "bianco, blu, nero, rosso, verde",
    );
  });

  it("M10-T17-AC2: hybrids read «bianco o blu» and «2 o bianco»", () => {
    expect(manaCostLabel("{W/U}")).toBe("bianco o blu");
    expect(manaCostLabel("{2/W}")).toBe("2 o bianco");
    for (const [left, right] of HYBRID_PAIRS) {
      expect(manaCostLabel(`{${left}/${right}}`)).toBe(
        `${COLOR_NAMES[left]} o ${COLOR_NAMES[right]}`,
      );
    }
    expect(manaCostLabel("{1}{R/W}{R/W}")).toBe(
      "1, rosso o bianco, rosso o bianco",
    );
  });

  it("M10-T17-AC2: phyrexians read «bianco phyrexiano» and «bianco o blu phyrexiano»", () => {
    expect(manaCostLabel("{W/P}")).toBe("bianco phyrexiano");
    expect(manaCostLabel("{W/U/P}")).toBe("bianco o blu phyrexiano");
    expect(manaCostLabel("{1}{B/P}")).toBe("1, nero phyrexiano");
  });

  it("M10-T17-AC2: X reads «X», snow «neve», {C} «incolore»", () => {
    expect(manaCostLabel("{X}")).toBe("X");
    expect(manaCostLabel("{X}{R}{R}")).toBe("X, rosso, rosso");
    expect(manaCostLabel("{S}")).toBe("neve");
    expect(manaCostLabel("{C}")).toBe("incolore");
    expect(manaCostLabel("{0}")).toBe("0");
    expect(manaCostLabel("{20}")).toBe("20");
  });

  it("M10-T17-AC2: an empty cost reads as an empty string", () => {
    expect(manaCostLabel("")).toBe("");
  });

  it("M10-T17-AC2: two faces are joined by « oppure »", () => {
    expect(manaCostLabel("{3}{U} // {4}{U}{U}")).toBe(
      "3, blu oppure 4, blu, blu",
    );
    expect(manaCostLabel("{2}{G} // ")).toBe("2, verde");
  });

  it("M10-T17-AC2: an unknown symbol is read without its braces", () => {
    expect(manaCostLabel("{T}")).toBe("T");
    expect(manaCostLabel("{2}{HW}")).toBe("2, HW");
    expect(manaCostLabel("{C/W}")).toBe("C/W");
  });
});

describe("M10-T17-AC5: the provenance of the glyphs", () => {
  it("M10-T17-AC5: mana-glyphs.ts names the Mana font by Andrew Gioia, SIL OFL 1.1, © Wizards of the Coast and the repository", () => {
    const source = readFileSync(
      new URL("../src/mana-glyphs.ts", import.meta.url),
      "utf8",
    );
    for (const text of [
      "Mana",
      "Andrew Gioia",
      "SIL OFL 1.1",
      "Wizards of the Coast",
      "github.com/andrewgioia/mana",
    ]) {
      expect(source, text).toContain(text);
    }
  });
});
