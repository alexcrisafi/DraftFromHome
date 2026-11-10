import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPick, autopickChoice, createRng, replay } from "../src/index";
import type {
  DraftConfig,
  DraftState,
  EngineResult,
  PickRecord,
  ReplayInput,
  Rng,
} from "../src/index";
import { at, expectOk, playDraft } from "./helpers/pick-log";

// Property tests for M10-T9-AC3 and AC8 (part a; D-059, A-057, DEV-015).
//
// AC3: `autopickChoice(state, seatNo, cards, seed)` is pure. It always gives
// exactly `picksPerPass` different cards, all from the head pack of the seat.
// The same input gives the same choice, also with `cards` in another order.
// With that choice `applyPick` always succeeds. On random drafts.
//
// AC8: a random draft played only with `autopickChoice` ends `done`, and
// every seat has packsPerPlayer × packSize cards.
//
// `cards` is one entry per card_idx with the cube_cards data
// `{cardIdx, elo: number | null, colors, typeLine}` (see
// m10-t9-autopick.test.ts). The result value is the list of the chosen
// card_idx.

const AC3_RUNS = 200;
const AC8_RUNS = 100;

type Color = "W" | "U" | "B" | "R" | "G";

interface CardData {
  readonly cardIdx: number;
  readonly elo: number | null;
  readonly colors: readonly Color[];
  readonly typeLine: string | null;
}

interface DraftCase {
  readonly config: DraftConfig;
  readonly cardIdxs: readonly number[];
  readonly seed: string;
  readonly choiceSeed: string;
  readonly startedAt: number;
  readonly cards: readonly CardData[];
}

/** D-023 ranges: 2–8 players, 1–4 packs, picks 1–3, pack size 5–15. */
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

const TYPE_LINES = [
  "Creature — Elf",
  "Artifact Creature — Golem",
  "Instant",
  "Sorcery",
  "Enchantment",
  "Land",
  "Basic Land — Forest",
  "Sorcery // Land",
  "Creature — Giant // Sorcery — Adventure",
  null,
] as const;

/**
 * Card data with many ties on purpose: few distinct elo values, null elo
 * (default 1200, tied with 1200), random colours and types.
 */
const cardDataArb = (cardIdx: number): fc.Arbitrary<CardData> =>
  fc.record({
    cardIdx: fc.constant(cardIdx),
    elo: fc.oneof(
      fc.constant(null),
      fc.constantFrom(1100, 1200, 1300),
      fc.double({ min: 0, max: 10000, noNaN: true }),
    ),
    colors: fc.subarray<Color>(["W", "U", "B", "R", "G"]),
    typeLine: fc.constantFrom(...TYPE_LINES),
  });

/** Cube: required cards plus 0–20 extra, distinct indices with holes. */
const caseArb: fc.Arbitrary<DraftCase> = configArb.chain((config) => {
  const required = config.players * config.packsPerPlayer * config.packSize;
  return fc
    .integer({ min: 0, max: 20 })
    .chain((extra) =>
      fc.uniqueArray(fc.nat({ max: 100_000 }), {
        minLength: required + extra,
        maxLength: required + extra,
      }),
    )
    .chain((cardIdxs) =>
      fc.record({
        config: fc.constant(config),
        cardIdxs: fc.constant(cardIdxs),
        seed: fc.string({ minLength: 1 }),
        choiceSeed: fc.string({ minLength: 1 }),
        startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
        cards: fc.tuple(...cardIdxs.map(cardDataArb)),
      }),
    );
});

function choose(
  state: DraftState,
  seatNo: number,
  cards: readonly CardData[],
  seed: string,
): EngineResult<readonly number[]> {
  return autopickChoice(state, seatNo, cards, seed) as EngineResult<
    readonly number[]
  >;
}

function readySeats(state: DraftState): number[] {
  return state.seats.flatMap((seat, s) => (seat.queue.length > 0 ? [s] : []));
}

/** Deterministic permutation of `items` from `rng`. */
function permute<T>(items: readonly T[], rng: Rng): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i >= 1; i -= 1) {
    const j = rng.nextInt(i + 1);
    const tmp = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = tmp;
  }
  return copy;
}

/** Deep copy and deep freeze: a mutation throws in strict mode. */
function frozen<T>(value: T): T {
  const copy = JSON.parse(JSON.stringify(value)) as T;
  const freeze = (v: unknown): void => {
    if (typeof v === "object" && v !== null) {
      Object.values(v).forEach(freeze);
      Object.freeze(v);
    }
  };
  freeze(copy);
  return copy;
}

/**
 * Invariant of every state: each pack (round, originSeat) is in exactly one
 * queue, only packs of the current round are in play, and no card is lost
 * or doubled.
 */
function checkQueues(state: DraftState, config: DraftConfig): void {
  const keys = state.seats.flatMap((seat) =>
    seat.queue.map(
      (pack) => `${String(pack.round)}:${String(pack.originSeat)}`,
    ),
  );
  expect(new Set(keys).size, `packs ${keys.join(",")}`).toBe(keys.length);
  for (const seat of state.seats) {
    for (const pack of seat.queue) {
      expect(pack.round).toBe(state.round);
      expect(pack.cards.length).toBeGreaterThan(0);
    }
  }
  const inPools = state.seats.flatMap((seat) => [...seat.pool]);
  const inQueues = state.seats.flatMap((seat) =>
    seat.queue.flatMap((pack) => [...pack.cards]),
  );
  const all = [...inPools, ...inQueues];
  expect(new Set(all).size).toBe(all.length);
  expect(all.length).toBe(state.round * config.players * config.packSize);
  if (state.status === "running") {
    expect(readySeats(state).length).toBeGreaterThan(0);
  }
}

