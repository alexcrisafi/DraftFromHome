import { describe, expect, it } from "vitest";
import {
  AUTOPICK_COLOR_BONUS,
  AUTOPICK_DEFAULT_ELO,
  PICK_TIMER_MS,
  autopickChoice,
} from "../src/index";
import type { DraftState, EngineResult, PackInPlay } from "../src/index";
import { expectErr, expectOk } from "./helpers/pick-log";

// Acceptance tests for M10-T9-AC4…AC7 (part a; D-059, A-057, D-027, D-028,
// DEV-015): `autopickChoice(state, seatNo, cards, seed)` chooses the cards of
// an autopick from the head pack of the seat.
//
// Contract used by these tests (the card does not fix the shapes; see the
// report of the test author):
// - `cards` is a list of card data, one entry per card_idx, for the cards of
//   the head pack and of the pool (more entries are allowed):
//   `{cardIdx, elo: number | null, colors: ("W"|"U"|"B"|"R"|"G")[],
//   typeLine: string | null}`, the cube_cards row.
// - The result is an `EngineResult` whose value is the list of the chosen
//   card_idx, exactly `picksPerPass` of them, ready for `applyPick`.
//
// Score: elo (AUTOPICK_DEFAULT_ELO = 1200 when null) + AUTOPICK_COLOR_BONUS
// (100) when the card has colours and all of them are among the 2 main
// colours of the pool (most present among the taken cards; ties in W, U, B,
// R, G order; only colours present at least once). Ties: creatures (front
// face type), then other spells, then lands, then a fixed order from the
// draft seed with the stream `autopick:<seat>:<seatPickNo>`.
//
// States are built by hand: plain data, only the parts the autopick reads.

type Color = "W" | "U" | "B" | "R" | "G";

/** One entry of `cards`, the shape of a cube_cards row. */
interface CardData {
  readonly cardIdx: number;
  readonly elo: number | null;
  readonly colors: readonly Color[];
  readonly typeLine: string | null;
}

const BONUS = 100;
const DEFAULT_ELO = 1200;
const SEED = "m10-t9-seed";
// Draft seeds for the checks that must hold whatever the seed.
const SEEDS = Array.from({ length: 60 }, (_, i) => `m10-t9-seed-${i}`);

let nextIdx = 1000;

/** A card with fresh card_idx. Default: colourless instant, elo 1000. */
function card(fields: Partial<Omit<CardData, "cardIdx">> = {}): CardData {
  nextIdx += 1;
  return {
    cardIdx: nextIdx,
    elo: 1000,
    colors: [],
    typeLine: "Instant",
    ...fields,
  };
}

/** A pool card of the given colours, data only matters for the colours. */
function poolCard(...colors: Color[]): CardData {
  return card({ colors, typeLine: "Instant", elo: 1000 });
}

interface StateOptions {
  readonly head: readonly CardData[];
  readonly pool?: readonly CardData[];
  /** Raw card_idx in the pool (cards without data). */
  readonly poolIdxs?: readonly number[];
  readonly seatNo?: number;
  readonly players?: number;
  readonly picksPerPass?: number;
  /** More packs in the queue of the seat, after the head. */
  readonly behind?: readonly (readonly number[])[];
  /** Pack in the queue of another seat (seat 0 or 1, not seatNo). */
  readonly otherQueue?: readonly number[];
  /** Decisions already made by the seat. Default: pool size / n. */
  readonly decisions?: number;
}

function pack(cards: readonly number[], originSeat: number): PackInPlay {
  return { round: 1, originSeat, cards: [...cards], arrivedAt: 0 };
}

