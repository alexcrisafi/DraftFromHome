import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BASIC_CARD_NAMES,
  deckCounts,
  deckRows,
  initialDeckTab,
  moveOne,
  type DeckTab,
} from "../src/deck-rows.ts";

// Acceptance tests for M10-T28 (pure parts of AC1..AC4), unit part: the deck
// with the tabs «Main» / «Side» and one row per card name (D-085, D-088;
// A-004, A-022, A-023).
//
// - deckRows(cards, main, basics, tab): the rows of the tab, one per card
//   name, {name, count, ids, card, basic}. `ids` are the pool cardIdx of the
//   copies in the tab, in pool (input) order; `card` the first copy, null for
//   a basics-only row. In "main" a colour with n > 0 basics adds n to the row
//   named BASIC_CARD_NAMES[colour] (its own row when no pool card has that
//   name), `basic` = colour. No basics in "side". Rows in A-023 order of
//   their first copy (a basics-only row is a land with cmc 0).
// - deckCounts(cards, main, basics): {main: pool cards in main + basics,
//   side: pool cards not in main}.
// - initialDeckTab(saved): "main" when the saved deck has cards in the main
//   (pool cards or basics), else "side"; no saved deck → "side" (A-004).
// - moveOne(main, row, tab): a new set; moves ids[0] (the first copy in
//   pool order) to the other tab. Input not mutated.

type Card = {
  cardIdx: number;
  name: string;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
};

const NO_BASICS = { W: 0, U: 0, B: 0, R: 0, G: 0 };

function card(
  cardIdx: number,
  name: string,
  colors: string[],
  cmc: number | null,
  typeLine: string | null,
): Card {
  return { cardIdx, name, typeLine, cmc, colors };
}

// Pool in pick order, with duplicate names.
const POOL: readonly Card[] = [
  card(10, "Lightning Bolt", ["R"], 1, "Instant"),
  card(11, "Llanowar Elves", ["G"], 1, "Creature — Elf Druid"),
  card(12, "Lightning Bolt", ["R"], 1, "Instant"),
  card(13, "Counterspell", ["U"], 2, "Instant"),
  card(14, "Llanowar Elves", ["G"], 1, "Creature — Elf Druid"),
  card(15, "Lightning Bolt", ["R"], 1, "Instant"),
  card(16, "Sol Ring", [], 1, "Artifact"),
  card(17, "Lightning Helix", ["R", "W"], 2, "Instant"),
  card(18, "Forest", [], 0, "Basic Land — Forest"),
  card(19, "Swords to Plowshares", ["W"], 1, "Instant"),
];

type Brief = { name: string; count: number; ids: number[] };

function brief(
  rows: readonly { name: string; count: number; ids: readonly number[] }[],
): Brief[] {
  return rows.map(({ name, count, ids }) => ({ name, count, ids: [...ids] }));
}

