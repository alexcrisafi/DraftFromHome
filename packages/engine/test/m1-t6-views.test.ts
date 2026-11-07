import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { infoBar, pool, replay, tableView } from "../src/index";
import type {
  DraftConfig,
  DraftState,
  InfoBar,
  PickRecord,
  ReplayInput,
  TableView,
} from "../src/index";
import {
  at,
  cubeFor,
  decision,
  expectErr,
  expectOk,
  indices,
  packOf,
  playDraft,
  type PlayOptions,
} from "./helpers/pick-log";

// Acceptance tests for M1-T6 (derived views).
// Design: requisiti "Interfaccia"; "Motore del draft > Tempi d'attesa";
// A-011, A-017, D-033. Views are pure functions of `DraftState`:
// - tableView: status, round, totalRounds, direction (1 odd round, −1 even)
//   and per seat seatNo, queueLength, cardsTaken, lit (queueLength > 0) and
//   headArrivedAt (arrivedAt of the head pack, null when unlit). No cards.
// - infoBar(seat): round, totalRounds, pick, totalPicks = packSize / n,
//   direction, cardsTaken, cardsInHand (head size or 0), packsInQueue (head
//   included, A-017). pick = min(decisionsInRound + 1, totalPicks), with
//   decisionsInRound = decisions − (round − 1) × totalPicks (A-011).
// - pool(seat): copy of the seat's cards in pick order.
// States come from `playDraft` (an oracle independent of the engine) or from
// `replay`, which is done (M1-T4).

const SEED = "m1-t6-seed";
const T0 = 1_762_500_000_000;

/** 3 players, 2 packs of 2 cards, pick 1. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 2,
  picksPerPass: 1,
};

/** 3 players, 2 packs of 4 cards, pick 2. */
const TRI2: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 4,
  picksPerPass: 2,
};

/** The example of A-011: 14 cards, pick 2, so 7 picks per round. */
const DUO14: DraftConfig = {
  players: 2,
  packsPerPlayer: 3,
  packSize: 14,
  picksPerPass: 2,
};

function input(config: DraftConfig, picks: readonly PickRecord[]): ReplayInput {
  return {
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    picks,
  };
}

function stateOf(
  config: DraftConfig,
  picks: readonly PickRecord[],
): DraftState {
  return expectOk(replay(input(config, picks)));
}

function card(
  config: DraftConfig,
  round: number,
  seat: number,
  position: number,
): number {
  return at(packOf(config, cubeFor(config), SEED, round, seat), position);
}

function play(
  config: DraftConfig,
  options: Partial<Omit<PlayOptions, "config">> = {},
) {
  return playDraft({
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    ...options,
  });
}

const c2 = (seat: number, p: number) => card(TRI2, 1, seat, p);

/** TRI2: seat 2 takes p2[0], p2[1]; p2 goes to the back of seat 0's queue. */
function seatTwoFirst(createdAt = T0 + 10): PickRecord[] {
  return decision(
    2,
    1,
    [c2(2, 0), c2(2, 1)],
    { round: 1, origin: 2, pickNo: 1 },
    createdAt,
  );
}

/** Deterministic but irregular seat order for whole drafts. */
const irregularSeat = (ready: readonly number[], k: number): number =>
  at(ready, (k * 7 + 3) % ready.length);

