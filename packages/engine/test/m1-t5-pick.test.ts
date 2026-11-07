import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPick, replay } from "../src/index";
import type {
  DraftConfig,
  PickRecord,
  PickRequest,
  ReplayInput,
} from "../src/index";
import {
  at,
  cubeFor,
  decision,
  decisionClock,
  expectErr,
  expectOk,
  indices,
  packOf,
  playDraft,
  row,
} from "./helpers/pick-log";

// Acceptance tests for M1-T5 (pick validation).
// Design: "Motore del draft > Pick: procedura del server", D-023, D-030,
// D-033. `applyPick(input, {seatNo, seatPickNo, cardIdxs}, now)` replays the
// log, checks the request, builds the rows to write and replays the log with
// the new rows. Order of the checks (D-033): replay errors, seatNo
// (INVALID_INPUT), DRAFT_DONE, STALE_PICK, NO_PACK, WRONG_PICK_COUNT,
// CARD_NOT_IN_PACK (also for repeated or non-integer cards).
// Rows: seatPickNo = decisions + 1, slot j = cardIdxs[j], round and
// packOriginSeat of the head pack, pickNo = (packSize − head size) / n + 1,
// createdAt = now. Expected states come from `playDraft`, an oracle
// independent of the engine.

const SEED = "m1-t5-seed";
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

function input(config: DraftConfig, picks: readonly PickRecord[]): ReplayInput {
  return {
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    picks,
  };
}

function card(
  config: DraftConfig,
  round: number,
  seat: number,
  position: number,
): number {
  return at(packOf(config, cubeFor(config), SEED, round, seat), position);
}

function request(
  seatNo: number,
  seatPickNo: number,
  cardIdxs: readonly number[],
): PickRequest {
  return { seatNo, seatPickNo, cardIdxs };
}

/** Round-1 card of TRI2: pack of `seat`, position `p`. */
const c2 = (seat: number, p: number) => card(TRI2, 1, seat, p);
/** Round-1 card of TRI: pack of `seat`, position `p`. */
const c1 = (seat: number, p: number) => card(TRI, 1, seat, p);

/** TRI2: seat 2 takes p2[0], p2[1]; p2 goes to the back of seat 0's queue. */
function seatTwoFirst(): PickRecord[] {
  return decision(
    2,
    1,
    [c2(2, 0), c2(2, 1)],
    { round: 1, origin: 2, pickNo: 1 },
    T0 + 10,
  );
}

/** TRI2 played to the end, default choices. */
function finishedTri2(): PickRecord[] {
  const played = playDraft({
    config: TRI2,
    cardIdxs: cubeFor(TRI2),
    seed: SEED,
    startedAt: T0,
  });
  expect(played.expected.status).toBe("done");
  return played.rows;
}

