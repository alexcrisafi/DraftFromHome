import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyPick,
  buildPacks,
  createRng,
  packFor,
  replay,
  tableView,
} from "../src/index";
import type {
  DraftConfig,
  DraftState,
  PickRecord,
  ReplayInput,
  Rng,
} from "../src/index";
import { at, expectOk } from "./helpers/pick-log";

// M1-T8: property tests of the whole engine (design "Motore del draft > Test
// del motore"). Each run builds a random draft and plays it to the end only
// through the public API (`buildPacks`, `replay`, `applyPick`, `tableView`),
// with random valid picks from random ready seats.

const RUNS = 500;

/** A random draft: config within the AC1 ranges (D-023), cube and seeds. */
interface DraftCase {
  readonly config: DraftConfig;
  readonly cardIdxs: readonly number[];
  readonly seed: string;
  readonly choiceSeed: string;
  readonly startedAt: number;
}

/**
 * AC1 ranges: 2–8 players, 1–4 packs, picks 1–3, pack size 5–15 and an exact
 * multiple of the pick (D-023).
 */
const configArb: fc.Arbitrary<DraftConfig> = fc
  .record({
    players: fc.integer({ min: 2, max: 8 }),
    packsPerPlayer: fc.integer({ min: 1, max: 4 }),
    picksPerPass: fc.integer({ min: 1, max: 3 }),
  })
  .chain(({ players, packsPerPlayer, picksPerPass }) =>
    fc
      .integer({
        min: Math.ceil(5 / picksPerPass),
        max: Math.floor(15 / picksPerPass),
      })
      .map((groups): DraftConfig => ({
        players,
        packsPerPlayer,
        packSize: groups * picksPerPass,
        picksPerPass,
      })),
  );

/** Cube: the required cards plus 0–30 extra, distinct indices with holes. */
const caseArb: fc.Arbitrary<DraftCase> = configArb.chain((config) => {
  const required = config.players * config.packsPerPlayer * config.packSize;
  return fc.record({
    config: fc.constant(config),
    cardIdxs: fc.integer({ min: 0, max: 30 }).chain((extra) =>
      fc.uniqueArray(fc.nat({ max: 100_000 }), {
        minLength: required + extra,
        maxLength: required + extra,
      }),
    ),
    seed: fc.string({ minLength: 1 }),
    choiceSeed: fc.string({ minLength: 1 }),
    startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
  });
});

/** `count` distinct random items of `items`, in random order. */
function sample(
  items: readonly number[],
  count: number,
  rng: Rng,
): readonly number[] {
  const pool = [...items];
  const chosen: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const [card] = pool.splice(rng.nextInt(pool.length), 1);
    if (card === undefined) {
      throw new Error("not enough cards in the head pack");
    }
    chosen.push(card);
  }
  return chosen;
}

/** Every card of every pack of the draft, as dealt by `buildPacks`. */
function allPackCards(
  config: DraftConfig,
  cardIdxs: readonly number[],
  seed: string,
): number[] {
  const packs = expectOk(buildPacks(config, cardIdxs, seed));
  const cards: number[] = [];
  for (let round = 1; round <= config.packsPerPlayer; round += 1) {
    for (let seat = 0; seat < config.players; seat += 1) {
      const pack = packFor(packs, round, seat);
      if (pack === undefined) {
        throw new Error(
          `no pack for round ${String(round)}, seat ${String(seat)}`,
        );
      }
      cards.push(...pack);
    }
  }
  return cards;
}

interface PlayedDraft {
  readonly input: ReplayInput;
  readonly log: readonly PickRecord[];
  readonly final: DraftState;
}

/**
 * Plays a whole draft with `applyPick`: at each step a random lit seat of
 * `tableView` takes `picksPerPass` random distinct cards of its head pack,
 * with a clock that always moves forward. Every pick must be accepted.
 */
function playToEnd(draft: DraftCase): PlayedDraft {
  const { config, cardIdxs, seed, startedAt } = draft;
  const rng = createRng(draft.choiceSeed, "test-choices");
  const base = { config, cardIdxs, seed, startedAt };
  const totalDecisions =
    (config.players * config.packsPerPlayer * config.packSize) /
    config.picksPerPass;

  let log: PickRecord[] = [];
  let state = expectOk(replay({ ...base, picks: [] }));
  let now = startedAt;
  let decisions = 0;

  while (state.status === "running") {
    if (decisions >= totalDecisions) {
      throw new Error("draft still running after every decision");
    }
    const lit = tableView(state)
      .seats.filter((seat) => seat.lit)
      .map((seat) => seat.seatNo);
    if (lit.length === 0) {
      throw new Error("running draft with no lit seat");
    }
    const seatNo = at(lit, rng.nextInt(lit.length));
    const seat = at(state.seats, seatNo);
    const head = at(seat.queue, 0);
    const cards = sample(head.cards, config.picksPerPass, rng);

    now += 1 + rng.nextInt(3_600_000);
    const outcome = expectOk(
      applyPick(
        { ...base, picks: log },
        { seatNo, seatPickNo: seat.decisions + 1, cardIdxs: cards },
        now,
      ),
    );
    log = [...log, ...outcome.rows];
    state = outcome.state;
    decisions += 1;
  }

  return { input: { ...base, picks: log }, log, final: state };
}

const ascending = (a: number, b: number) => a - b;

describe("M1-T8 engine properties", () => {
  it("M1-T8-AC1, M1-T8-AC2, M1-T8-AC3: 500 random drafts played to the end: every pack card taken exactly once, each pool has packsPerPlayer × packSize cards, the replay of the saved picks gives the same final state", () => {
    fc.assert(
      fc.property(caseArb, (draft) => {
        const { config, cardIdxs, seed } = draft;
        const { input, log, final } = playToEnd(draft);
        const packCards = allPackCards(config, cardIdxs, seed);

        // AC1: the pools hold every card of the packs, each exactly once,
        // and nothing else (no extra cube card is ever taken).
        expect(final.status).toBe("done");
        const pooled = final.seats.flatMap((seat) => seat.pool);
        expect(new Set(pooled).size).toBe(pooled.length);
        expect([...pooled].sort(ascending)).toEqual(
          [...packCards].sort(ascending),
        );
        const logged = log.map((row) => row.cardIdx);
        expect(new Set(logged).size).toBe(logged.length);
        expect([...logged].sort(ascending)).toEqual(
          [...packCards].sort(ascending),
        );
        for (const seat of final.seats) {
          expect(seat.queue).toEqual([]);
        }

        // AC2: each player ends with packsPerPlayer × packSize cards.
        expect(final.seats).toHaveLength(config.players);
        for (const seat of final.seats) {
          expect(seat.pool).toHaveLength(
            config.packsPerPlayer * config.packSize,
          );
          expect(seat.decisions).toBe(
            (config.packsPerPlayer * config.packSize) / config.picksPerPass,
          );
        }

        // AC3: replaying the saved picks gives an identical final state,
        // also after a JSON round trip of the log (as read back from D1).
        const replayed = expectOk(replay(input));
        expect(replayed).toEqual(final);
        const stored = JSON.parse(JSON.stringify(log)) as PickRecord[];
        const reread = expectOk(replay({ ...input, picks: stored }));
        expect(reread).toEqual(final);
        expect(JSON.stringify(reread)).toBe(JSON.stringify(final));
      }),
      { numRuns: RUNS },
    );
  }, 120_000);
});