describe("M1-T6 tableView", () => {
  it("M1-T6-AC1: tableView gives per seat queue length, cards taken, lit and head arrival", () => {
    // Start: every seat holds its own pack, arrived at startedAt.
    expect(tableView(stateOf(TRI2, []))).toEqual({
      status: "running",
      round: 1,
      totalRounds: 2,
      direction: 1,
      seats: [0, 1, 2].map((seatNo) => ({
        seatNo,
        queueLength: 1,
        cardsTaken: 0,
        lit: true,
        headArrivedAt: T0,
      })),
    });

    // Mid-draft: s2 took 2 cards and passed p2 to s0, which now has 2 packs.
    expect(tableView(stateOf(TRI2, seatTwoFirst()))).toEqual({
      status: "running",
      round: 1,
      totalRounds: 2,
      direction: 1,
      seats: [
        {
          seatNo: 0,
          queueLength: 2,
          cardsTaken: 0,
          lit: true,
          headArrivedAt: T0,
        },
        {
          seatNo: 1,
          queueLength: 1,
          cardsTaken: 0,
          lit: true,
          headArrivedAt: T0,
        },
        {
          seatNo: 2,
          queueLength: 0,
          cardsTaken: 2,
          lit: false,
          headArrivedAt: null,
        },
      ],
    });

    // Done: every seat unlit with all its cards.
    const done = play(TRI2, { chooseSeat: irregularSeat });
    expect(done.expected.status).toBe("done");
    expect(tableView(done.expected)).toEqual({
      status: "done",
      round: 2,
      totalRounds: 2,
      direction: -1,
      seats: [0, 1, 2].map((seatNo) => ({
        seatNo,
        queueLength: 0,
        cardsTaken: 8,
        lit: false,
        headArrivedAt: null,
      })),
    });
  });

  it("M1-T6-AC1: tableView gives per seat queue length, cards taken, lit and head arrival (property)", () => {
    fc.assert(
      fc.property(draftArb(), (c) => {
        const played = playRandom(c);
        for (const state of played.snapshots) {
          const view = tableView(state);
          expect(view.status).toBe(state.status);
          expect(view.round).toBe(state.round);
          expect(view.totalRounds).toBe(c.config.packsPerPlayer);
          expect(view.direction).toBe(state.round % 2 === 1 ? 1 : -1);
          expect(view.seats).toEqual(
            state.seats.map((seat, seatNo) => ({
              seatNo,
              queueLength: seat.queue.length,
              cardsTaken: seat.pool.length,
              lit: seat.queue.length > 0,
              headArrivedAt: seat.queue[0]?.arrivedAt ?? null,
            })),
          );
        }
      }),
      { numRuns: 100 },
    );
  });

  it("M1-T6-AC3: head arrival is the createdAt of the passing pick, the last pick of the previous round, or startedAt", () => {
    const arrivals = (picks: readonly PickRecord[]) =>
      tableView(stateOf(TRI2, picks)).seats.map((s) => s.headArrivedAt);

    // Round 1 start: startedAt.
    expect(arrivals([])).toEqual([T0, T0, T0]);

    // n = 2 with a different time per row: the pack arrives at the time of
    // the last row of the passing decision. s0 passes p0 to s1 (rows at
    // +10, +17); s1 then picks its own p1, so p0 is its head.
    const s0 = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      0,
    ).map((r, j) => ({ ...r, createdAt: T0 + 10 + 7 * j }));
    const s1 = decision(
      1,
      1,
      [c2(1, 0), c2(1, 1)],
      { round: 1, origin: 1, pickNo: 1 },
      0,
    ).map((r, j) => ({ ...r, createdAt: T0 + 30 + 5 * j }));
    expect(arrivals([...s0, ...s1])).toEqual([null, T0 + 17, T0]);

    // Two queued packs: s0 holds [p0 (startedAt), p2 (+40)]. After s0 picks
    // p0 at +50, its head is p2 with its own arrival, not the time of s0's
    // pick; p0 waits behind p1 at s1.
    const queued = seatTwoFirst(T0 + 40);
    expect(arrivals(queued)).toEqual([T0, T0, null]);
    const s0Picks = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 50,
    );
    expect(arrivals([...queued, ...s0Picks])).toEqual([T0 + 40, T0, null]);

    // Round 2 start: the createdAt of the last row of the last decision of
    // round 1. The default clock gives every row its own time.
    const roundOne = play(TRI2, {
      chooseSeat: irregularSeat,
      maxDecisions: 6,
    });
    const lastRow = at(roundOne.rows, roundOne.rows.length - 1);
    const beforeLast = at(roundOne.rows, roundOne.rows.length - 2);
    expect(lastRow.createdAt).not.toBe(beforeLast.createdAt);
    const roundTwo = stateOf(TRI2, roundOne.rows);
    expect(roundTwo.round).toBe(2);
    expect(tableView(roundTwo).seats.map((s) => s.headArrivedAt)).toEqual([
      lastRow.createdAt,
      lastRow.createdAt,
      lastRow.createdAt,
    ]);
  });

  it("M1-T6-AC4: tableView contains no card names or indices", () => {
    const viewKeys = ["direction", "round", "seats", "status", "totalRounds"];
    const seatKeys = [
      "cardsTaken",
      "headArrivedAt",
      "lit",
      "queueLength",
      "seatNo",
    ];
    const played = play(TRI2, { chooseSeat: irregularSeat });
    for (const state of played.snapshots) {
      const view: TableView = tableView(state);
      expect(Object.keys(view).sort()).toEqual(viewKeys);
      expect(["running", "done"]).toContain(view.status);
      for (const key of ["round", "totalRounds", "direction"] as const) {
        expect(typeof view[key]).toBe("number");
      }
      expect(Array.isArray(view.seats)).toBe(true);
      for (const seat of view.seats) {
        expect(Object.keys(seat).sort()).toEqual(seatKeys);
        expect(typeof seat.seatNo).toBe("number");
        expect(typeof seat.queueLength).toBe("number");
        expect(typeof seat.cardsTaken).toBe("number");
        expect(typeof seat.lit).toBe("boolean");
        expect(
          seat.headArrivedAt === null || typeof seat.headArrivedAt === "number",
        ).toBe(true);
      }
    }

    // Different seeds, same seats, positions and times: different cards but
    // the same table.
    const options: Pick<PlayOptions, "chooseSeat" | "chooseCards"> = {
      chooseSeat: irregularSeat,
      chooseCards: (cards, n, k) =>
        Array.from({ length: n }, (_, j) => (k + j) % cards.length),
    };
    const a = playDraft({
      config: TRI2,
      cardIdxs: cubeFor(TRI2),
      seed: "seed-a",
      startedAt: T0,
      ...options,
    });
    const b = playDraft({
      config: TRI2,
      cardIdxs: cubeFor(TRI2),
      seed: "seed-b",
      startedAt: T0,
      ...options,
    });
    expect(a.rows.map((r) => r.cardIdx)).not.toEqual(
      b.rows.map((r) => r.cardIdx),
    );
    expect(a.snapshots).toHaveLength(b.snapshots.length);
    a.snapshots.forEach((state, k) => {
      expect(tableView(state)).toEqual(tableView(at(b.snapshots, k)));
    });
  });
});

