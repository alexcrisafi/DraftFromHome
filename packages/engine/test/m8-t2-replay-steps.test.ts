import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRng, packView, pool, replay, replaySteps } from "../src/index";
import type {
  DraftConfig,
  DraftState,
  PickRecord,
  ReplayInput,
  ReplayStep,
} from "../src/index";
import {
  at,
  cubeFor,
  decisionClock,
  expectErr,
  expectOk,
  playDraft,
} from "./helpers/pick-log";

// Acceptance tests for M8-T2 (engine part): replaySteps (design "Statistiche"
// > replay, D-030, D-046, A-034).
//
//   replaySteps(input: ReplayInput)
//     : EngineResult<{ state: DraftState; steps: ReplayStep[] }>
//
// One step per decision, in log order (picks.id):
//   { seatNo, seatPickNo, round, pickNo, packOriginSeat,
//     pack: number[]   // the head pack the seat saw before the decision
//     taken: number[]  // the cards of the decision, in slot order
//     pickedAt: number }
// `state` is the state at the end of the log (the same as `replay`). A broken
// log gives the same INVALID_LOG error as `replay`.
//
// Expected values come from `replay` + `packView` on the log prefix and from
// `playDraft`, an oracle independent of the engine (helpers/pick-log.ts).

const SEED = "m8-t2-seed";
const T0 = 1_762_600_000_000;

/** 3 players, 2 packs of 5 cards, pick 1. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

/** 2 players, 2 packs of 6 cards, pick 2. */
const DUO2: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

/** The fields of a step, as the contract lists them. */
type ExpectedStep = {
  seatNo: number;
  seatPickNo: number;
  round: number;
  pickNo: number;
  packOriginSeat: number;
  pack: number[];
  taken: number[];
  pickedAt: number;
};

function inputOf(
  config: DraftConfig,
  picks: readonly PickRecord[],
): ReplayInput {
  return {
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    picks,
  };
}

/**
 * Whole draft played by the oracle: seats in rotation among the ready ones
 * (so queues of more than one pack happen), cards taken from the end of the
 * head pack (so slot order is not pack order), one time per decision.
 */
function playedLog(config: DraftConfig): {
  rows: PickRecord[];
  snapshots: DraftState[];
} {
  const played = playDraft({
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    chooseSeat: (ready, k) => at(ready, (k * 7 + 1) % ready.length),
    chooseCards: (cards, n) =>
      Array.from({ length: n }, (_, i) => cards.length - 1 - i),
    clock: decisionClock(T0, config.picksPerPass, [0, 250, 40]),
  });
  return { rows: played.rows, snapshots: played.snapshots };
}

/**
 * Steps expected from the log alone: for decision k (rows k·n .. k·n + n − 1)
 * the pack is `packView` of the seat on `replay` of the rows before it.
 */
function expectedSteps(
  config: DraftConfig,
  rows: readonly PickRecord[],
): ExpectedStep[] {
  const n = config.picksPerPass;
  const steps: ExpectedStep[] = [];
  for (let start = 0; start < rows.length; start += n) {
    const block = rows.slice(start, start + n);
    const first = at(block, 0);
    const before = expectOk(replay(inputOf(config, rows.slice(0, start))));
    const view = expectOk(packView(before, first.seatNo));
    if (view.pack === null) {
      throw new Error(`seat ${String(first.seatNo)} had no pack`);
    }
    steps.push({
      seatNo: first.seatNo,
      seatPickNo: view.seatPickNo,
      round: view.pack.round,
      pickNo: view.pack.pickNo,
      packOriginSeat: view.pack.originSeat,
      pack: view.pack.cards,
      taken: [...block]
        .sort((a, b) => a.slot - b.slot)
        .map((row) => row.cardIdx),
      pickedAt: at(block, block.length - 1).createdAt,
    });
  }
  return steps;
}

/** Only the contract fields of a step, so extra fields do not hide a diff. */
function contractFields(step: ReplayStep): ExpectedStep {
  return {
    seatNo: step.seatNo,
    seatPickNo: step.seatPickNo,
    round: step.round,
    pickNo: step.pickNo,
    packOriginSeat: step.packOriginSeat,
    pack: [...step.pack],
    taken: [...step.taken],
    pickedAt: step.pickedAt,
  };
}

const ascending = (a: number, b: number) => a - b;