/** A running draft in round 1 with the given head pack and pool. */
function stateWith(options: StateOptions): DraftState {
  const seatNo = options.seatNo ?? 0;
  const players = options.players ?? 2;
  const n = options.picksPerPass ?? 1;
  const poolIdxs = [
    ...(options.poolIdxs ?? []),
    ...(options.pool ?? []).map((c) => c.cardIdx),
  ];
  const head = options.head.map((c) => c.cardIdx);
  const decisions = options.decisions ?? Math.floor(poolIdxs.length / n);
  const packSize = Math.max(head.length + decisions * n, n);
  const other = seatNo === 0 ? 1 : 0;
  return {
    config: { players, packsPerPlayer: 1, packSize, picksPerPass: n },
    status: "running",
    round: 1,
    seats: Array.from({ length: players }, (_, s) => {
      if (s === seatNo) {
        return {
          queue: [
            pack(head, seatNo),
            ...(options.behind ?? []).map((cards, i) =>
              pack(cards, (seatNo + i + 1) % players),
            ),
          ],
          pool: poolIdxs,
          decisions,
        };
      }
      return {
        queue:
          s === other && options.otherQueue !== undefined
            ? [pack(options.otherQueue, other)]
            : [],
        pool: [],
        decisions: 0,
      };
    }),
  };
}

function allCards(options: StateOptions): CardData[] {
  return [...options.head, ...(options.pool ?? [])];
}

function run(
  options: StateOptions,
  seed: string = SEED,
  cards: readonly CardData[] = allCards(options),
): EngineResult<readonly number[]> {
  return autopickChoice(
    stateWith(options),
    options.seatNo ?? 0,
    cards,
    seed,
  ) as EngineResult<readonly number[]>;
}

/** The chosen card_idx, sorted. */
function choose(options: StateOptions, seed: string = SEED): number[] {
  return [...expectOk(run(options, seed))].sort((a, b) => a - b);
}

function idxs(...cards: CardData[]): number[] {
  return cards.map((c) => c.cardIdx).sort((a, b) => a - b);
}

/** The choice is `expected` for every seed of SEEDS. */
function expectAlways(options: StateOptions, expected: number[]): void {
  for (const seed of SEEDS) {
    expect(choose(options, seed), seed).toEqual(expected);
  }
}

describe("M10-T9 autopick constants", () => {
  it("M10-T9-AC5: AUTOPICK_COLOR_BONUS is 100", () => {
    expect(AUTOPICK_COLOR_BONUS).toBe(BONUS);
  });

  it("M10-T9-AC6: AUTOPICK_DEFAULT_ELO is 1200", () => {
    expect(AUTOPICK_DEFAULT_ELO).toBe(DEFAULT_ELO);
  });

  it("M10-T9-AC10: PICK_TIMER_MS is 15 minutes", () => {
    expect(PICK_TIMER_MS).toBe(15 * 60 * 1000);
  });
});

describe("M10-T9 autopick without taken cards", () => {
  it("M10-T9-AC4: with no taken cards it chooses the card with the highest elo", () => {
    const best = card({ elo: 1712.5 });
    const head = [
      card({ elo: 1300 }),
      best,
      card({ elo: 1500 }),
      card({ elo: 900 }),
      card({ elo: 1712.4 }),
    ];
    expectAlways({ head }, idxs(best));
  });

  it("M10-T9-AC4: with picks_per_pass 2 and 3 it chooses the 2 and 3 highest elo", () => {
    const a = card({ elo: 1800 });
    const b = card({ elo: 1650 });
    const c = card({ elo: 1600.75 });
    const rest = [card({ elo: 1600.5 }), card({ elo: 1200 }), card({ elo: 0 })];
    const head = [rest[0], c, a, rest[1], b, rest[2]].filter(
      (x): x is CardData => x !== undefined,
    );
    expectAlways({ head, picksPerPass: 2 }, idxs(a, b));
    expectAlways({ head, picksPerPass: 3 }, idxs(a, b, c));
  });

  it("M10-T9-AC4: without taken cards colours and types give no advantage over a higher elo", () => {
    const colorless = card({ elo: 1501, colors: [] });
    const red = card({ elo: 1500, colors: ["R"] });
    expectAlways({ head: [red, colorless] }, idxs(colorless));

    const land = card({ elo: 1501, typeLine: "Land" });
    const creature = card({ elo: 1500, typeLine: "Creature — Elf" });
    expectAlways({ head: [creature, land] }, idxs(land));
  });
});

