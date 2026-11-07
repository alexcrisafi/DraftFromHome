import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildPacks, replay } from "../src/index";
import type {
  DraftConfig,
  DraftState,
  EngineResult,
  PickRecord,
  ReplayInput,
  SeatState,
} from "../src/index";
import {
  at,
  cubeFor,
  decision,
  indices,
  packOf,
  playDraft,
  row,
} from "./helpers/pick-log";

// Acceptance tests for M1-T4 (replay: queues, direction and barrier).
// Design: "Motore del draft > Round e barriera", D-028, D-029, D-030.
// - At the start each seat holds its own round-1 pack, arrived at startedAt.
// - A decision is a contiguous block of picksPerPass rows (slot 0..n-1) of one
//   seat with seatPickNo = decisions + 1. It takes cards from the head pack.
// - The pack then goes to the back of the neighbour's queue (odd rounds
//   seat + 1, even rounds seat − 1, mod players) at the createdAt of the
//   decision's last row. An emptied pack is dropped.
// - When every pack of round r is empty, each seat gets its own pack of
//   round r + 1 at that same time; after the last round the state is done.
// - Stored round, packOriginSeat and pickNo must match the recomputed values;
//   any disagreement is INVALID_LOG with the row index and a reason.
// Inputs are built by hand or by `playDraft`, an oracle independent of replay.

type EngineErrorOf<T> = Extract<EngineResult<T>, { ok: false }>["error"];
type InvalidLogReason = Extract<
  EngineErrorOf<DraftState>,
  { code: "INVALID_LOG" }
>["reason"];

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

function expectInvalidLog(
  result: EngineResult<DraftState>,
  index: number,
  reason: InvalidLogReason,
): void {
  expect(expectErr(result)).toEqual({ code: "INVALID_LOG", index, reason });
}

const SEED = "m1-t4-seed";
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

/** 3 players, 2 packs of 3 cards, pick 1: room for three packs in a queue. */
const TRI3: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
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

function pack(
  config: DraftConfig,
  round: number,
  seat: number,
): readonly number[] {
  return packOf(config, cubeFor(config), SEED, round, seat);
}

function card(
  config: DraftConfig,
  round: number,
  seat: number,
  position: number,
): number {
  return at(pack(config, round, seat), position);
}

function seat(state: DraftState, seatNo: number): SeatState {
  return at(state.seats, seatNo);
}

/** Initial state of a seat at the start of a round. */
function ownPack(
  config: DraftConfig,
  round: number,
  seatNo: number,
  arrivedAt: number,
) {
  return {
    round,
    originSeat: seatNo,
    cards: [...pack(config, round, seatNo)],
    arrivedAt,
  };
}

/**
 * Round 1 of TRI by hand, 6 decisions. Seat 0 is fast: it finishes round 1
 * after row 3 while seats 1 and 2 still hold cards.
 *  0: s0 takes p0[0]          → p0 goes to s1   (t+10)
 *  1: s2 takes p2[0]          → p2 goes to s0   (t+20)
 *  2: s0 takes p2[1]          → p2 empty, dropped (t+30)
 *  3: s1 takes p1[0]          → p1 goes to s2   (t+40)
 *  4: s1 takes p0[1]          → p0 empty, dropped (t+50)
 *  5: s2 takes p1[1]          → p1 empty: end of round 1 (t+60)
 */
function triRoundOne(): PickRecord[] {
  const c = (s: number, p: number) => card(TRI, 1, s, p);
  return [
    ...decision(0, 1, [c(0, 0)], { round: 1, origin: 0, pickNo: 1 }, T0 + 10),
    ...decision(2, 1, [c(2, 0)], { round: 1, origin: 2, pickNo: 1 }, T0 + 20),
    ...decision(0, 2, [c(2, 1)], { round: 1, origin: 2, pickNo: 2 }, T0 + 30),
    ...decision(1, 1, [c(1, 0)], { round: 1, origin: 1, pickNo: 1 }, T0 + 40),
    ...decision(1, 2, [c(0, 1)], { round: 1, origin: 0, pickNo: 2 }, T0 + 50),
    ...decision(2, 2, [c(1, 1)], { round: 1, origin: 1, pickNo: 2 }, T0 + 60),
  ];
}

