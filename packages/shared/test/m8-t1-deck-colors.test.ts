import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DECK_COLOR_MIN_CARDS, deckColors, winRate } from "../src/index";

// Acceptance tests for M8-T1, shared part (design: Statistiche; D-046,
// A-030, A-031, A-033).
//
// deckColors(counts, min = DECK_COLOR_MIN_CARDS): `counts` is the number of
// main cards of each colour (lands and basics are colourless, so they never
// count). A colour is in the deck with at least `min` cards (3 by default).
// The result is the exact combination in WUBRG order, or "C" with no colour.
//
// winRate(won, drawn, lost): won ÷ (won + drawn + lost), a draw is not a win;
// null with no matches.

type Counts = { W: number; U: number; B: number; R: number; G: number };

function counts(partial: Partial<Counts>): Counts {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, ...partial };
}

const WUBRG = ["W", "U", "B", "R", "G"] as const;

describe("M8-T1 deckColors", () => {
  it("M8-T1-AC3: the default threshold is 3 cards", () => {
    expect(DECK_COLOR_MIN_CARDS).toBe(3);
  });

  it("M8-T1-AC3: a colour counts with 3 or more cards, not with 2 (splash)", () => {
    expect(deckColors(counts({ W: 3 }))).toBe("W");
    expect(deckColors(counts({ W: 2 }))).toBe("C");
    expect(deckColors(counts({ B: 9, R: 2 }))).toBe("B");
    expect(deckColors(counts({ W: 3, U: 3 }))).toBe("WU");
    expect(deckColors(counts({ U: 3, W: 3, G: 2 }))).toBe("WU");
  });

  it("M8-T1-AC3: the combination is in WUBRG order, whatever the key order", () => {
    expect(deckColors({ R: 4, B: 5, U: 3, W: 0, G: 0 })).toBe("UBR");
    expect(deckColors({ G: 5, W: 5, U: 0, B: 0, R: 0 })).toBe("WG");
    expect(deckColors(counts({ W: 3, U: 3, B: 3, R: 3, G: 3 }))).toBe("WUBRG");
    expect(deckColors(counts({ G: 7, R: 3 }))).toBe("RG");
  });

  it("M8-T1-AC3: a deck with no colour over the threshold is C", () => {
    expect(deckColors(counts({}))).toBe("C");
    expect(deckColors(counts({ W: 1, U: 2, B: 2, R: 1, G: 2 }))).toBe("C");
  });

  it("M8-T1-AC3: the threshold can be passed", () => {
    expect(deckColors(counts({ W: 2, U: 1 }), 2)).toBe("W");
    expect(deckColors(counts({ W: 2, U: 1 }), 1)).toBe("WU");
    expect(deckColors(counts({ W: 4, U: 5 }), 5)).toBe("U");
  });

  it("M8-T1-AC3: property: a colour is in the result iff its count reaches the threshold, in WUBRG order", () => {
    const count = fc.nat({ max: 20 });
    fc.assert(
      fc.property(
        fc.record({ W: count, U: count, B: count, R: count, G: count }),
        fc.integer({ min: 1, max: 10 }),
        (c, min) => {
          const want = WUBRG.filter((color) => c[color] >= min).join("");
          expect(deckColors(c, min)).toBe(want === "" ? "C" : want);
        },
      ),
    );
  });
});

describe("M8-T1 winRate", () => {
  it("M8-T1-AC5: won ÷ matches, a draw is not a win", () => {
    expect(winRate(1, 1, 2)).toBe(0.25);
    expect(winRate(2, 1, 0)).toBe(2 / 3);
    expect(winRate(0, 3, 0)).toBe(0);
    expect(winRate(3, 0, 0)).toBe(1);
  });

  it("M8-T1-AC5: no matches give null", () => {
    expect(winRate(0, 0, 0)).toBeNull();
  });
});