describe("M10-T9 colour bonus", () => {
  it("M10-T9-AC5: a card in the main colours with elo e beats an off-colour card with e + bonus − 1 and loses to e + bonus + 1", () => {
    // Pool: R, R, G. Main colours: R and G.
    const pool = [poolCard("R"), poolCard("R"), poolCard("G")];
    const e = 1500;

    const inColor = card({ elo: e, colors: ["R"] });
    const justBelow = card({ elo: e + BONUS - 1, colors: ["U"] });
    expectAlways({ head: [justBelow, inColor], pool }, idxs(inColor));

    const inColor2 = card({ elo: e, colors: ["G"] });
    const justAbove = card({ elo: e + BONUS + 1, colors: ["U"] });
    expectAlways({ head: [inColor2, justAbove], pool }, idxs(justAbove));

    // Same with a fractional elo.
    const frac = card({ elo: 1433.25, colors: ["R"] });
    const fracBelow = card({ elo: 1433.25 + BONUS - 0.5, colors: ["B"] });
    expectAlways({ head: [fracBelow, frac], pool }, idxs(frac));
  });

  it("M10-T9-AC5: a multicolour card gets the bonus only when all its colours are main", () => {
    const pool = [poolCard("R"), poolCard("R"), poolCard("G")];

    const both = card({ elo: 1500, colors: ["R", "G"] });
    const off = card({ elo: 1599, colors: ["U"] });
    expectAlways({ head: [off, both], pool }, idxs(both));

    // R and U: U is not main, so no bonus (1500 < 1501).
    const partial = card({ elo: 1500, colors: ["R", "U"] });
    const other = card({ elo: 1501, colors: ["W"] });
    expectAlways({ head: [partial, other], pool }, idxs(other));
  });

  it("M10-T9-AC5: colourless cards get no bonus", () => {
    // Pool: R, R. A colourless 1500 against a red 1401 (1501 with bonus).
    const pool = [poolCard("R"), poolCard("R")];
    const colorless = card({ elo: 1500, colors: [] });
    const red = card({ elo: 1401, colors: ["R"] });
    expectAlways({ head: [colorless, red], pool }, idxs(red));

    // A colourless land: no bonus either.
    const land = card({ elo: 1500, colors: [], typeLine: "Land" });
    const red2 = card({ elo: 1401, colors: ["R"], typeLine: "Land" });
    expectAlways({ head: [land, red2], pool }, idxs(red2));
  });

  it("M10-T9-AC5: off-colour cards get no bonus", () => {
    const pool = [poolCard("W"), poolCard("W"), poolCard("U")];
    const offColor = card({ elo: 1500, colors: ["B"] });
    const inColor = card({ elo: 1401, colors: ["U"] });
    expectAlways({ head: [offColor, inColor], pool }, idxs(inColor));
  });

  it("M10-T9-AC5: the main colours are the 2 most present, also with a multicolour pool card", () => {
    // Pool: G, G, G, U, U, W. Main: G and U; W is third.
    const pool = [
      poolCard("G"),
      poolCard("G"),
      poolCard("G"),
      poolCard("U"),
      poolCard("U"),
      poolCard("W"),
    ];
    const white = card({ elo: 1500, colors: ["W"] });
    const black = card({ elo: 1501, colors: ["B"] });
    expectAlways({ head: [white, black], pool }, idxs(black));
    const blue = card({ elo: 1401, colors: ["U"] });
    const red = card({ elo: 1500, colors: ["R"] });
    expectAlways({ head: [red, blue], pool }, idxs(blue));

    // A U/B pool card counts for U and for B: pool U/B, B gives B 2, U 1.
    const multi = [poolCard("U", "B"), poolCard("B")];
    const u = card({ elo: 1401, colors: ["U"] });
    const g = card({ elo: 1500, colors: ["G"] });
    expectAlways({ head: [g, u], pool: multi }, idxs(u));
  });

  it("M10-T9-AC5: on a tie in the counts the W, U, B, R, G order decides", () => {
    // Pool: G, R, W, one each. Main: W and R; G is out.
    const pool = [poolCard("G"), poolCard("R"), poolCard("W")];
    const green = card({ elo: 1500, colors: ["G"] });
    const blue = card({ elo: 1501, colors: ["U"] });
    expectAlways({ head: [green, blue], pool }, idxs(blue));
    const white = card({ elo: 1401, colors: ["W"] });
    const blue2 = card({ elo: 1500, colors: ["U"] });
    expectAlways({ head: [blue2, white], pool }, idxs(white));
    const red = card({ elo: 1401, colors: ["R"] });
    const blue3 = card({ elo: 1500, colors: ["U"] });
    expectAlways({ head: [blue3, red], pool }, idxs(red));

    // Pool: G, G, B, U. G first; B and U tie, U comes first in WUBRG.
    const pool2 = [poolCard("G"), poolCard("G"), poolCard("B"), poolCard("U")];
    const u = card({ elo: 1401, colors: ["U"] });
    const w = card({ elo: 1500, colors: ["W"] });
    expectAlways({ head: [w, u], pool: pool2 }, idxs(u));
    const b = card({ elo: 1500, colors: ["B"] });
    const w2 = card({ elo: 1501, colors: ["W"] });
    expectAlways({ head: [b, w2], pool: pool2 }, idxs(w2));
  });

  it("M10-T9-AC5: only colours present among the taken cards count as main", () => {
    // Pool: R only (and a colourless card). Main: R alone; W is not main
    // even if it comes first in WUBRG.
    const pool = [poolCard("R"), poolCard()];
    const white = card({ elo: 1500, colors: ["W"] });
    const blue = card({ elo: 1501, colors: ["U"] });
    expectAlways({ head: [white, blue], pool }, idxs(blue));
    const red = card({ elo: 1401, colors: ["R"] });
    const blue2 = card({ elo: 1500, colors: ["U"] });
    expectAlways({ head: [blue2, red], pool }, idxs(red));
    // R/W: W is not main, so no bonus.
    const rw = card({ elo: 1500, colors: ["R", "W"] });
    const blue3 = card({ elo: 1501, colors: ["U"] });
    expectAlways({ head: [rw, blue3], pool }, idxs(blue3));

    // Only colourless taken cards: no main colour, no bonus.
    const grey = [poolCard(), poolCard()];
    const red2 = card({ elo: 1500, colors: ["R"] });
    const colorless = card({ elo: 1501 });
    expectAlways({ head: [red2, colorless], pool: grey }, idxs(colorless));
  });

  it("M10-T9-AC5: with picks_per_pass 2 the bonus picks the two in-colour cards", () => {
    const pool = [poolCard("G"), poolCard("G")];
    const g1 = card({ elo: 1450, colors: ["G"] });
    const g2 = card({ elo: 1440, colors: ["G"] });
    const u1 = card({ elo: 1500, colors: ["U"] });
    const u2 = card({ elo: 1520, colors: ["U"] });
    expectAlways(
      { head: [u1, g1, u2, g2], pool, picksPerPass: 2 },
      idxs(g1, g2),
    );
  });
});