describe("M10-T9 autopickChoice properties", () => {
  it("M10-T9-AC3: on random drafts the choice is picks_per_pass different cards of the head pack, stable under input order, and applyPick accepts it", () => {
    fc.assert(
      fc.property(
        caseArb,
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (draft, progress) => {
          const { config, cardIdxs, seed, startedAt } = draft;
          const rng = createRng(draft.choiceSeed, "m10-t9-ac3");
          const total =
            (config.players * config.packsPerPlayer * config.packSize) /
            config.picksPerPass;
          // Play a random prefix of the draft with random seats and cards.
          const played = playDraft({
            config,
            cardIdxs,
            seed,
            startedAt,
            chooseSeat: (ready) => at(ready, rng.nextInt(ready.length)),
            chooseCards: (cards, n) =>
              permute(
                Array.from({ length: cards.length }, (_, i) => i),
                rng,
              ).slice(0, n),
            maxDecisions: Math.floor(progress * total),
          });
          const input: ReplayInput = {
            config,
            cardIdxs,
            seed,
            startedAt,
            picks: played.rows,
          };
          const state = expectOk(replay(input));
          expect(state.status).toBe("running");

          for (const seatNo of readySeats(state)) {
            const seat = at(state.seats, seatNo);
            const head = at(seat.queue, 0);
            const stateCopy = frozen(state);
            const cardsCopy = frozen(draft.cards);
            const choice = [
              ...expectOk(choose(stateCopy, seatNo, cardsCopy, seed)),
            ];

            // Exactly n different cards, all in the head pack.
            expect(choice).toHaveLength(config.picksPerPass);
            expect(new Set(choice).size).toBe(config.picksPerPass);
            for (const cardIdx of choice) {
              expect(head.cards).toContain(cardIdx);
            }

            // Pure: the inputs are unchanged, the same input gives the same
            // choice, and the order of `cards` does not matter.
            expect(stateCopy).toEqual(state);
            expect(cardsCopy).toEqual(draft.cards);
            expect([
              ...expectOk(choose(state, seatNo, draft.cards, seed)),
            ]).toEqual(choice);
            const shuffled = permute(draft.cards, rng);
            expect([
              ...expectOk(choose(state, seatNo, shuffled, seed)),
            ]).toEqual(choice);
            // Only the cards of the head pack and of the pool are needed.
            const needed = new Set([...head.cards, ...seat.pool]);
            const subset = shuffled.filter((c) => needed.has(c.cardIdx));
            expect([...expectOk(choose(state, seatNo, subset, seed))]).toEqual(
              choice,
            );

            // applyPick accepts it.
            const picked = applyPick(
              input,
              {
                seatNo,
                seatPickNo: seat.decisions + 1,
                cardIdxs: choice,
              },
              startedAt + 1,
            );
            expect(picked.ok, JSON.stringify(picked)).toBe(true);
          }
        },
      ),
      { numRuns: AC3_RUNS },
    );
  });

  it("M10-T9-AC8: a random draft played only with autopickChoice ends done with packs_per_player × pack_size cards per seat", () => {
    fc.assert(
      fc.property(caseArb, (draft) => {
        const { config, cardIdxs, seed, startedAt, cards } = draft;
        const rng = createRng(draft.choiceSeed, "m10-t9-ac8");
        const input: ReplayInput = {
          config,
          cardIdxs,
          seed,
          startedAt,
          picks: [],
        };
        let picks: PickRecord[] = [];
        let state = expectOk(replay(input));
        checkQueues(state, config);
        const total =
          (config.players * config.packsPerPlayer * config.packSize) /
          config.picksPerPass;

        let decisions = 0;
        while (state.status === "running") {
          expect(decisions).toBeLessThan(total);
          const ready = readySeats(state);
          const seatNo = at(ready, rng.nextInt(ready.length));
          const seat = at(state.seats, seatNo);
          const choice = expectOk(choose(state, seatNo, cards, seed));
          const outcome = expectOk(
            applyPick(
              { ...input, picks },
              {
                seatNo,
                seatPickNo: seat.decisions + 1,
                cardIdxs: [...choice],
              },
              startedAt + 1000 * (decisions + 1),
            ),
          );
          picks = [...picks, ...outcome.rows];
          state = outcome.state;
          checkQueues(state, config);
          decisions += 1;
        }

        expect(state.status).toBe("done");
        expect(decisions).toBe(total);
        for (const seat of state.seats) {
          expect(seat.pool).toHaveLength(
            config.packsPerPlayer * config.packSize,
          );
          expect(seat.queue).toEqual([]);
        }
        // The replayed log gives the same final state.
        expect(expectOk(replay({ ...input, picks }))).toEqual(state);
      }),
      { numRuns: AC8_RUNS },
    );
  }, 30_000); // Full random drafts: slow when the machine is loaded.
});