describe("M1-T5 applyPick", () => {
  it("M1-T5-AC1: a valid pick returns the rows to write and the new state", () => {
    // Three decisions of TRI2, checked field by field:
    //  0: s1 takes p1[2], p1[0] (in this slot order) → p1 goes to s2
    //  1: s2 takes p2[1], p2[3]                     → p2 goes to s0
    //  2: s2 takes the rest of p1, p1[3] then p1[1]: origin 1, pick 2
    const p1 = (p: number) => c2(1, p);
    const p2 = (p: number) => c2(2, p);
    const expectedRows: PickRecord[][] = [
      [
        {
          seatNo: 1,
          seatPickNo: 1,
          slot: 0,
          round: 1,
          packOriginSeat: 1,
          pickNo: 1,
          cardIdx: p1(2),
          createdAt: T0 + 100,
        },
        {
          seatNo: 1,
          seatPickNo: 1,
          slot: 1,
          round: 1,
          packOriginSeat: 1,
          pickNo: 1,
          cardIdx: p1(0),
          createdAt: T0 + 100,
        },
      ],
      [
        {
          seatNo: 2,
          seatPickNo: 1,
          slot: 0,
          round: 1,
          packOriginSeat: 2,
          pickNo: 1,
          cardIdx: p2(1),
          createdAt: T0 + 200,
        },
        {
          seatNo: 2,
          seatPickNo: 1,
          slot: 1,
          round: 1,
          packOriginSeat: 2,
          pickNo: 1,
          cardIdx: p2(3),
          createdAt: T0 + 200,
        },
      ],
      [
        {
          seatNo: 2,
          seatPickNo: 2,
          slot: 0,
          round: 1,
          packOriginSeat: 1,
          pickNo: 2,
          cardIdx: p1(3),
          createdAt: T0 + 300,
        },
        {
          seatNo: 2,
          seatPickNo: 2,
          slot: 1,
          round: 1,
          packOriginSeat: 1,
          pickNo: 2,
          cardIdx: p1(1),
          createdAt: T0 + 300,
        },
      ],
    ];
    const requests = [
      request(1, 1, [p1(2), p1(0)]),
      request(2, 1, [p2(1), p2(3)]),
      request(2, 2, [p1(3), p1(1)]),
    ];
    const oracle = playDraft({
      config: TRI2,
      cardIdxs: cubeFor(TRI2),
      seed: SEED,
      startedAt: T0,
      maxDecisions: 3,
      chooseSeat: (_ready, k) => at([1, 2, 2], k),
      chooseCards: (_cards, _n, k) =>
        at(
          [
            [2, 0],
            [1, 3],
            [1, 0],
          ],
          k,
        ),
      clock: (i) => T0 + 100 * (Math.floor(i / 2) + 1),
    });

    let log: PickRecord[] = [];
    requests.forEach((req, k) => {
      const logBefore = [...log];
      const now = T0 + 100 * (k + 1);
      const outcome = expectOk(applyPick(input(TRI2, log), req, now));

      expect(outcome.rows).toEqual(at(expectedRows, k));
      expect(outcome.state).toEqual(at(oracle.snapshots, k + 1));
      expect(log).toEqual(logBefore);
      log = [...log, ...outcome.rows];
    });
    expect(log).toEqual(oracle.rows);
  });

  it("M1-T5-AC1: a valid pick returns the rows to write and the new state (property)", () => {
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
        return fc.record({
          config: fc.constant(config),
          extra: fc.integer({ min: 0, max: 10 }),
          seed: fc.string({ minLength: 1 }),
          startedAt: fc.integer({ min: 0, max: 2_000_000_000_000 }),
          seatChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
          cardChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
          gaps: fc.array(fc.nat({ max: 999 }), { minLength: 1, maxLength: 32 }),
        });
      });

    fc.assert(
      fc.property(caseArb, (c) => {
        const n = c.config.picksPerPass;
        const required =
          c.config.players * c.config.packsPerPlayer * c.config.packSize;
        const cube = indices(required + c.extra).map((i) => i * 2 + 1);
        const played = playDraft({
          config: c.config,
          cardIdxs: cube,
          seed: c.seed,
          startedAt: c.startedAt,
          chooseSeat: (ready, k) =>
            at(
              ready,
              at(c.seatChoices, k % c.seatChoices.length) % ready.length,
            ),
          chooseCards: (cards, count, k) => {
            const free = indices(cards.length);
            const positions: number[] = [];
            for (let j = 0; j < count; j += 1) {
              const choice = at(
                c.cardChoices,
                (k * 3 + j) % c.cardChoices.length,
              );
              positions.push(...free.splice(choice % free.length, 1));
            }
            return positions;
          },
          clock: decisionClock(c.startedAt, n, c.gaps),
        });
        const total = played.snapshots.length - 1;
        const base = {
          config: c.config,
          cardIdxs: cube,
          seed: c.seed,
          startedAt: c.startedAt,
        };

        for (let k = 0; k < total; k += 1) {
          const log = played.rows.slice(0, k * n);
          const next = played.rows.slice(k * n, (k + 1) * n);
          const first = at(next, 0);
          const outcome = expectOk(
            applyPick(
              { ...base, picks: log },
              request(
                first.seatNo,
                first.seatPickNo,
                next.map((r) => r.cardIdx),
              ),
              first.createdAt,
            ),
          );

          expect(outcome.rows).toEqual(next);
          expect(outcome.state).toEqual(at(played.snapshots, k + 1));
          const replayed = replay({
            ...base,
            picks: [...log, ...outcome.rows],
          });
          expect(expectOk(replayed)).toEqual(outcome.state);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("M1-T5-AC2: a seat without a head pack gets NO_PACK", () => {
    // Waiting seat: s0 passed p0 to s1 and nothing came from s2 yet.
    const s0First = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 10,
    );
    expect(
      expectErr(
        applyPick(
          input(TRI2, s0First),
          request(0, 2, [c2(1, 0), c2(1, 1)]),
          T0,
        ),
      ),
    ).toEqual({ code: "NO_PACK" });

    // Seat at the barrier: s0 finished round 1 (2 of 2 picks) while s1 and
    // s2 still hold cards. Its round-2 pack is not there yet.
    const s0Done = [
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
    ];
    const atBarrier = input(TRI, s0Done);
    expect(expectOk(replay(atBarrier)).round).toBe(1);
    for (const cardIdxs of [[card(TRI, 2, 0, 0)], [c1(1, 0)]]) {
      expect(
        expectErr(applyPick(atBarrier, request(0, 3, cardIdxs), T0 + 40)),
      ).toEqual({ code: "NO_PACK" });
    }
  });

  it("M1-T5-AC3: a card not in the head pack gets CARD_NOT_IN_PACK", () => {
    const empty = input(TRI2, []);
    const notInPack = (
      log: ReplayInput,
      req: PickRequest,
      cardIdx: number,
    ): void => {
      expect(expectErr(applyPick(log, req, T0 + 50))).toEqual({
        code: "CARD_NOT_IN_PACK",
        cardIdx,
      });
    };

    // A card of another seat's pack.
    notInPack(empty, request(0, 1, [c2(0, 0), c2(1, 0)]), c2(1, 0));
    notInPack(empty, request(0, 1, [c2(1, 0), c2(0, 0)]), c2(1, 0));
    // A card that is not in the cube at all.
    notInPack(empty, request(0, 1, [c2(0, 0), 9999]), 9999);
    // The same card twice (n = 2).
    notInPack(empty, request(0, 1, [c2(0, 0), c2(0, 0)]), c2(0, 0));
    // A non-integer card index.
    notInPack(empty, request(0, 1, [c2(0, 0), 0.5]), 0.5);

    // s2 took p2[0], p2[1] and passed p2 to s0: queue of s0 is [p0, p2].
    const twoQueued = input(TRI2, seatTwoFirst());
    // A card of the second queued pack, not of the head.
    notInPack(twoQueued, request(0, 1, [c2(0, 0), c2(2, 2)]), c2(2, 2));

    // s0 then takes p0[0], p0[1]: the head is p2 with p2[2], p2[3] left.
    const s0Took = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 20,
    );
    const headIsP2 = input(TRI2, [...seatTwoFirst(), ...s0Took]);
    // A card already taken from the head pack by s2.
    notInPack(headIsP2, request(0, 2, [c2(2, 2), c2(2, 0)]), c2(2, 0));
    // A card the seat itself already took from its previous pack.
    notInPack(headIsP2, request(0, 2, [c2(0, 1), c2(2, 3)]), c2(0, 1));
  });

  it("M1-T5-AC4: a card count different from picksPerPass gets WRONG_PICK_COUNT", () => {
    const pickTwo = input(TRI2, []);
    expect(
      expectErr(applyPick(pickTwo, request(0, 1, [c2(0, 0)]), T0)),
    ).toEqual({ code: "WRONG_PICK_COUNT", expected: 2, received: 1 });
    expect(
      expectErr(
        applyPick(pickTwo, request(0, 1, [c2(0, 0), c2(0, 1), c2(0, 2)]), T0),
      ),
    ).toEqual({ code: "WRONG_PICK_COUNT", expected: 2, received: 3 });

    const pickOne = input(TRI, []);
    expect(expectErr(applyPick(pickOne, request(0, 1, []), T0))).toEqual({
      code: "WRONG_PICK_COUNT",
      expected: 1,
      received: 0,
    });
    expect(
      expectErr(applyPick(pickOne, request(0, 1, [c1(0, 0), c1(0, 1)]), T0)),
    ).toEqual({ code: "WRONG_PICK_COUNT", expected: 1, received: 2 });
  });

  it("M1-T5-AC5: a seatPickNo different from expected gets STALE_PICK", () => {
    // s0 has made 1 decision and holds p2: the expected seatPickNo is 2.
    const s0Took = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 20,
    );
    const log = input(TRI2, [...seatTwoFirst(), ...s0Took]);
    const cards = [c2(2, 2), c2(2, 3)];
    expectOk(applyPick(log, request(0, 2, cards), T0 + 30));
    for (const seatPickNo of [1, 3, 0, 1.5]) {
      expect(
        expectErr(applyPick(log, request(0, seatPickNo, cards), T0 + 30)),
      ).toEqual({ code: "STALE_PICK", expected: 2 });
    }
  });

  it("M1-T5-AC5: a double tap gets STALE_PICK, not NO_PACK or CARD_NOT_IN_PACK", () => {
    // s0 alone: after its pick it has no pack, so the repeat would be NO_PACK.
    const tap = request(0, 1, [c2(0, 0), c2(0, 1)]);
    const first = expectOk(applyPick(input(TRI2, []), tap, T0 + 10));
    expect(expectErr(applyPick(input(TRI2, first.rows), tap, T0 + 11))).toEqual(
      { code: "STALE_PICK", expected: 2 },
    );

    // s0 with p2 queued: the repeat would be CARD_NOT_IN_PACK on p2.
    const queued = seatTwoFirst();
    const second = expectOk(applyPick(input(TRI2, queued), tap, T0 + 20));
    const after = input(TRI2, [...queued, ...second.rows]);
    expect(expectErr(applyPick(after, tap, T0 + 21))).toEqual({
      code: "STALE_PICK",
      expected: 2,
    });
  });

  it("M1-T5-AC6: a pick on a done draft gets DRAFT_DONE", () => {
    const done = input(TRI2, finishedTri2());
    // Each seat made packsPerPlayer × packSize / n = 4 decisions.
    for (const seatNo of [0, 1, 2]) {
      for (const req of [
        request(seatNo, 5, [c2(0, 0), c2(0, 1)]),
        request(seatNo, 1, [c2(0, 0), c2(0, 1)]),
        request(seatNo, 5, []),
      ]) {
        expect(expectErr(applyPick(done, req, T0 + 99_000))).toEqual({
          code: "DRAFT_DONE",
        });
      }
    }
  });
});

describe("M1-T5 applyPick: order of the checks (D-033)", () => {
  it("rejects a seatNo outside 0..players-1 with INVALID_INPUT", () => {
    for (const seatNo of [3, -1, 0.5, Number.NaN]) {
      expect(
        expectErr(
          applyPick(
            input(TRI2, []),
            request(seatNo, 1, [c2(0, 0), c2(0, 1)]),
            T0,
          ),
        ),
      ).toEqual({ code: "INVALID_INPUT", field: "seatNo" });
    }
  });

  it("checks seatNo before DRAFT_DONE", () => {
    const done = input(TRI2, finishedTri2());
    expect(
      expectErr(applyPick(done, request(3, 5, [c2(0, 0), c2(0, 1)]), T0)),
    ).toEqual({ code: "INVALID_INPUT", field: "seatNo" });
  });

  it("checks STALE_PICK before NO_PACK, WRONG_PICK_COUNT and CARD_NOT_IN_PACK", () => {
    // s1 has no decision yet: expected seatPickNo 1.
    const empty = input(TRI2, []);
    for (const cardIdxs of [[], [9999, 9999], [c2(0, 0)]]) {
      expect(expectErr(applyPick(empty, request(1, 2, cardIdxs), T0))).toEqual({
        code: "STALE_PICK",
        expected: 1,
      });
    }
    // s0 waiting with no pack and a stale seatPickNo.
    const s0First = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 10,
    );
    expect(
      expectErr(applyPick(input(TRI2, s0First), request(0, 1, []), T0)),
    ).toEqual({ code: "STALE_PICK", expected: 2 });
  });

  it("checks NO_PACK before WRONG_PICK_COUNT and CARD_NOT_IN_PACK", () => {
    const s0First = decision(
      0,
      1,
      [c2(0, 0), c2(0, 1)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 10,
    );
    for (const cardIdxs of [[], [9999], [9999, 9999], [c2(0, 2), c2(0, 3)]]) {
      expect(
        expectErr(applyPick(input(TRI2, s0First), request(0, 2, cardIdxs), T0)),
      ).toEqual({ code: "NO_PACK" });
    }
  });

  it("checks WRONG_PICK_COUNT before CARD_NOT_IN_PACK", () => {
    const empty = input(TRI2, []);
    expect(expectErr(applyPick(empty, request(0, 1, [9999]), T0))).toEqual({
      code: "WRONG_PICK_COUNT",
      expected: 2,
      received: 1,
    });
    expect(
      expectErr(
        applyPick(empty, request(0, 1, [c2(0, 0), c2(0, 0), c2(0, 0)]), T0),
      ),
    ).toEqual({ code: "WRONG_PICK_COUNT", expected: 2, received: 3 });
  });

  it("propagates the errors of replay before checking the request", () => {
    // A log whose first row takes a card of another pack.
    const badLog = input(TRI, [row({ seatNo: 0, cardIdx: c1(1, 0) })]);
    const replayError = expectErr(replay(badLog));
    expect(replayError).toEqual({
      code: "INVALID_LOG",
      index: 0,
      reason: "CARD_NOT_IN_PACK",
    });
    for (const req of [request(0, 2, [c1(1, 0)]), request(99, 1, [])]) {
      expect(expectErr(applyPick(badLog, req, T0))).toEqual(replayError);
    }

    // A cube too small for the configuration (error of buildPacks).
    const small: ReplayInput = { ...input(TRI, []), cardIdxs: indices(10) };
    expect(expectErr(applyPick(small, request(0, 1, [0]), T0))).toEqual({
      code: "CUBE_TOO_SMALL",
      required: 12,
      available: 10,
      missing: 2,
    });
  });
});