describe("M10-T9 default elo and ties", () => {
  it("M10-T9-AC6: a card without elo counts as 1200", () => {
    const noElo = card({ elo: null });
    const below = card({ elo: 1199 });
    expectAlways({ head: [below, noElo] }, idxs(noElo));

    const noElo2 = card({ elo: null });
    const above = card({ elo: 1201 });
    expectAlways({ head: [noElo2, above] }, idxs(above));

    // With the colour bonus: 1200 + 100 against 1299 and 1301.
    const pool = [poolCard("R")];
    const redNoElo = card({ elo: null, colors: ["R"] });
    const blue = card({ elo: 1299, colors: ["U"] });
    expectAlways({ head: [blue, redNoElo], pool }, idxs(redNoElo));
    const redNoElo2 = card({ elo: null, colors: ["R"] });
    const blue2 = card({ elo: 1301, colors: ["U"] });
    expectAlways({ head: [redNoElo2, blue2], pool }, idxs(blue2));
  });

  it("M10-T9-AC6: on equal score creatures come first, then other spells, then lands", () => {
    const creature = card({ elo: 1500, typeLine: "Creature — Elf Druid" });
    const sorcery = card({ elo: 1500, typeLine: "Sorcery" });
    const land = card({ elo: 1500, typeLine: "Land" });
    const head = [land, sorcery, creature];
    expectAlways({ head }, idxs(creature));
    expectAlways({ head, picksPerPass: 2 }, idxs(creature, sorcery));

    // Every kind of creature beats every other spell.
    const spells = [
      "Instant",
      "Sorcery",
      "Artifact",
      "Enchantment — Aura",
      "Legendary Planeswalker — Fixture",
      "Battle — Siege",
      "Kindred Instant — Elf",
    ];
    const creatures = [
      "Creature — Human",
      "Artifact Creature — Golem",
      "Legendary Creature — Elf",
      "Enchantment Creature — Spirit",
    ];
    for (const spellType of spells) {
      for (const creatureType of creatures) {
        const spell = card({ elo: 1500, typeLine: spellType });
        const beast = card({ elo: 1500, typeLine: creatureType });
        expectAlways({ head: [spell, beast] }, idxs(beast));
      }
      // Every other spell beats every land.
      for (const landType of [
        "Land",
        "Basic Land — Forest",
        "Legendary Land",
      ]) {
        const spell = card({ elo: 1500, typeLine: spellType });
        const ground = card({ elo: 1500, typeLine: landType });
        expectAlways({ head: [ground, spell] }, idxs(spell));
      }
    }
  });

  it("M10-T9-AC6: the type order applies to equal scores from the default elo and the colour bonus", () => {
    // 1200 (no elo) against 1200.
    const creatureNoElo = card({ elo: null, typeLine: "Creature — Bear" });
    const sorcery = card({ elo: DEFAULT_ELO, typeLine: "Sorcery" });
    expectAlways({ head: [sorcery, creatureNoElo] }, idxs(creatureNoElo));

    // In-colour 1500 + 100 against off-colour 1600.
    const pool = [poolCard("R")];
    const redSorcery = card({ elo: 1500, colors: ["R"], typeLine: "Sorcery" });
    const blueCreature = card({
      elo: 1600,
      colors: ["U"],
      typeLine: "Creature — Merfolk",
    });
    expectAlways(
      { head: [redSorcery, blueCreature], pool },
      idxs(blueCreature),
    );
    const redCreature = card({
      elo: 1500,
      colors: ["R"],
      typeLine: "Creature — Goblin",
    });
    const blueSorcery = card({ elo: 1600, colors: ["U"], typeLine: "Sorcery" });
    expectAlways({ head: [blueSorcery, redCreature], pool }, idxs(redCreature));
  });

  it("M10-T9-AC6: the type is the one of the front face", () => {
    // Front face not a creature, back face a creature: an other spell.
    const saga = card({
      elo: 1500,
      typeLine: "Enchantment — Saga // Enchantment Creature — Dragon",
    });
    const creature = card({ elo: 1500, typeLine: "Creature — Elf" });
    expectAlways({ head: [saga, creature] }, idxs(creature));

    // Front face a creature (adventure, transform): a creature.
    const adventure = card({
      elo: 1500,
      typeLine: "Creature — Giant // Sorcery — Adventure",
    });
    const instant = card({ elo: 1500, typeLine: "Instant" });
    expectAlways({ head: [instant, adventure] }, idxs(adventure));

    // Modal double-faced spell with a land back: an other spell, not a land.
    const mdfc = card({ elo: 1500, typeLine: "Sorcery // Land" });
    const land = card({ elo: 1500, typeLine: "Land" });
    expectAlways({ head: [land, mdfc] }, idxs(mdfc));
  });

  it("M10-T9-AC6: full ties follow a fixed order from the draft seed", () => {
    // Four cards with the same score and kind.
    const head = [
      card({ elo: 1500 }),
      card({ elo: 1500 }),
      card({ elo: 1500 }),
    ];
    head.push(card({ elo: 1500 }));
    const options: StateOptions = { head };

    // Fixed: the same input gives the same card.
    for (const seed of SEEDS) {
      expect(choose(options, seed), seed).toEqual(choose(options, seed));
    }
    // From the seed, not from card_idx or input order: over the seeds every
    // card is chosen at least once.
    const chosen = new Set(SEEDS.map((seed) => choose(options, seed)[0]));
    expect([...chosen].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      idxs(...head),
    );
    // With picks_per_pass 2, two different tied cards.
    for (const seed of SEEDS) {
      const two = choose({ head, picksPerPass: 2 }, seed);
      expect(two, seed).toHaveLength(2);
      expect(new Set(two).size, seed).toBe(2);
    }
  });

  it("M10-T9-AC6: the tie order depends on the seat and on seatPickNo (stream autopick:<seat>:<seatPickNo>)", () => {
    const head = Array.from({ length: 5 }, () => card({ elo: 1500 }));

    // Same seed and seat, different seatPickNo (decisions + 1): the order
    // changes for some decision.
    const byDecision = Array.from({ length: 30 }, (_, k) =>
      choose({ head, poolIdxs: [], decisions: k }, SEED),
    );
    expect(new Set(byDecision.map((c) => c[0])).size).toBeGreaterThan(1);

    // Same seed and seatPickNo, seat 0 against seat 1: the order changes for
    // some seed.
    const differs = SEEDS.some(
      (seed) =>
        choose({ head, seatNo: 0 }, seed)[0] !==
        choose({ head, seatNo: 1 }, seed)[0],
    );
    expect(differs).toBe(true);
  });

  it("M10-T9-AC6: the tie order depends only on seed, seat and seatPickNo, not on the rest of the state", () => {
    const head = Array.from({ length: 5 }, () => card({ elo: 1500 }));
    for (const seed of SEEDS) {
      const plain = choose({ head, poolIdxs: [], decisions: 3 }, seed);
      // Other colourless pool cards, the same number of decisions.
      const otherPool = [poolCard(), poolCard(), poolCard()];
      const withPool = choose({ head, pool: otherPool, decisions: 3 }, seed);
      // Another seat holds a pack, more packs wait behind the head.
      const busy = choose(
        {
          head,
          poolIdxs: [],
          decisions: 3,
          players: 4,
          otherQueue: [9001, 9002],
          behind: [[9003, 9004]],
        },
        seed,
      );
      expect(withPool, seed).toEqual(plain);
      expect(busy, seed).toEqual(plain);
    }
  });
});