/** Deterministic but irregular seat order for whole drafts. */
const irregularSeat = (ready: readonly number[], k: number): number =>
  at(ready, (k * 7 + 3) % ready.length);

describe("M1-T4 replay", () => {
  it("M1-T4-AC1: with no picks each seat holds only its own round-1 pack", () => {
    const state = expectOk(replay(input(TRI, [])));

    expect(state).toEqual({
      config: TRI,
      status: "running",
      round: 1,
      seats: [0, 1, 2].map((s) => ({
        queue: [ownPack(TRI, 1, s, T0)],
        pool: [],
        decisions: 0,
      })),
    });
  });

  it("M1-T4-AC1: with no picks each seat holds only its own round-1 pack (pick 2)", () => {
    const state = expectOk(replay(input(TRI2, [])));

    expect(state).toEqual({
      config: TRI2,
      status: "running",
      round: 1,
      seats: [0, 1, 2].map((s) => ({
        queue: [ownPack(TRI2, 1, s, T0)],
        pool: [],
        decisions: 0,
      })),
    });
    for (const s of [0, 1, 2]) {
      expect(at(seat(state, s).queue, 0).cards).toHaveLength(4);
    }
  });

  it("M1-T4-AC2: in odd rounds a pack goes to seat+1 (mod players)", () => {
    const c = (s: number, p: number) => card(TRI, 1, s, p);
    const first = decision(
      0,
      1,
      [c(0, 0)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 10,
    );

    const afterFirst = expectOk(replay(input(TRI, first)));
    expect(seat(afterFirst, 0)).toEqual({
      queue: [],
      pool: [c(0, 0)],
      decisions: 1,
    });
    expect(seat(afterFirst, 1).queue).toEqual([
      ownPack(TRI, 1, 1, T0),
      { round: 1, originSeat: 0, cards: [c(0, 1)], arrivedAt: T0 + 10 },
    ]);
    expect(seat(afterFirst, 2).queue).toEqual([ownPack(TRI, 1, 2, T0)]);

    // Seat 2 passes to seat 0: 2 + 1 wraps around modulo 3.
    const second = [
      ...first,
      ...decision(2, 1, [c(2, 0)], { round: 1, origin: 2, pickNo: 1 }, T0 + 20),
    ];
    const afterSecond = expectOk(replay(input(TRI, second)));
    expect(seat(afterSecond, 0).queue).toEqual([
      { round: 1, originSeat: 2, cards: [c(2, 1)], arrivedAt: T0 + 20 },
    ]);
    expect(seat(afterSecond, 1).queue).toEqual(seat(afterFirst, 1).queue);
    expect(seat(afterSecond, 2)).toEqual({
      queue: [],
      pool: [c(2, 0)],
      decisions: 1,
    });
  });

  it("M1-T4-AC2: in even rounds a pack goes to seat−1 (mod players)", () => {
    const q = (s: number, p: number) => card(TRI, 2, s, p);
    const roundOne = triRoundOne();

    // Seat 0 passes to seat 2: 0 − 1 wraps around modulo 3.
    const first = [
      ...roundOne,
      ...decision(0, 3, [q(0, 0)], { round: 2, origin: 0, pickNo: 1 }, T0 + 70),
    ];
    const afterFirst = expectOk(replay(input(TRI, first)));
    expect(afterFirst.round).toBe(2);
    expect(seat(afterFirst, 0).queue).toEqual([]);
    expect(seat(afterFirst, 1).queue).toEqual([ownPack(TRI, 2, 1, T0 + 60)]);
    expect(seat(afterFirst, 2).queue).toEqual([
      ownPack(TRI, 2, 2, T0 + 60),
      { round: 2, originSeat: 0, cards: [q(0, 1)], arrivedAt: T0 + 70 },
    ]);

    // Seat 1 passes to seat 0.
    const second = [
      ...first,
      ...decision(1, 3, [q(1, 0)], { round: 2, origin: 1, pickNo: 1 }, T0 + 80),
    ];
    const afterSecond = expectOk(replay(input(TRI, second)));
    expect(seat(afterSecond, 0).queue).toEqual([
      { round: 2, originSeat: 1, cards: [q(1, 1)], arrivedAt: T0 + 80 },
    ]);
    expect(seat(afterSecond, 1).queue).toEqual([]);
    expect(seat(afterSecond, 2).queue).toEqual(seat(afterFirst, 2).queue);
  });

  it("M1-T4-AC2: an emptied pack is dropped, not passed", () => {
    const c = (s: number, p: number) => card(TRI, 1, s, p);
    const rows = [
      ...decision(0, 1, [c(0, 0)], { round: 1, origin: 0, pickNo: 1 }, T0 + 10),
      ...decision(1, 1, [c(1, 0)], { round: 1, origin: 1, pickNo: 1 }, T0 + 20),
      // Last card of seat 0's pack: the pack is empty and must not reach s2.
      ...decision(1, 2, [c(0, 1)], { round: 1, origin: 0, pickNo: 2 }, T0 + 30),
    ];

    const state = expectOk(replay(input(TRI, rows)));
    expect(state.round).toBe(1);
    expect(state.status).toBe("running");
    expect(seat(state, 0).queue).toEqual([]);
    expect(seat(state, 1)).toEqual({
      queue: [],
      pool: [c(1, 0), c(0, 1)],
      decisions: 2,
    });
    expect(seat(state, 2).queue).toEqual([
      ownPack(TRI, 1, 2, T0),
      { round: 1, originSeat: 1, cards: [c(1, 1)], arrivedAt: T0 + 20 },
    ]);
    for (const s of state.seats) {
      for (const p of s.queue) {
        expect(p.cards.length).toBeGreaterThan(0);
      }
    }
  });

  it("M1-T4-AC3: queued packs leave in arrival order", () => {
    const c = (s: number, p: number) => card(TRI3, 1, s, p);
    const queued = [
      ...decision(0, 1, [c(0, 0)], { round: 1, origin: 0, pickNo: 1 }, T0 + 10),
      ...decision(2, 1, [c(2, 0)], { round: 1, origin: 2, pickNo: 1 }, T0 + 20),
      ...decision(0, 2, [c(2, 1)], { round: 1, origin: 2, pickNo: 2 }, T0 + 30),
    ];

    const before = expectOk(replay(input(TRI3, queued)));
    const queue = seat(before, 1).queue;
    expect(queue.map((p) => p.originSeat)).toEqual([1, 0, 2]);
    expect(queue.map((p) => p.arrivedAt)).toEqual([T0, T0 + 10, T0 + 30]);
    expect(queue).toEqual([
      ownPack(TRI3, 1, 1, T0),
      {
        round: 1,
        originSeat: 0,
        cards: [c(0, 1), c(0, 2)],
        arrivedAt: T0 + 10,
      },
      { round: 1, originSeat: 2, cards: [c(2, 2)], arrivedAt: T0 + 30 },
    ]);

    // First decision: own pack. Second decision: the pack from seat 0.
    const ownFirst = [
      ...queued,
      ...decision(1, 1, [c(1, 0)], { round: 1, origin: 1, pickNo: 1 }, T0 + 40),
    ];
    const fromZero = [
      ...ownFirst,
      ...decision(1, 2, [c(0, 1)], { round: 1, origin: 0, pickNo: 2 }, T0 + 50),
    ];
    const after = expectOk(replay(input(TRI3, fromZero)));
    expect(seat(after, 1)).toEqual({
      queue: [
        { round: 1, originSeat: 2, cards: [c(2, 2)], arrivedAt: T0 + 30 },
      ],
      pool: [c(1, 0), c(0, 1)],
      decisions: 2,
    });

    // A card of the pack from seat 2 is not in the head pack yet.
    const outOfOrder = [
      ...ownFirst,
      ...decision(1, 2, [c(2, 2)], { round: 1, origin: 0, pickNo: 2 }, T0 + 50),
    ];
    expectInvalidLog(replay(input(TRI3, outOfOrder)), 4, "CARD_NOT_IN_PACK");
  });

  it("M1-T4-AC4: a seat that finished round r gets no round r+1 pack before the barrier", () => {
    const rows = triRoundOne();

    for (let k = 0; k < rows.length; k += 1) {
      const state = expectOk(replay(input(TRI, rows.slice(0, k))));
      expect(state.status).toBe("running");
      expect(state.round).toBe(1);
      for (const s of state.seats) {
        for (const p of s.queue) {
          expect(p.round).toBe(1);
        }
      }
    }

    // After row 3 seat 0 has made all its round-1 decisions and waits.
    const fastSeatDone = expectOk(replay(input(TRI, rows.slice(0, 3))));
    expect(seat(fastSeatDone, 0)).toEqual({
      queue: [],
      pool: [card(TRI, 1, 0, 0), card(TRI, 1, 2, 1)],
      decisions: 2,
    });
    const stillWaiting = expectOk(replay(input(TRI, rows.slice(0, 5))));
    expect(seat(stillWaiting, 0).queue).toEqual([]);
    expect(seat(stillWaiting, 1).queue).toEqual([]);

    // The last row of round 1 opens round 2: own pack only, at that time.
    const last = at(rows, rows.length - 1);
    const state = expectOk(replay(input(TRI, rows)));
    expect(state.status).toBe("running");
    expect(state.round).toBe(2);
    for (const s of [0, 1, 2]) {
      expect(seat(state, s).queue).toEqual([
        ownPack(TRI, 2, s, last.createdAt),
      ]);
      expect(seat(state, s).decisions).toBe(2);
    }
  });

  it.each([
    { players: 3, packsPerPlayer: 2, packSize: 2, picksPerPass: 1 },
    { players: 8, packsPerPlayer: 3, packSize: 15, picksPerPass: 1 },
    { players: 4, packsPerPlayer: 3, packSize: 14, picksPerPass: 2 },
    { players: 5, packsPerPlayer: 2, packSize: 15, picksPerPass: 3 },
  ])(
    "M1-T4-AC5: after the last pick of the last round the state is done ($players players, $packsPerPlayer × $packSize, pick $picksPerPass)",
    (config: DraftConfig) => {
      const cube = cubeFor(config);
      const played = playDraft({
        config,
        cardIdxs: cube,
        seed: SEED,
        startedAt: T0,
        chooseSeat: irregularSeat,
      });
      const { rows } = played;
      const n = config.picksPerPass;
      expect(rows).toHaveLength(cube.length);

      const before = expectOk(replay(input(config, rows.slice(0, -n))));
      expect(before.status).toBe("running");
      expect(before.round).toBe(config.packsPerPlayer);

      const state = expectOk(replay(input(config, rows)));
      expect(state.status).toBe("done");
      expect(state.round).toBe(config.packsPerPlayer);
      expect(state.seats).toHaveLength(config.players);
      for (const s of state.seats) {
        expect(s.queue).toEqual([]);
        expect(s.pool).toHaveLength(config.packsPerPlayer * config.packSize);
        expect(s.decisions).toBe((config.packsPerPlayer * config.packSize) / n);
      }
      const taken = state.seats.flatMap((s) => [...s.pool]);
      expect([...taken].sort((a, b) => a - b)).toEqual(cube);
      expect(state).toEqual(played.expected);

      const extra = row({
        seatNo: 0,
        seatPickNo: seat(state, 0).decisions + 1,
        round: config.packsPerPlayer,
        cardIdx: at(cube, 0),
        createdAt: T0 + 10_000_000,
      });
      expectInvalidLog(
        replay(input(config, [...rows, extra])),
        rows.length,
        "DRAFT_DONE",
      );
    },
  );

  it("M1-T4-AC6: same config, seed and picks give the same state", () => {
    const config: DraftConfig = {
      players: 4,
      packsPerPlayer: 3,
      packSize: 14,
      picksPerPass: 2,
    };
    const cube = indices(200).map((i) => i * 3);
    for (const maxDecisions of [0, 37, Number.POSITIVE_INFINITY]) {
      const played = playDraft({
        config,
        cardIdxs: cube,
        seed: SEED,
        startedAt: T0,
        chooseSeat: irregularSeat,
        maxDecisions,
      });
      const replayInput: ReplayInput = {
        config,
        cardIdxs: cube,
        seed: SEED,
        startedAt: T0,
        picks: played.rows,
      };
      const copy = JSON.parse(JSON.stringify(replayInput)) as ReplayInput;

      const first = expectOk(replay(replayInput));
      const second = expectOk(replay(replayInput));
      expect(second).toEqual(first);
      expect(replayInput).toEqual(copy);
      expect(first).toEqual(played.expected);

      // The state is plain data: it survives a JSON round trip, and so does
      // the input.
      expect(JSON.parse(JSON.stringify(first))).toEqual(first);
      expect(expectOk(replay(copy))).toEqual(first);
    }
  });

  it("M1-T4-AC6: replay is deterministic for random schedules (property)", () => {
    const caseArb = fc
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
        const total = players * packsPerPlayer * groups;
        return fc.record({
          config: fc.constant(config),
          extra: fc.integer({ min: 0, max: 10 }),
          seed: fc.string({ minLength: 1 }),
          startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
          decisions: fc.integer({ min: 0, max: total }),
          seatChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
          cardChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
          gaps: fc.array(fc.nat({ max: 999 }), { minLength: 1, maxLength: 32 }),
        });
      });

    fc.assert(
      fc.property(caseArb, (c) => {
        const required =
          c.config.players * c.config.packsPerPlayer * c.config.packSize;
        const cube = indices(required + c.extra).map((i) => i * 2 + 1);
        const played = playDraft({
          config: c.config,
          cardIdxs: cube,
          seed: c.seed,
          startedAt: c.startedAt,
          maxDecisions: c.decisions,
          chooseSeat: (ready, k) =>
            at(
              ready,
              at(c.seatChoices, k % c.seatChoices.length) % ready.length,
            ),
          chooseCards: (cards, n, k) => {
            const free = indices(cards.length);
            const positions: number[] = [];
            for (let j = 0; j < n; j += 1) {
              const choice = at(
                c.cardChoices,
                (k * 3 + j) % c.cardChoices.length,
              );
              positions.push(...free.splice(choice % free.length, 1));
            }
            return positions;
          },
          clock: (i) =>
            c.startedAt + (i + 1) * 1000 + at(c.gaps, i % c.gaps.length),
        });
        const replayInput: ReplayInput = {
          config: c.config,
          cardIdxs: cube,
          seed: c.seed,
          startedAt: c.startedAt,
          picks: played.rows,
        };

        const first = replay(replayInput);
        const second = replay(replayInput);
        expect(second).toEqual(first);
        expect(expectOk(first)).toEqual(played.expected);
      }),
      { numRuns: 200 },
    );
  });
});

