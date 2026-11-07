import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assignSeats, buildPacks, packFor, validateConfig } from "../src/index";
import type {
  DraftConfig,
  EngineResult,
  Packs,
  SeatAssignment,
} from "../src/index";

// Acceptance tests for M1-T2 (packs and seats). Design: "Motore del draft >
// Avvio", D-023, D-027, D-028, D-029.
// - buildPacks sorts the card indices, shuffles them with the "packs" stream
//   of the seed and cuts pieces of packSize: piece i goes to round
//   floor(i / players) + 1 and seat i % players. Extra cards are ignored.
// - assignSeats sorts the user ids by code unit and shuffles them with the
//   "seats" stream: seatNo is the position.
// - Seats from 0, rounds from 1. Packs are read only through packFor.
// The golden values lock the algorithm, like D-027: changing it would change
// the packs and seats of saved drafts.

type EngineErrorOf<T> = Extract<EngineResult<T>, { ok: false }>["error"];

function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected ok, got error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function expectErr<T>(result: EngineResult<T>): EngineErrorOf<T> {
  if (result.ok) {
    throw new Error(`expected error, got ok ${JSON.stringify(result.value)}`);
  }
  return result.error;
}

function indices(length: number): number[] {
  return Array.from({ length }, (_, i) => i);
}