describe("M10-T9 autopick errors", () => {
  const head = [card({ elo: 1500 }), card({ elo: 1400 })];
  const doneState: DraftState = {
    config: { players: 2, packsPerPlayer: 1, packSize: 2, picksPerPass: 1 },
    status: "done",
    round: 1,
    seats: [
      { queue: [], pool: [head[0]?.cardIdx ?? 0], decisions: 1 },
      { queue: [], pool: [head[1]?.cardIdx ?? 0], decisions: 1 },
    ],
  };

  /** Calls autopickChoice; a throw fails the test (errors are values). */
  function call(
    state: DraftState,
    seatNo: number,
    cards: readonly CardData[],
  ): EngineResult<readonly number[]> {
    try {
      return autopickChoice(state, seatNo, cards, SEED) as EngineResult<
        readonly number[]
      >;
    } catch (error) {
      throw new Error(`autopickChoice threw ${String(error)}`, {
        cause: error,
      });
    }
  }

  it("M10-T9-AC7: an invalid seat is INVALID_INPUT seatNo, also on a done draft", () => {
    const state = stateWith({ head });
    for (const seatNo of [
      -1,
      2,
      7,
      0.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(expectErr(call(state, seatNo, head)), String(seatNo)).toEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
      // Before DRAFT_DONE.
      expect(expectErr(call(doneState, seatNo, head)), String(seatNo)).toEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
    }
  });

  it("M10-T9-AC7: a done draft is DRAFT_DONE, before NO_PACK and the card data", () => {
    expect(expectErr(call(doneState, 0, head))).toEqual({ code: "DRAFT_DONE" });
    expect(expectErr(call(doneState, 1, []))).toEqual({ code: "DRAFT_DONE" });
  });

  it("M10-T9-AC7: a seat without a pack is NO_PACK, before the card data", () => {
    // Seat 1 has an empty queue in a running draft.
    const state = stateWith({ head });
    expect(expectErr(call(state, 1, head))).toEqual({ code: "NO_PACK" });
    expect(expectErr(call(state, 1, []))).toEqual({ code: "NO_PACK" });
  });

  it("M10-T9-AC7: a head-pack card without data is INVALID_INPUT cards", () => {
    const missing = card({ elo: 9000 });
    const options: StateOptions = { head: [...head, missing] };
    const state = stateWith(options);
    expect(expectErr(call(state, 0, head))).toEqual({
      code: "INVALID_INPUT",
      field: "cards",
    });
    expect(expectErr(call(state, 0, []))).toEqual({
      code: "INVALID_INPUT",
      field: "cards",
    });
    // Data of other cards does not replace the missing one.
    expect(expectErr(call(state, 0, [...head, card({ elo: 9000 })]))).toEqual({
      code: "INVALID_INPUT",
      field: "cards",
    });
  });

  it("M10-T9-AC7: an empty seed is INVALID_INPUT seed, never an exception (D-028)", () => {
    const state = stateWith({ head });
    let result: EngineResult<readonly number[]> | undefined;
    expect(() => {
      result = autopickChoice(state, 0, head, "") as EngineResult<
        readonly number[]
      >;
    }).not.toThrow();
    expect(result === undefined ? undefined : expectErr(result)).toEqual({
      code: "INVALID_INPUT",
      field: "seed",
    });
  });

  it("M10-T9-AC7: taken cards without data do not count for the colours", () => {
    // Pool: two cards without data and one red card. Main colours: R only.
    const red = poolCard("R");
    const options: StateOptions = {
      head: [
        card({ elo: 1401, colors: ["R"] }),
        card({ elo: 1500, colors: ["U"] }),
      ],
      pool: [red],
      poolIdxs: [7001, 7002],
    };
    const state = stateWith(options);
    const cards = allCards(options);
    const chosen = expectOk(call(state, 0, cards));
    expect(chosen).toEqual([options.head[0]?.cardIdx]);

    // A blue card is not main: 1500 against 1501.
    const options2: StateOptions = {
      head: [
        card({ elo: 1500, colors: ["U"] }),
        card({ elo: 1501, colors: ["W"] }),
      ],
      pool: [red],
      poolIdxs: [7003],
    };
    expect(expectOk(call(stateWith(options2), 0, allCards(options2)))).toEqual([
      options2.head[1]?.cardIdx,
    ]);
  });

  it("M10-T9-AC7: packs behind the head do not need data", () => {
    const options: StateOptions = { head, behind: [[8001, 8002]] };
    expect(expectOk(call(stateWith(options), 0, head))).toEqual([
      head[0]?.cardIdx,
    ]);
  });
});