describe("M1-T4 replay errors (D-030)", () => {
  const c = (s: number, p: number) => card(TRI, 1, s, p);
  const c2 = (s: number, p: number) => card(TRI2, 1, s, p);
  const first = (s: number) =>
    decision(s, 1, [c(s, 0)], { round: 1, origin: s, pickNo: 1 }, T0 + 10);

  it("rejects a seat outside 0..players-1", () => {
    for (const seatNo of [3, -1, 0.5]) {
      const bad = row({ seatNo, cardIdx: c(0, 0), packOriginSeat: 0 });
      expectInvalidLog(replay(input(TRI, [bad])), 0, "SEAT_OUT_OF_RANGE");
      expectInvalidLog(
        replay(input(TRI, [...first(1), bad])),
        1,
        "SEAT_OUT_OF_RANGE",
      );
    }
  });

  it("rejects a seatPickNo that is not decisions + 1", () => {
    const skipped = decision(
      0,
      2,
      [c(0, 0)],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, skipped)), 0, "WRONG_SEAT_PICK_NO");

    // Double tap: the same seatPickNo again. Checked before NO_PACK.
    const doubleTap = [
      ...first(0),
      ...decision(0, 1, [c(2, 0)], { round: 1, origin: 2, pickNo: 1 }, T0 + 20),
    ];
    expectInvalidLog(replay(input(TRI, doubleTap)), 1, "WRONG_SEAT_PICK_NO");
  });

  it("rejects a decision of a seat without a pack", () => {
    // Seat 0 passed its pack and seat 2 has not passed one yet.
    const rows = [
      ...first(0),
      ...decision(0, 2, [c(2, 0)], { round: 1, origin: 2, pickNo: 1 }, T0 + 20),
    ];
    expectInvalidLog(replay(input(TRI, rows)), 1, "NO_PACK");
  });

  it("rejects slots out of order", () => {
    const meta = { round: 1, origin: 0, pickNo: 1 };
    const [a, b] = decision(0, 1, [c2(0, 0), c2(0, 1)], meta, T0);
    if (a === undefined || b === undefined) {
      throw new Error("decision must have two rows");
    }
    expectInvalidLog(
      replay(input(TRI2, [a, { ...b, slot: 0 }])),
      1,
      "WRONG_SLOT",
    );
    expectInvalidLog(
      replay(
        input(TRI2, [
          { ...a, slot: 1 },
          { ...b, slot: 0 },
        ]),
      ),
      0,
      "WRONG_SLOT",
    );
    expectInvalidLog(
      replay(input(TRI2, [a, { ...b, slot: 2 }])),
      1,
      "WRONG_SLOT",
    );
  });

  it("rejects an incomplete trailing decision", () => {
    const meta = { round: 1, origin: 0, pickNo: 1 };
    const [a] = decision(0, 1, [c2(0, 0), c2(0, 1)], meta, T0);
    if (a === undefined) {
      throw new Error("decision must have rows");
    }
    // The missing row would be at index 1.
    expectInvalidLog(replay(input(TRI2, [a])), 1, "INCOMPLETE_DECISION");

    const complete = decision(0, 1, [c2(0, 0), c2(0, 1)], meta, T0);
    const [b] = decision(
      1,
      1,
      [c2(1, 0), c2(1, 1)],
      { round: 1, origin: 1, pickNo: 1 },
      T0,
    );
    if (b === undefined) {
      throw new Error("decision must have rows");
    }
    expectInvalidLog(
      replay(input(TRI2, [...complete, b])),
      3,
      "INCOMPLETE_DECISION",
    );
  });

  it("rejects a decision interleaved with another row", () => {
    const [a0, a1] = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    const [b0] = decision(
      1,
      1,
      [c2(1, 0), c2(1, 1)],
      { round: 1, origin: 1, pickNo: 1 },
      T0,
    );
    if (a0 === undefined || a1 === undefined || b0 === undefined) {
      throw new Error("decisions must have two rows");
    }
    // A row of another seat inside the block.
    expectInvalidLog(
      replay(input(TRI2, [a0, b0, a1])),
      1,
      "INCOMPLETE_DECISION",
    );
    // A row of the same seat with another seatPickNo inside the block.
    expectInvalidLog(
      replay(input(TRI2, [a0, { ...a1, seatPickNo: 2 }])),
      1,
      "INCOMPLETE_DECISION",
    );
  });

  it("rejects a card that is not in the head pack", () => {
    // A card of another seat's pack.
    const other = decision(
      0,
      1,
      [c(1, 0)],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, other)), 0, "CARD_NOT_IN_PACK");

    // A card outside the draft.
    const outside = decision(
      0,
      1,
      [9999],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, outside)), 0, "CARD_NOT_IN_PACK");

    // The same card twice in one decision: it left the pack at slot 0.
    const twice = decision(
      0,
      1,
      [c2(0, 0), c2(0, 0)],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI2, twice)), 1, "CARD_NOT_IN_PACK");
  });

  it("rejects a stored round that does not match", () => {
    const rows = decision(
      0,
      1,
      [c(0, 0)],
      { round: 2, origin: 0, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, rows)), 0, "ROUND_MISMATCH");

    const inRoundTwo = [
      ...triRoundOne(),
      ...decision(
        0,
        3,
        [card(TRI, 2, 0, 0)],
        { round: 1, origin: 0, pickNo: 1 },
        T0 + 70,
      ),
    ];
    expectInvalidLog(replay(input(TRI, inRoundTwo)), 6, "ROUND_MISMATCH");
  });

  it("rejects a stored pack origin that does not match", () => {
    const rows = decision(
      0,
      1,
      [c(0, 0)],
      { round: 1, origin: 1, pickNo: 1 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, rows)), 0, "ORIGIN_MISMATCH");

    // Seat 1 takes from seat 0's pack only after its own one.
    const passed = [
      ...first(0),
      ...decision(1, 1, [c(1, 0)], { round: 1, origin: 1, pickNo: 1 }, T0 + 20),
      ...decision(1, 2, [c(0, 1)], { round: 1, origin: 1, pickNo: 2 }, T0 + 30),
    ];
    expectInvalidLog(replay(input(TRI, passed)), 2, "ORIGIN_MISMATCH");
  });

  it("rejects a stored pickNo that does not match", () => {
    const rows = decision(
      0,
      1,
      [c(0, 0)],
      { round: 1, origin: 0, pickNo: 2 },
      T0,
    );
    expectInvalidLog(replay(input(TRI, rows)), 0, "PICK_NO_MISMATCH");

    // Second decision on seat 0's pack: pickNo 2, not 1.
    const passed = [
      ...first(0),
      ...decision(1, 1, [c(1, 0)], { round: 1, origin: 1, pickNo: 1 }, T0 + 20),
      ...decision(1, 2, [c(0, 1)], { round: 1, origin: 0, pickNo: 1 }, T0 + 30),
    ];
    expectInvalidLog(replay(input(TRI, passed)), 2, "PICK_NO_MISMATCH");

    // All rows of a decision share the same pickNo.
    const [a, b] = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0,
    );
    if (a === undefined || b === undefined) {
      throw new Error("decision must have two rows");
    }
    expectInvalidLog(
      replay(input(TRI2, [a, { ...b, pickNo: 2 }])),
      1,
      "PICK_NO_MISMATCH",
    );
  });

  it("propagates the errors of buildPacks", () => {
    const cases: { config: DraftConfig; cardIdxs: number[]; seed: string }[] = [
      {
        config: { players: 3, packsPerPlayer: 2, packSize: 3, picksPerPass: 2 },
        cardIdxs: indices(100),
        seed: SEED,
      },
      {
        config: { players: 0, packsPerPlayer: 2, packSize: 2, picksPerPass: 1 },
        cardIdxs: indices(100),
        seed: SEED,
      },
      { config: TRI, cardIdxs: indices(100), seed: "" },
      {
        config: TRI,
        cardIdxs: [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        seed: SEED,
      },
      { config: TRI, cardIdxs: indices(10), seed: SEED },
    ];
    const expected = [
      { code: "PACK_SIZE_NOT_MULTIPLE", packSize: 3, picksPerPass: 2 },
      { code: "INVALID_CONFIG", field: "players", value: 0 },
      { code: "INVALID_INPUT", field: "seed" },
      { code: "INVALID_INPUT", field: "cardIdxs" },
      { code: "CUBE_TOO_SMALL", required: 12, available: 10, missing: 2 },
    ];

    cases.forEach(({ config, cardIdxs, seed }, i) => {
      const fromBuild = expectErr(buildPacks(config, cardIdxs, seed));
      expect(fromBuild).toEqual(at(expected, i));
      for (const picks of [[], [row({ seatNo: 0, cardIdx: 0 })]]) {
        const result = replay({ config, cardIdxs, seed, startedAt: T0, picks });
        expect(expectErr(result)).toEqual(fromBuild);
      }
    });
  });
});