describe("M8-T2 replaySteps", () => {
  for (const [name, config] of [
    ["TRI", TRI],
    ["DUO2", DUO2],
  ] as const) {
    it(`M8-T2-AC2: il replay ricostruisce ogni pick in ordine e coincide con lo stato finale (${name})`, () => {
      const { rows, snapshots } = playedLog(config);
      const n = config.picksPerPass;
      const total =
        (config.players * config.packsPerPlayer * config.packSize) / n;
      expect(rows).toHaveLength(total * n);

      const result = expectOk(replaySteps(inputOf(config, rows)));
      const steps = result.steps.map(contractFields);

      // One step per decision, in log order, with the pack seen before it.
      expect(steps).toHaveLength(total);
      expect(steps).toStrictEqual(expectedSteps(config, rows));
      steps.forEach((step, k) => {
        const first = at(rows, k * n);
        expect(step.seatNo, `step ${String(k)}`).toBe(first.seatNo);
        expect(step.seatPickNo, `step ${String(k)}`).toBe(first.seatPickNo);
        // Independent oracle: the seat's head pack after k decisions.
        const head = at(at(snapshots, k).seats, step.seatNo).queue[0];
        expect(head, `step ${String(k)}`).toBeDefined();
        expect(step.pack, `step ${String(k)}`).toEqual(head?.cards);
        expect(step.round).toBe(head?.round);
        expect(step.packOriginSeat).toBe(head?.originSeat);
        // Cards taken from the end of the pack: slot order, not pack order.
        expect(step.taken).toEqual(step.pack.slice(-n).reverse());
      });

      // The final state is the one of `replay` and of the oracle.
      const final = expectOk(replay(inputOf(config, rows)));
      expect(result.state).toStrictEqual(final);
      expect(result.state.status).toBe("done");
      expect(result.state).toEqual(at(snapshots, snapshots.length - 1));

      // Concatenated `taken` of each seat, in step order, is its pool.
      for (let seatNo = 0; seatNo < config.players; seatNo += 1) {
        const taken = steps
          .filter((step) => step.seatNo === seatNo)
          .flatMap((step) => step.taken);
        expect(taken, `seat ${String(seatNo)}`).toEqual(
          expectOk(pool(final, seatNo)),
        );
      }
    });
  }

  it("M8-T2-AC2: pickedAt is the time of the decision and the empty log has no steps", () => {
    const { rows } = playedLog(DUO2);
    const { steps } = expectOk(replaySteps(inputOf(DUO2, rows)));
    steps.forEach((step, k) => {
      expect(step.pickedAt).toBe(at(rows, k * DUO2.picksPerPass).createdAt);
    });

    const empty = expectOk(replaySteps(inputOf(DUO2, [])));
    expect(empty.steps).toEqual([]);
    expect(empty.state).toStrictEqual(expectOk(replay(inputOf(DUO2, []))));
  });

  it("M8-T2-AC2: a broken log gives the same INVALID_LOG as replay", () => {
    const { rows } = playedLog(DUO2);
    const otherCard = at(rows, rows.length - 1).cardIdx;
    const broken: { label: string; picks: PickRecord[] }[] = [
      {
        // Second row of decision 3 takes a card of a round-2 pack.
        label: "card not in pack",
        picks: rows.map((row, i) =>
          i === 7 ? { ...row, cardIdx: otherCard } : row,
        ),
      },
      {
        // The last decision misses its second row.
        label: "incomplete decision",
        picks: rows.slice(0, -1),
      },
      {
        label: "wrong seat pick no",
        picks: rows.map((row, i) =>
          i === 4 || i === 5 ? { ...row, seatPickNo: row.seatPickNo + 1 } : row,
        ),
      },
      {
        label: "stored pick_no mismatch",
        picks: rows.map((row, i) =>
          i === 2 ? { ...row, pickNo: row.pickNo + 1 } : row,
        ),
      },
    ];
    for (const { label, picks } of broken) {
      const expected = expectErr(replay(inputOf(DUO2, picks)));
      expect(expected.code, label).toBe("INVALID_LOG");
      const error = expectErr(replaySteps(inputOf(DUO2, picks)));
      expect(error, label).toStrictEqual(expected);
    }
    expect(
      expectErr(replaySteps(inputOf(DUO2, rows.slice(0, -1)))),
    ).toStrictEqual({
      code: "INVALID_LOG",
      index: rows.length - 1,
      reason: "INCOMPLETE_DECISION",
    });
  });

  // ---- Property -------------------------------------------------------------

  /** Config within the D-023 ranges, as in M1-T8. */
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

  const caseArb = fc.record({
    config: configArb,
    seed: fc.string({ minLength: 1 }),
    choiceSeed: fc.string({ minLength: 1 }),
    startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
    prefixShare: fc.double({ min: 0, max: 1, noNaN: true }),
  });

  it("M8-T2-AC2: random drafts: final state done, each pack shrinks by picksPerPass per step, no card taken twice", () => {
    fc.assert(
      fc.property(caseArb, (draft) => {
        const { config, seed, startedAt } = draft;
        const n = config.picksPerPass;
        const cardIdxs = cubeFor(config);
        const rng = createRng(draft.choiceSeed, "m8-t2-choices");
        const played = playDraft({
          config,
          cardIdxs,
          seed,
          startedAt,
          chooseSeat: (ready) => at(ready, rng.nextInt(ready.length)),
          chooseCards: (cards, count) => {
            const positions = cards.map((_, i) => i);
            const chosen: number[] = [];
            for (let k = 0; k < count; k += 1) {
              const [p] = positions.splice(rng.nextInt(positions.length), 1);
              chosen.push(p ?? -1);
            }
            return chosen;
          },
          clock: decisionClock(startedAt, n),
        });
        const input = { config, cardIdxs, seed, startedAt };
        const result = expectOk(replaySteps({ ...input, picks: played.rows }));
        const steps = result.steps;
        const total =
          (config.players * config.packsPerPlayer * config.packSize) / n;

        // Final state: done, and the same as replay and the oracle.
        expect(result.state.status).toBe("done");
        expect(result.state).toStrictEqual(
          expectOk(replay({ ...input, picks: played.rows })),
        );
        expect(result.state).toEqual(played.expected);
        expect(steps).toHaveLength(total);

        // Each step: n cards taken from the pack seen, in log order, and the
        // next step on the same pack sees it shrunk by exactly those cards.
        // Per pack (round, origin): the cards seen at its last step and the
        // cards taken there.
        const lastSeen = new Map<
          string,
          { pack: readonly number[]; taken: readonly number[] }
        >();
        steps.forEach((step, k) => {
          const first = at(played.rows, k * n);
          expect(step.seatNo).toBe(first.seatNo);
          expect(step.seatPickNo).toBe(first.seatPickNo);
          expect(step.round).toBe(first.round);
          expect(step.packOriginSeat).toBe(first.packOriginSeat);
          expect(step.pickNo).toBe(first.pickNo);
          expect(step.taken).toEqual(
            played.rows.slice(k * n, k * n + n).map((row) => row.cardIdx),
          );
          expect(step.taken).toHaveLength(n);
          expect(step.pack).toHaveLength(
            config.packSize - (step.pickNo - 1) * n,
          );
          for (const card of step.taken) {
            expect(step.pack).toContain(card);
          }
          const key = `${String(step.round)}:${String(step.packOriginSeat)}`;
          const previous = lastSeen.get(key);
          if (previous === undefined) {
            expect(step.pickNo).toBe(1);
            expect(step.pack).toHaveLength(config.packSize);
          } else {
            // Shrunk by exactly the n cards taken at the previous step.
            expect(step.pack).toHaveLength(previous.pack.length - n);
            const gone = new Set(previous.taken);
            expect([...step.pack].sort(ascending)).toEqual(
              previous.pack.filter((card) => !gone.has(card)).sort(ascending),
            );
          }
          lastSeen.set(key, { pack: step.pack, taken: step.taken });
        });
        // Every pack ends emptied by its last step.
        for (const last of lastSeen.values()) {
          expect(last.pack).toHaveLength(n);
        }
        expect(lastSeen.size).toBe(config.players * config.packsPerPlayer);

        // No card taken twice; every dealt card taken once.
        const allTaken = steps.flatMap((step) => step.taken);
        expect(new Set(allTaken).size).toBe(allTaken.length);
        expect(allTaken).toHaveLength(total * n);

        // Concatenated `taken` of each seat is its pool.
        result.state.seats.forEach((seat, seatNo) => {
          expect(
            steps
              .filter((step) => step.seatNo === seatNo)
              .flatMap((step) => step.taken),
          ).toEqual(seat.pool);
        });

        // A prefix of the log gives a prefix of the steps.
        const k = Math.floor(draft.prefixShare * total);
        const partial = expectOk(
          replaySteps({ ...input, picks: played.rows.slice(0, k * n) }),
        );
        expect(partial.steps).toStrictEqual(steps.slice(0, k));
        expect(partial.state).toEqual(at(played.snapshots, k));
      }),
      { numRuns: 200 },
    );
  }, 120_000);
});
