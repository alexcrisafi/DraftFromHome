import { buildCubeJson } from "@mtg-draft/fakes/fixtures";
import { describe, expect, it } from "vitest";
import {
  compactCardSchema,
  parseCubeJson,
  type CompactCard,
  type CubeResult,
} from "../src/index";

// Acceptance tests for M10-T9-AC1 (part a; D-059, A-057, DEV-015):
// `parseCubeJson` also reads `details.elo`. A finite number between 0 and
// 10000 becomes `elo` in the compact card; absent or not valid gives
// `elo: null` and the cube does not fail. The other M3-T1 rules stay (D-032).
// `compactCardSchema` accepts cards with and without `elo`.

type Json = Record<string, unknown>;
type Parsed = { name: string; cards: CompactCard[] };

// The card of the fixture whose elo each case changes.
const TARGET = 5;

function fixtureJson(): Json {
  return JSON.parse(JSON.stringify(buildCubeJson())) as Json;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mainboardOf(cube: Json): Json[] {
  const cards = cube.cards;
  if (!isRecord(cards) || !Array.isArray(cards.mainboard)) {
    throw new Error("fixture: no cards.mainboard");
  }
  return cards.mainboard.map((card: unknown, i) => {
    if (!isRecord(card)) {
      throw new Error(`fixture: mainboard[${String(i)}] is not an object`);
    }
    return card;
  });
}

function detailsOf(card: Json): Json {
  if (!isRecord(card.details)) {
    throw new Error("fixture: details is not an object");
  }
  return card.details;
}

function expectOk(result: CubeResult<Parsed>): Parsed {
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function cardAt(parsed: Parsed, index: number): CompactCard {
  const card = parsed.cards[index];
  if (card === undefined) {
    throw new Error(`no parsed card ${String(index)}`);
  }
  return card;
}

/** Fixture copy with `details.elo` of the TARGET card set (or deleted). */
function withTargetElo(value: unknown, remove = false): Json {
  const cube = fixtureJson();
  const details = detailsOf(mainboardOf(cube)[TARGET] ?? {});
  if (remove) {
    delete details.elo;
  } else {
    details.elo = value;
  }
  return cube;
}

/** A copy of `card` without the `elo` key. */
function dropElo(card: CompactCard): Json {
  const copy: Json = { ...card };
  delete copy.elo;
  return copy;
}

/** The parsed cube without the elo of each card, to compare the rest. */
function withoutElo(parsed: Parsed): Json[] {
  return parsed.cards.map(dropElo);
}

describe("M10-T9 parseCubeJson reads details.elo", () => {
  it("M10-T9-AC1: every compact card has elo, the number of details.elo or null when absent", () => {
    const cube = fixtureJson();
    const mainboard = mainboardOf(cube);
    // Precondition on the fixture: some cards have an elo, some do not.
    const withElo = mainboard.filter(
      (card) => typeof detailsOf(card).elo === "number",
    );
    expect(withElo.length).toBeGreaterThan(0);
    expect(withElo.length).toBeLessThan(mainboard.length);
    expect(
      withElo.some((card) => !Number.isInteger(detailsOf(card).elo)),
      "the fixture has a fractional elo",
    ).toBe(true);

    const parsed = expectOk(parseCubeJson(cube));
    expect(parsed.cards).toHaveLength(mainboard.length);
    mainboard.forEach((card, i) => {
      const compact = parsed.cards[i];
      expect(compact, `card ${String(i)}`).toHaveProperty("elo");
      const elo = detailsOf(card).elo;
      expect(compact?.elo, `card ${String(i)}`).toBe(
        typeof elo === "number" ? elo : null,
      );
    });
  });

  it.each([
    ["zero", 0],
    ["the maximum", 10000],
    ["an integer", 1500],
    ["a float", 1234.5678],
    ["just above zero", 0.001],
  ])(
    "M10-T9-AC1: a finite elo between 0 and 10000 is kept as it is (%s)",
    (_label, value) => {
      const parsed = expectOk(parseCubeJson(withTargetElo(value)));
      expect(cardAt(parsed, TARGET).elo).toBe(value);
    },
  );

  it.each([
    ["absent", undefined, true],
    ["null", null, false],
    ["NaN", Number.NaN, false],
    ["Infinity", Number.POSITIVE_INFINITY, false],
    ["-Infinity", Number.NEGATIVE_INFINITY, false],
    ["negative", -1, false],
    ["slightly negative", -0.5, false],
    ["above 10000", 10000.5, false],
    ["far above 10000", 1e9, false],
    ["a numeric string", "1500", false],
    ["a word", "high", false],
    ["a boolean", true, false],
    ["an object", { value: 1500 }, false],
    ["an array", [1500], false],
  ] as const)(
    "M10-T9-AC1: an elo absent or not valid gives null and the cube does not fail (%s)",
    (_label, value, remove) => {
      const expected = expectOk(parseCubeJson(fixtureJson()));
      const result = parseCubeJson(withTargetElo(value, remove));
      const parsed = expectOk(result);

      expect(cardAt(parsed, TARGET)).toHaveProperty("elo", null);
      // Nothing else changes: same name, same cards, same other fields.
      expect(parsed.name).toBe(expected.name);
      expect(withoutElo(parsed)).toEqual(withoutElo(expected));
      parsed.cards.forEach((card, i) => {
        if (i !== TARGET) {
          expect(card.elo, `card ${String(i)}`).toBe(expected.cards[i]?.elo);
        }
      });
    },
  );

  it("M10-T9-AC1: an invalid elo on every card still parses, all elo null", () => {
    const cube = fixtureJson();
    const values: unknown[] = [Number.NaN, -3, 20000, "1200", null, false];
    mainboardOf(cube).forEach((card, i) => {
      detailsOf(card).elo = values[i % values.length];
    });
    const parsed = expectOk(parseCubeJson(cube));
    expect(parsed.cards.every((card) => card.elo === null)).toBe(true);
  });

  it("M10-T9-AC1: the other M3-T1 rules stay: a broken card still fails the cube with its path", () => {
    const cube = withTargetElo(1500);
    detailsOf(mainboardOf(cube)[TARGET] ?? {}).cmc = "3";
    expect(parseCubeJson(cube)).toEqual({
      ok: false,
      error: {
        code: "INVALID_CUBE_JSON",
        path: `cards.mainboard[${String(TARGET)}].details.cmc`,
        message: expect.any(String),
      },
    });
  });

  it("M10-T9-AC1: compactCardSchema accepts cards with a number elo, with elo null and without elo", () => {
    const parsed = expectOk(parseCubeJson(fixtureJson()));
    const withoutKey = dropElo(cardAt(parsed, TARGET));

    const cases: [string, unknown][] = [
      ["with elo", { ...withoutKey, elo: 1523.25 }],
      ["elo zero", { ...withoutKey, elo: 0 }],
      ["elo 10000", { ...withoutKey, elo: 10000 }],
      ["elo null", { ...withoutKey, elo: null }],
      ["without elo", withoutKey],
    ];
    for (const [label, card] of cases) {
      const result = compactCardSchema.safeParse(card);
      expect(result.success, label).toBe(true);
    }

    // Every card the parser gives is accepted as it is.
    for (const card of parsed.cards) {
      expect(compactCardSchema.safeParse(card).success, card.name).toBe(true);
    }
  });
});