describe("M10-T28 deck rows", () => {
  it("M10-T28-AC1: the tab counts are main = pool cards in main + basics, side = the rest of the pool", () => {
    expect(deckCounts(POOL, new Set(), NO_BASICS)).toEqual({
      main: 0,
      side: 10,
    });
    expect(
      deckCounts(POOL, new Set([10, 12, 13]), { ...NO_BASICS, G: 8, U: 1 }),
    ).toEqual({ main: 12, side: 7 });
    // Ids outside the pool do not count.
    expect(deckCounts(POOL, new Set([10, 999]), NO_BASICS)).toEqual({
      main: 1,
      side: 9,
    });
  });

  it("M10-T28-AC1: the page opens on «Main» when the saved deck has cards in the main, else on «Side»", () => {
    expect(initialDeckTab(null)).toBe("side");
    expect(initialDeckTab({ main: [], basics: NO_BASICS })).toBe("side");
    expect(initialDeckTab({ main: [10], basics: NO_BASICS })).toBe("main");
    expect(initialDeckTab({ main: [], basics: { ...NO_BASICS, G: 3 } })).toBe(
      "main",
    );
  });

  it("M10-T28-AC3: one row per name with the quantity, in A-023 order (colour, then cost, then name)", () => {
    expect(brief(deckRows(POOL, new Set(), NO_BASICS, "side"))).toEqual([
      { name: "Swords to Plowshares", count: 1, ids: [19] },
      { name: "Counterspell", count: 1, ids: [13] },
      { name: "Lightning Bolt", count: 3, ids: [10, 12, 15] },
      { name: "Llanowar Elves", count: 2, ids: [11, 14] },
      { name: "Lightning Helix", count: 1, ids: [17] },
      { name: "Sol Ring", count: 1, ids: [16] },
      { name: "Forest", count: 1, ids: [18] },
    ]);
    expect(deckRows(POOL, new Set(), NO_BASICS, "main")).toEqual([]);
  });

  it("M10-T28-AC3: a row holds only the copies of its tab; card is the first copy in pool order", () => {
    const main = new Set([12, 15, 14]);
    const mainRows = deckRows(POOL, main, NO_BASICS, "main");
    expect(brief(mainRows)).toEqual([
      { name: "Lightning Bolt", count: 2, ids: [12, 15] },
      { name: "Llanowar Elves", count: 1, ids: [14] },
    ]);
    expect(mainRows[0]?.card).toBe(POOL[2]);
    expect(mainRows[0]?.basic).toBeNull();
    const sideRows = brief(deckRows(POOL, main, NO_BASICS, "side"));
    expect(sideRows).toContainEqual({
      name: "Lightning Bolt",
      count: 1,
      ids: [10],
    });
    expect(sideRows).toContainEqual({
      name: "Llanowar Elves",
      count: 1,
      ids: [11],
    });
  });

  it("M10-T28-AC3: every card of the pool is in exactly one row of exactly one tab (property)", () => {
    const names = ["A", "B", "Forest", "C c", "Èco"];
    const arbCards = fc
      .array(
        fc.record({
          name: fc.constantFrom(...names),
          colors: fc.subarray(["W", "U", "B", "R", "G"]),
          cmc: fc.option(fc.integer({ min: 0, max: 8 }), { nil: null }),
          typeLine: fc.constantFrom("Instant", "Land", null),
        }),
        { maxLength: 25 },
      )
      .map((list) => list.map((c, i): Card => ({ ...c, cardIdx: i * 3 + 1 })));
    fc.assert(
      fc.property(arbCards, fc.func(fc.boolean()), (cards, inMain) => {
        const main = new Set(
          cards.filter((c) => inMain(c.cardIdx)).map((c) => c.cardIdx),
        );
        const before = JSON.stringify(cards);
        const seen: number[] = [];
        for (const tab of ["main", "side"] as const) {
          const rows = deckRows(cards, main, NO_BASICS, tab);
          expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
          for (const row of rows) {
            expect(row.count).toBe(row.ids.length);
            expect(row.ids.length).toBeGreaterThan(0);
            const poolOrder = cards
              .filter(
                (c) =>
                  c.name === row.name &&
                  main.has(c.cardIdx) === (tab === "main"),
              )
              .map((c) => c.cardIdx);
            expect(row.ids).toEqual(poolOrder);
            seen.push(...row.ids);
          }
        }
        expect(seen.sort((a, b) => a - b)).toEqual(
          cards.map((c) => c.cardIdx).sort((a, b) => a - b),
        );
        expect(JSON.stringify(cards)).toBe(before);
      }),
    );
  });

  it("M10-T28-AC2: a tap moves one copy, the first in pool order, in both directions", () => {
    const side = deckRows(POOL, new Set(), NO_BASICS, "side");
    const bolt = side.find((r) => r.name === "Lightning Bolt");
    if (bolt === undefined) {
      throw new Error("no Lightning Bolt row");
    }
    const empty: ReadonlySet<number> = new Set();
    const one = moveOne(empty, bolt, "side");
    expect([...one]).toEqual([10]);
    expect(empty.size).toBe(0);
    expect(deckCounts(POOL, one, NO_BASICS)).toEqual({ main: 1, side: 9 });

    const two = moveOne(
      one,
      deckRows(POOL, one, NO_BASICS, "side").find(
        (r) => r.name === "Lightning Bolt",
      ) ?? bolt,
      "side",
    );
    expect([...two].sort((a, b) => a - b)).toEqual([10, 12]);
    expect(brief(deckRows(POOL, two, NO_BASICS, "main"))).toEqual([
      { name: "Lightning Bolt", count: 2, ids: [10, 12] },
    ]);

    const mainBolt = deckRows(POOL, two, NO_BASICS, "main")[0];
    if (mainBolt === undefined) {
      throw new Error("no main row");
    }
    const back = moveOne(two, mainBolt, "main");
    expect([...back]).toEqual([12]);
    expect([...two].sort((a, b) => a - b)).toEqual([10, 12]);
    expect(deckCounts(POOL, back, NO_BASICS)).toEqual({ main: 1, side: 9 });
  });

  it("M10-T28-AC2: moving a copy changes the counts by exactly one (property)", () => {
    fc.assert(
      fc.property(
        fc.subarray(POOL.map((c) => c.cardIdx)),
        fc.constantFrom<DeckTab>("main", "side"),
        fc.nat(),
        (inMain, tab, pick) => {
          const main = new Set(inMain);
          const rows = deckRows(POOL, main, NO_BASICS, tab);
          if (rows.length === 0) {
            return;
          }
          const row = rows[pick % rows.length];
          if (row === undefined) {
            throw new Error("no row");
          }
          const before = deckCounts(POOL, main, NO_BASICS);
          const after = deckCounts(POOL, moveOne(main, row, tab), NO_BASICS);
          const delta = tab === "side" ? 1 : -1;
          expect(after).toEqual({
            main: before.main + delta,
            side: before.side - delta,
          });
        },
      ),
    );
  });

  it("M10-T28-AC4: basics are main rows with English names («8x Forest»), never in the side", () => {
    expect(BASIC_CARD_NAMES).toEqual({
      W: "Plains",
      U: "Island",
      B: "Swamp",
      R: "Mountain",
      G: "Forest",
    });
    const cards = POOL.filter((c) => c.name !== "Forest");
    const basics = { ...NO_BASICS, G: 8, W: 2 };
    const rows = deckRows(cards, new Set([13]), basics, "main");
    expect(brief(rows)).toEqual([
      { name: "Counterspell", count: 1, ids: [13] },
      { name: "Forest", count: 8, ids: [] },
      { name: "Plains", count: 2, ids: [] },
    ]);
    const forest = rows[1];
    if (forest === undefined) {
      throw new Error("no Forest row");
    }
    expect(forest.basic).toBe("G");
    expect(forest.card).toBeNull();
    // A tap on a basics-only row moves nothing.
    expect([...moveOne(new Set([13]), forest, "main")]).toEqual([13]);
    expect(
      deckRows(cards, new Set(), basics, "side").map((r) => r.name),
    ).not.toContain("Forest");
  });

  it("M10-T28-AC4: a pool card with a basic's name in the main shares the basics row", () => {
    const basics = { ...NO_BASICS, G: 8 };
    const inMain = deckRows(POOL, new Set([18]), basics, "main");
    expect(brief(inMain)).toEqual([{ name: "Forest", count: 9, ids: [18] }]);
    expect(inMain[0]?.basic).toBe("G");
    expect(inMain[0]?.card).toBe(POOL[8]);
    // The pool Forest in the side is its own row; the basics stay in main.
    const inSide = deckRows(POOL, new Set(), basics, "side");
    expect(brief(inSide)).toContainEqual({
      name: "Forest",
      count: 1,
      ids: [18],
    });
    expect(brief(deckRows(POOL, new Set(), basics, "main"))).toEqual([
      { name: "Forest", count: 8, ids: [] },
    ]);
  });
});