describe("M1-T6 infoBar", () => {
  it("M1-T6-AC2: infoBar gives round, pick (in decisions, A-011), direction, cards taken, cards in hand, packs in queue", () => {
    // A-011: 14 cards, pick 2, two decisions made → «pick 3 di 7».
    const duo = play(DUO14, {
      chooseSeat: (_ready, k) => at([0, 1, 0, 1], k),
      maxDecisions: 4,
    });
    for (const seatNo of [0, 1]) {
      expect(expectOk(infoBar(duo.expected, seatNo))).toEqual({
        round: 1,
        totalRounds: 3,
        pick: 3,
        totalPicks: 7,
        direction: 1,
        cardsTaken: 4,
        cardsInHand: 10,
        packsInQueue: 1,
      } satisfies InfoBar);
    }

    // Two packs in queue: packsInQueue counts the head too (A-017).
    const twoQueued = stateOf(TRI2, seatTwoFirst());
    expect(expectOk(infoBar(twoQueued, 0))).toEqual({
      round: 1,
      totalRounds: 2,
      pick: 1,
      totalPicks: 2,
      direction: 1,
      cardsTaken: 0,
      cardsInHand: 4,
      packsInQueue: 2,
    });
    // Waiting seat: the next pick, 0 cards in hand, 0 packs (A-017).
    expect(expectOk(infoBar(twoQueued, 2))).toEqual({
      round: 1,
      totalRounds: 2,
      pick: 2,
      totalPicks: 2,
      direction: 1,
      cardsTaken: 2,
      cardsInHand: 0,
      packsInQueue: 0,
    });

    // Round 2: direction −1, pick 1 again.
    const roundTwo = play(TRI, { chooseSeat: irregularSeat, maxDecisions: 6 });
    expect(roundTwo.expected.round).toBe(2);
    for (const seatNo of [0, 1, 2]) {
      expect(expectOk(infoBar(roundTwo.expected, seatNo))).toEqual({
        round: 2,
        totalRounds: 2,
        pick: 1,
        totalPicks: 2,
        direction: -1,
        cardsTaken: 2,
        cardsInHand: 2,
        packsInQueue: 1,
      });
    }
  });

  it("M1-T6-AC2: at the barrier and when done the pick is totalPicks (A-017)", () => {
    // TRI: s0 finished round 1 (2 of 2) while s1 and s2 still hold cards.
    const c1 = (s: number, p: number) => card(TRI, 1, s, p);
    const atBarrier = stateOf(TRI, [
      ...decision(
        0,
        1,
        [c1(0, 0)],
        { round: 1, origin: 0, pickNo: 1 },
        T0 + 10,
      ),
      ...decision(
        2,
        1,
        [c1(2, 0)],
        { round: 1, origin: 2, pickNo: 1 },
        T0 + 20,
      ),
      ...decision(
        0,
        2,
        [c1(2, 1)],
        { round: 1, origin: 2, pickNo: 2 },
        T0 + 30,
      ),
    ]);
    expect(atBarrier.round).toBe(1);
    expect(expectOk(infoBar(atBarrier, 0))).toEqual({
      round: 1,
      totalRounds: 2,
      pick: 2,
      totalPicks: 2,
      direction: 1,
      cardsTaken: 2,
      cardsInHand: 0,
      packsInQueue: 0,
    });

    const done = play(TRI, { chooseSeat: irregularSeat });
    expect(done.expected.status).toBe("done");
    for (const seatNo of [0, 1, 2]) {
      expect(expectOk(infoBar(done.expected, seatNo))).toEqual({
        round: 2,
        totalRounds: 2,
        pick: 2,
        totalPicks: 2,
        direction: -1,
        cardsTaken: 4,
        cardsInHand: 0,
        packsInQueue: 0,
      });
    }
  });

  it("M1-T6-AC2: with a head pack the pick is the head's pickNo (property)", () => {
    fc.assert(
      fc.property(draftArb(), (c) => {
        const { players, packsPerPlayer, packSize, picksPerPass: n } = c.config;
        const totalPicks = packSize / n;
        const played = playRandom(c);
        for (const state of played.snapshots) {
          for (let seatNo = 0; seatNo < players; seatNo += 1) {
            const seat = at(state.seats, seatNo);
            const bar = expectOk(infoBar(state, seatNo));
            const head = seat.queue[0];
            const inRound = seat.decisions - (state.round - 1) * totalPicks;

            expect(bar.round).toBe(state.round);
            expect(bar.totalRounds).toBe(packsPerPlayer);
            expect(bar.totalPicks).toBe(totalPicks);
            expect(bar.direction).toBe(state.round % 2 === 1 ? 1 : -1);
            expect(bar.cardsTaken).toBe(seat.pool.length);
            expect(bar.packsInQueue).toBe(seat.queue.length);
            expect(bar.pick).toBe(Math.min(inRound + 1, totalPicks));
            if (head === undefined) {
              expect(bar.cardsInHand).toBe(0);
            } else {
              expect(bar.cardsInHand).toBe(head.cards.length);
              expect(bar.pick).toBe((packSize - head.cards.length) / n + 1);
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("M1-T6-AC2: infoBar rejects a seatNo outside 0..players-1", () => {
    const state = stateOf(TRI2, []);
    for (const seatNo of [3, -1, 0.5, Number.NaN]) {
      expect(expectErr(infoBar(state, seatNo))).toEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
    }
  });
});

describe("M1-T6 pool", () => {
  it("M1-T6-AC5: pool gives the seat's cards in pick order", () => {
    // n = 2, cards taken in a non-sorted slot order: last position first.
    const played = play(TRI2, {
      chooseSeat: irregularSeat,
      chooseCards: (cards, n, k) =>
        Array.from(
          { length: n },
          (_, j) => (cards.length - 1 - j + (k % 2)) % cards.length,
        ),
    });
    const state = played.expected;
    for (const seatNo of [0, 1, 2]) {
      const expected = played.rows
        .filter((r) => r.seatNo === seatNo)
        .sort((x, y) => x.seatPickNo - y.seatPickNo || x.slot - y.slot)
        .map((r) => r.cardIdx);
      expect(expected).toHaveLength(8);
      expect(expectOk(pool(state, seatNo))).toEqual(expected);
    }

    // By hand: s1 takes p1[2] then p1[0].
    const s1 = decision(
      1,
      1,
      [c2(1, 2), c2(1, 0)],
      { round: 1, origin: 1, pickNo: 1 },
      T0 + 10,
    );
    const mid = stateOf(TRI2, s1);
    expect(expectOk(pool(mid, 1))).toEqual([c2(1, 2), c2(1, 0)]);
    expect(expectOk(pool(mid, 0))).toEqual([]);
  });

  it("M1-T6-AC5: pool returns a copy", () => {
    const state = play(TRI2, { chooseSeat: irregularSeat }).expected;
    const before = [...at(state.seats, 0).pool];
    const first = expectOk(pool(state, 0));
    expect(first).not.toBe(at(state.seats, 0).pool);
    (first as number[]).push(-1);
    (first as number[]).reverse();
    expect(at(state.seats, 0).pool).toEqual(before);
    expect(expectOk(pool(state, 0))).toEqual(before);
  });

  it("pool rejects a seatNo outside 0..players-1", () => {
    const state = stateOf(TRI2, []);
    for (const seatNo of [3, -1, 0.5]) {
      expect(expectErr(pool(state, seatNo))).toEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
    }
  });
});

// Random drafts for the property tests, same shape as M1-T4-AC6.
function draftArb() {
  return fc
    .record({
      players: fc.integer({ min: 2, max: 5 }),
      packsPerPlayer: fc.integer({ min: 1, max: 3 }),
      picksPerPass: fc.integer({ min: 1, max: 3 }),
      groups: fc.integer({ min: 1, max: 4 }),
    })
    .chain(({ players, packsPerPlayer, picksPerPass, groups }) => {
      const config: DraftConfig = {
        players,
        packsPerPlayer,
        packSize: groups * picksPerPass,
        picksPerPass,
      };
      return fc.record({
        config: fc.constant(config),
        seed: fc.string({ minLength: 1 }),
        startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
        seatChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
        cardChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
      });
    });
}

interface DraftCase {
  readonly config: DraftConfig;
  readonly seed: string;
  readonly startedAt: number;
  readonly seatChoices: readonly number[];
  readonly cardChoices: readonly number[];
}

function playRandom(c: DraftCase) {
  return playDraft({
    config: c.config,
    cardIdxs: indices(
      c.config.players * c.config.packsPerPlayer * c.config.packSize,
    ),
    seed: c.seed,
    startedAt: c.startedAt,
    chooseSeat: (ready, k) =>
      at(ready, at(c.seatChoices, k % c.seatChoices.length) % ready.length),
    chooseCards: (cards, n, k) => {
      const free = indices(cards.length);
      const positions: number[] = [];
      for (let j = 0; j < n; j += 1) {
        const choice = at(c.cardChoices, (k * 3 + j) % c.cardChoices.length);
        positions.push(...free.splice(choice % free.length, 1));
      }
      return positions;
    },
  });
}