function sortedNumbers(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** Every pack of a draft, read through packFor, round by round. */
function allPacks(
  packs: Packs,
  config: DraftConfig,
): { round: number; seat: number; cards: readonly number[] }[] {
  const result: { round: number; seat: number; cards: readonly number[] }[] =
    [];
  for (let round = 1; round <= config.packsPerPlayer; round += 1) {
    for (let seat = 0; seat < config.players; seat += 1) {
      const cards = packFor(packs, round, seat);
      if (cards === undefined) {
        throw new Error(
          `missing pack for round ${String(round)}, seat ${String(seat)}`,
        );
      }
      result.push({ round, seat, cards });
    }
  }
  return result;
}

function expectNoPackOutside(packs: Packs, config: DraftConfig): void {
  expect(packFor(packs, 0, 0)).toBeUndefined();
  expect(packFor(packs, config.packsPerPlayer + 1, 0)).toBeUndefined();
  expect(packFor(packs, 1, config.players)).toBeUndefined();
  expect(packFor(packs, 1, -1)).toBeUndefined();
}

const STANDARD: DraftConfig = {
  players: 8,
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
};
const STANDARD_REQUIRED = 8 * 3 * 15;
const CUBE_SIZE = 540;

const SMALL: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

const GOLDEN_SEED = "m1-t2-golden";

describe("M1-T2 packs and seats", () => {
  it("M1-T2-AC1: builds players × packsPerPlayer packs of packSize distinct cards", () => {
    const cube = indices(CUBE_SIZE);
    const packs = expectOk(buildPacks(STANDARD, cube, "draft-seed-1"));

    const all = allPacks(packs, STANDARD);
    expect(all).toHaveLength(3 * 8);
    for (const { cards } of all) {
      expect(cards).toHaveLength(15);
    }
    const used = all.flatMap(({ cards }) => cards);
    expect(used).toHaveLength(STANDARD_REQUIRED);
    expect(new Set(used).size).toBe(STANDARD_REQUIRED);
    const inCube = new Set(cube);
    expect(used.every((card) => inCube.has(card))).toBe(true);

    expectNoPackOutside(packs, STANDARD);
  });

  it("M1-T2-AC1: works with non-contiguous card indices", () => {
    // Cards that the catalog did not find leave holes in card_idx (D-024).
    const evens = indices(CUBE_SIZE).map((i) => i * 2);
    const packs = expectOk(buildPacks(STANDARD, evens, "draft-seed-1"));

    const used = allPacks(packs, STANDARD).flatMap(({ cards }) => cards);
    expect(used).toHaveLength(STANDARD_REQUIRED);
    expect(new Set(used).size).toBe(STANDARD_REQUIRED);
    expect(used.every((card) => card % 2 === 0 && card <= 1078)).toBe(true);
    expectNoPackOutside(packs, STANDARD);
  });

  it("M1-T2-AC1: packs are complete, distinct and from the cube (property)", () => {
    const configArb = fc
      .record({
        players: fc.integer({ min: 2, max: 8 }),
        packsPerPlayer: fc.integer({ min: 1, max: 5 }),
        picksPerPass: fc.integer({ min: 1, max: 3 }),
      })
      .chain(({ players, packsPerPlayer, picksPerPass }) =>
        fc
          .integer({
            min: Math.ceil(5 / picksPerPass),
            max: Math.floor(20 / picksPerPass),
          })
          .map((groups): DraftConfig => ({
            players,
            packsPerPlayer,
            packSize: groups * picksPerPass,
            picksPerPass,
          })),
      );

    const caseArb = configArb.chain((config) => {
      const required = config.players * config.packsPerPlayer * config.packSize;
      return fc.record({
        config: fc.constant(config),
        cube: fc.integer({ min: 0, max: 50 }).chain((extra) =>
          fc.uniqueArray(fc.nat({ max: 100_000 }), {
            minLength: required + extra,
            maxLength: required + extra,
          }),
        ),
        seed: fc.string({ minLength: 1 }),
      });
    });

    fc.assert(
      fc.property(caseArb, ({ config, cube, seed }) => {
        const required =
          config.players * config.packsPerPlayer * config.packSize;
        const snapshot = [...cube];
        const packs = expectOk(buildPacks(config, cube, seed));
        expect(cube).toEqual(snapshot);

        const all = allPacks(packs, config);
        expect(all).toHaveLength(config.players * config.packsPerPlayer);
        for (const { cards } of all) {
          expect(cards).toHaveLength(config.packSize);
        }
        const used = all.flatMap(({ cards }) => cards);
        expect(new Set(used).size).toBe(required);
        const inCube = new Set(cube);
        expect(used.every((card) => inCube.has(card))).toBe(true);
        expectNoPackOutside(packs, config);
      }),
      { numRuns: 50 },
    );
  });

  it("M1-T2-AC1: validateConfig accepts a valid configuration", () => {
    expect(expectOk(validateConfig(STANDARD))).toEqual(STANDARD);
    expect(expectOk(validateConfig(SMALL))).toEqual(SMALL);
    const pickTwo: DraftConfig = { ...STANDARD, packSize: 14, picksPerPass: 2 };
    expect(expectOk(validateConfig(pickTwo))).toEqual(pickTwo);
    // The A-009 limits stay in zod (D-028): the engine only rejects nonsense.
    const onePlayer: DraftConfig = { ...STANDARD, players: 1 };
    expect(expectOk(validateConfig(onePlayer))).toEqual(onePlayer);
  });

  const invalidConfigs: ReadonlyArray<{
    name: string;
    config: DraftConfig;
    error: EngineErrorOf<DraftConfig>;
  }> = [
    {
      name: "players 0",
      config: { ...STANDARD, players: 0 },
      error: { code: "INVALID_CONFIG", field: "players", value: 0 },
    },
    {
      name: "players NaN",
      config: { ...STANDARD, players: Number.NaN },
      error: { code: "INVALID_CONFIG", field: "players", value: Number.NaN },
    },
    {
      name: "packsPerPlayer 1.5",
      config: { ...STANDARD, packsPerPlayer: 1.5 },
      error: { code: "INVALID_CONFIG", field: "packsPerPlayer", value: 1.5 },
    },
    {
      name: "packsPerPlayer -1",
      config: { ...STANDARD, packsPerPlayer: -1 },
      error: { code: "INVALID_CONFIG", field: "packsPerPlayer", value: -1 },
    },
    {
      name: "packSize 0",
      config: { ...STANDARD, packSize: 0 },
      error: { code: "INVALID_CONFIG", field: "packSize", value: 0 },
    },
    {
      name: "picksPerPass 0",
      config: { ...STANDARD, picksPerPass: 0 },
      error: { code: "INVALID_CONFIG", field: "picksPerPass", value: 0 },
    },
    {
      name: "15 cards with pick 2",
      config: { ...STANDARD, packSize: 15, picksPerPass: 2 },
      error: { code: "PACK_SIZE_NOT_MULTIPLE", packSize: 15, picksPerPass: 2 },
    },
    {
      // players is checked before packsPerPlayer and the pack rules.
      name: "players 0 and packsPerPlayer 0",
      config: { ...STANDARD, players: 0, packsPerPlayer: 0, picksPerPass: 2 },
      error: { code: "INVALID_CONFIG", field: "players", value: 0 },
    },
    {
      // packsPerPlayer is checked before the pack rules.
      name: "packsPerPlayer 0 and 15 cards with pick 2",
      config: { ...STANDARD, packsPerPlayer: 0, picksPerPass: 2 },
      error: { code: "INVALID_CONFIG", field: "packsPerPlayer", value: 0 },
    },
  ];

  it.each(invalidConfigs)(
    "M1-T2-AC1: invalid config ($name) is rejected by validateConfig and buildPacks",
    ({ config, error }) => {
      expect(expectErr(validateConfig(config))).toEqual(error);
      expect(expectErr(buildPacks(config, indices(CUBE_SIZE), "s"))).toEqual(
        error,
      );
    },
  );

  const invalidCards: ReadonlyArray<{ name: string; cards: number[] }> = [
    { name: "duplicate index", cards: [...indices(CUBE_SIZE), 7] },
    { name: "negative index", cards: [-1, ...indices(CUBE_SIZE)] },
    { name: "fractional index", cards: [...indices(CUBE_SIZE), 600.5] },
    { name: "NaN index", cards: [...indices(CUBE_SIZE), Number.NaN] },
    { name: "unsafe index", cards: [...indices(CUBE_SIZE), 2 ** 53] },
  ];

  it.each(invalidCards)(
    "M1-T2-AC1: card indices with a $name give INVALID_INPUT",
    ({ cards }) => {
      expect(expectErr(buildPacks(STANDARD, cards, "s"))).toEqual({
        code: "INVALID_INPUT",
        field: "cardIdxs",
      });
    },
  );

  it("M1-T2-AC1: an empty seed gives INVALID_INPUT", () => {
    expect(expectErr(buildPacks(STANDARD, indices(CUBE_SIZE), ""))).toEqual({
      code: "INVALID_INPUT",
      field: "seed",
    });
  });

  it("M1-T2-AC1: config is checked before seed and cards, which are checked before cube size", () => {
    // Bad config wins over a bad seed and bad cards.
    expect(
      expectErr(buildPacks({ ...STANDARD, players: 0 }, [1, 1], "")),
    ).toEqual({ code: "INVALID_CONFIG", field: "players", value: 0 });
    // A bad seed or bad cards win over a cube that is too small.
    expect(expectErr(buildPacks(STANDARD, indices(10), ""))).toEqual({
      code: "INVALID_INPUT",
      field: "seed",
    });
    expect(expectErr(buildPacks(STANDARD, [1, 2, 2], "s"))).toEqual({
      code: "INVALID_INPUT",
      field: "cardIdxs",
    });
  });

  it("M1-T2-AC2: a cube that is too small gives CUBE_TOO_SMALL with the missing cards", () => {
    expect(
      expectErr(buildPacks(STANDARD, indices(STANDARD_REQUIRED - 1), "s")),
    ).toEqual({
      code: "CUBE_TOO_SMALL",
      required: 360,
      available: 359,
      missing: 1,
    });
    expect(expectErr(buildPacks(STANDARD, indices(300), "s"))).toEqual({
      code: "CUBE_TOO_SMALL",
      required: 360,
      available: 300,
      missing: 60,
    });
    expect(expectErr(buildPacks(STANDARD, [], "s"))).toEqual({
      code: "CUBE_TOO_SMALL",
      required: 360,
      available: 0,
      missing: 360,
    });
  });

  it("M1-T2-AC2: a cube with exactly enough cards uses every card", () => {
    const cube = indices(STANDARD_REQUIRED);
    const packs = expectOk(buildPacks(STANDARD, cube, "s"));
    const used = allPacks(packs, STANDARD).flatMap(({ cards }) => cards);
    expect(sortedNumbers(used)).toEqual(cube);
  });

  it("M1-T2-AC3: seats are a permutation of 0..n-1, ordered by seatNo", () => {
    const users = ["u-1", "u-2", "u-3", "u-4", "u-5", "u-6", "u-7", "u-8"];
    const seats = expectOk(assignSeats(users, "draft-seed-1"));

    expect(seats).toHaveLength(8);
    expect(seats.map(({ seatNo }) => seatNo)).toEqual(indices(8));
    expect([...seats.map(({ userId }) => userId)].sort()).toEqual(users);
  });

  it("M1-T2-AC3: seats are a permutation of 0..n-1 (property)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string(), { minLength: 1, maxLength: 16 }),
        fc.string({ minLength: 1 }),
        (users, seed) => {
          const snapshot = [...users];
          const seats = expectOk(assignSeats(users, seed));
          expect(users).toEqual(snapshot);
          expect(seats.map(({ seatNo }) => seatNo)).toEqual(
            indices(users.length),
          );
          expect(new Set(seats.map(({ userId }) => userId))).toEqual(
            new Set(users),
          );
        },
      ),
    );
  });

  it("M1-T2-AC3: the same seed gives the same seats", () => {
    const users = ["u-1", "u-2", "u-3", "u-4", "u-5", "u-6"];
    const first = expectOk(assignSeats(users, "draft-seed-1"));
    const second = expectOk(assignSeats(users, "draft-seed-1"));
    expect(second).toEqual(first);
  });

  it("M1-T2-AC3: the order of the user ids does not change the seats", () => {
    const users = ["u-alice", "u-bob", "u-carol", "u-dave"];
    const expected = expectOk(assignSeats(users, GOLDEN_SEED));
    expect(
      expectOk(
        assignSeats(["u-dave", "u-bob", "u-alice", "u-carol"], GOLDEN_SEED),
      ),
    ).toEqual(expected);
    expect(expectOk(assignSeats([...users].reverse(), GOLDEN_SEED))).toEqual(
      expected,
    );

    fc.assert(
      fc.property(
        fc
          .uniqueArray(fc.string(), { minLength: 1, maxLength: 12 })
          .chain((ids) =>
            fc.tuple(
              fc.constant(ids),
              fc.shuffledSubarray(ids, {
                minLength: ids.length,
                maxLength: ids.length,
              }),
            ),
          ),
        fc.string({ minLength: 1 }),
        ([ids, permuted], seed) => {
          expect(expectOk(assignSeats(permuted, seed))).toEqual(
            expectOk(assignSeats(ids, seed)),
          );
        },
      ),
    );
  });

  it("M1-T2-AC3: golden seats for a fixed seed", () => {
    const expected: SeatAssignment[] = [
      { userId: "u-alice", seatNo: 0 },
      { userId: "u-dave", seatNo: 1 },
      { userId: "u-carol", seatNo: 2 },
      { userId: "u-bob", seatNo: 3 },
    ];
    expect(
      expectOk(
        assignSeats(["u-alice", "u-bob", "u-carol", "u-dave"], GOLDEN_SEED),
      ),
    ).toEqual(expected);
  });

  it("M1-T2-AC3: user ids are sorted by code unit, not localeCompare", () => {
    // Code-unit order is A, B, Z, _z, a, b. localeCompare would give
    // _z, a, A, b, B, Z and so other seats ("_z" at seat 0).
    const seats = expectOk(
      assignSeats(["b", "B", "a", "A", "_z", "Z"], GOLDEN_SEED),
    );
    expect(seats.map(({ userId }) => userId)).toEqual([
      "A",
      "Z",
      "a",
      "b",
      "_z",
      "B",
    ]);
  });

  it("M1-T2-AC3: duplicate user ids give INVALID_INPUT", () => {
    expect(
      expectErr(assignSeats(["u-alice", "u-bob", "u-alice"], GOLDEN_SEED)),
    ).toEqual({ code: "INVALID_INPUT", field: "userIds" });
  });

  it("M1-T2-AC3: an empty seed gives INVALID_INPUT", () => {
    expect(expectErr(assignSeats(["u-alice", "u-bob"], ""))).toEqual({
      code: "INVALID_INPUT",
      field: "seed",
    });
  });

  it("M1-T2-AC3: no users give no seats", () => {
    expect(expectOk(assignSeats([], GOLDEN_SEED))).toEqual([]);
  });

  it("M1-T2-AC4: the same seed gives the same pack for every round and seat", () => {
    const cube = indices(CUBE_SIZE);
    const first = expectOk(buildPacks(STANDARD, cube, "draft-seed-1"));
    const second = expectOk(buildPacks(STANDARD, cube, "draft-seed-1"));

    for (let round = 1; round <= STANDARD.packsPerPlayer; round += 1) {
      for (let seat = 0; seat < STANDARD.players; seat += 1) {
        const pack = packFor(first, round, seat);
        expect(pack).toBeDefined();
        expect(packFor(second, round, seat)).toEqual(pack);
      }
    }
  });

  it("M1-T2-AC4: the order of the card indices does not change the packs", () => {
    const cube = indices(CUBE_SIZE).map((i) => i * 3 + 1);
    const reversed = [...cube].reverse();
    // A fixed interleaving: odd positions first, then even positions.
    const interleaved = [
      ...cube.filter((_, i) => i % 2 === 1),
      ...cube.filter((_, i) => i % 2 === 0),
    ];

    const expected = allPacks(
      expectOk(buildPacks(STANDARD, cube, "draft-seed-1")),
      STANDARD,
    );
    expect(
      allPacks(
        expectOk(buildPacks(STANDARD, reversed, "draft-seed-1")),
        STANDARD,
      ),
    ).toEqual(expected);
    expect(
      allPacks(
        expectOk(buildPacks(STANDARD, interleaved, "draft-seed-1")),
        STANDARD,
      ),
    ).toEqual(expected);
  });

  it("M1-T2-AC4: different seeds give different packs", () => {
    const cube = indices(CUBE_SIZE);
    const a = allPacks(
      expectOk(buildPacks(STANDARD, cube, GOLDEN_SEED)),
      STANDARD,
    );
    const b = allPacks(
      expectOk(buildPacks(STANDARD, cube, "m1-t2-other")),
      STANDARD,
    );
    expect(b).not.toEqual(a);
    expect(b[0]?.cards).not.toEqual(a[0]?.cards);
  });

  it("M1-T2-AC4: golden packs for a fixed seed", () => {
    const packs = expectOk(buildPacks(SMALL, indices(25), GOLDEN_SEED));
    expect(packFor(packs, 1, 0)).toEqual([15, 0, 16, 12, 7]);
    expect(packFor(packs, 1, 1)).toEqual([9, 24, 2, 11, 22]);
    expect(packFor(packs, 2, 0)).toEqual([17, 19, 6, 14, 10]);
    expect(packFor(packs, 2, 1)).toEqual([8, 18, 21, 5, 1]);
    expectNoPackOutside(packs, SMALL);
  });

  it("M1-T2-AC4: golden packs shuffle the whole cube and ignore the extra cards", () => {
    // 27 cards for 20 places: the shuffle covers all 27, the last 7 are left.
    const packs = expectOk(buildPacks(SMALL, indices(27), GOLDEN_SEED));
    expect(packFor(packs, 1, 0)).toEqual([3, 2, 10, 6, 21]);
    expect(packFor(packs, 1, 1)).toEqual([17, 23, 1, 16, 0]);
    expect(packFor(packs, 2, 0)).toEqual([20, 26, 15, 9, 24]);
    expect(packFor(packs, 2, 1)).toEqual([12, 11, 22, 7, 19]);
  });

  it("M1-T2-AC4: golden packs work on positions of the sorted indices", () => {
    // Indices 0, 2, ..., 48 in a scrambled order: after sorting, position p
    // holds 2p, so each pack is the golden pack with every value doubled.
    const cube = indices(25)
      .map((i) => i * 2)
      .reverse();
    const packs = expectOk(buildPacks(SMALL, cube, GOLDEN_SEED));
    expect(packFor(packs, 1, 0)).toEqual([30, 0, 32, 24, 14]);
    expect(packFor(packs, 1, 1)).toEqual([18, 48, 4, 22, 44]);
    expect(packFor(packs, 2, 0)).toEqual([34, 38, 12, 28, 20]);
    expect(packFor(packs, 2, 1)).toEqual([16, 36, 42, 10, 2]);
  });

  it("M1-T2-AC4: packFor outside the draft gives undefined", () => {
    const packs = expectOk(buildPacks(SMALL, indices(25), GOLDEN_SEED));
    expect(packFor(packs, 0, 0)).toBeUndefined();
    expect(packFor(packs, 1, SMALL.players)).toBeUndefined();
    expect(packFor(packs, SMALL.packsPerPlayer + 1, 0)).toBeUndefined();
    expect(packFor(packs, 1, -1)).toBeUndefined();
    expect(packFor(packs, -1, 0)).toBeUndefined();
  });

  it("M1-T2-AC4: packs and seats use independent streams", () => {
    const cube = indices(CUBE_SIZE);
    const before = allPacks(
      expectOk(buildPacks(STANDARD, cube, GOLDEN_SEED)),
      STANDARD,
    );
    expectOk(
      assignSeats(["u-alice", "u-bob", "u-carol", "u-dave"], GOLDEN_SEED),
    );
    const after = allPacks(
      expectOk(buildPacks(STANDARD, cube, GOLDEN_SEED)),
      STANDARD,
    );
    expect(after).toEqual(before);
    // The golden values lock each stream: packs use "packs", seats "seats".
  });
});
