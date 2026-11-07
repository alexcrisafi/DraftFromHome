import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPick, notifications, replay } from "../src/index";
import type {
  DraftConfig,
  DraftEvent,
  DraftState,
  PickRecord,
  ReplayInput,
} from "../src/index";
import { at, cubeFor, expectOk, indices, playDraft } from "./helpers/pick-log";

// Acceptance tests for M1-T7 (events to notify).
// Design: "Integrazione Discord > Messaggi nel canale"; "Motore del draft >
// Pick: procedura del server", steps 6 and 7; D-030, D-033.
// `notifications(prev, next)` is a pure diff of two states:
// - next is done and prev was running → [DRAFT_DONE] only;
// - else next.round > prev.round → [ROUND_STARTED{round, seats 0..P-1}] only
//   (one channel message mentions everyone, so no YOUR_TURN);
// - else one YOUR_TURN per seat whose queue goes from empty to non-empty,
//   ascending seatNo.
// prev/next pairs come from `applyPick` (the server flow) or, in the
// property, from `playDraft` snapshots (an oracle independent of the engine).

const SEED = "m1-t7-seed";
const T0 = 1_762_600_000_000;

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

/** 3 players, 2 packs of 3 cards, pick 1: a pack passes twice. */
const TRI3: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
};

/** 4 players, 3 packs of 2 cards, pick 1. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 3,
  packSize: 2,
  picksPerPass: 1,
};

/** 4 players, a single pack of 3 cards: round 1 is the last round. */
const SINGLE: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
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

interface Step {
  readonly seatNo: number;
  readonly prev: DraftState;
  readonly next: DraftState;
  readonly picks: readonly PickRecord[];
}

/**
 * Seat `seatNo` takes the first n cards of its head pack through `applyPick`,
 * as the server does: prev is the replayed log, next the outcome's state.
 */
function step(
  config: DraftConfig,
  picks: readonly PickRecord[],
  seatNo: number,
): Step {
  const base = input(config, picks);
  const prev = expectOk(replay(base));
  const seat = at(prev.seats, seatNo);
  const head = at(seat.queue, 0);
  const outcome = expectOk(
    applyPick(
      base,
      {
        seatNo,
        seatPickNo: seat.decisions + 1,
        cardIdxs: head.cards.slice(0, config.picksPerPass),
      },
      T0 + 1000 * (picks.length + 1),
    ),
  );
  return {
    seatNo,
    prev,
    next: outcome.state,
    picks: [...picks, ...outcome.rows],
  };
}

/** Plays the seats in `order`, one decision each, from the log `from`. */
function play(
  config: DraftConfig,
  order: readonly number[],
  from: readonly PickRecord[] = [],
): Step[] {
  const steps: Step[] = [];
  let picks = from;
  for (const seatNo of order) {
    const s = step(config, picks, seatNo);
    steps.push(s);
    picks = s.picks;
  }
  return steps;
}

/** Log of the first `decisions` decisions, default choices of `playDraft`. */
function logOf(config: DraftConfig, decisions: number): PickRecord[] {
  const played = playDraft({
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    maxDecisions: decisions,
  });
  expect(played.rows).toHaveLength(decisions * config.picksPerPass);
  return played.rows;
}

/** Decisions in one round: players × packSize / picksPerPass. */
function decisionsPerRound(config: DraftConfig): number {
  return (config.players * config.packSize) / config.picksPerPass;
}

/** The only seat with a pack in `state`. */
function onlyReadySeat(state: DraftState): number {
  const ready = state.seats.flatMap((seat, s) =>
    seat.queue.length > 0 ? [s] : [],
  );
  expect(ready).toHaveLength(1);
  return at(ready, 0);
}

/** The decision that ends round `round`, played through `applyPick`. */
function lastPickOfRound(config: DraftConfig, round: number): Step {
  const before = logOf(config, round * decisionsPerRound(config) - 1);
  const prev = expectOk(replay(input(config, before)));
  expect(prev.round).toBe(round);
  return step(config, before, onlyReadySeat(prev));
}

const queueLength = (state: DraftState, seatNo: number) =>
  at(state.seats, seatNo).queue.length;

const yourTurn = (seatNo: number): DraftEvent => ({
  type: "YOUR_TURN",
  seatNo,
});

/** Log at the start of round 2: round 1 played to the barrier. */
function roundTwo(config: DraftConfig): PickRecord[] {
  const rows = logOf(config, decisionsPerRound(config));
  const state = expectOk(replay(input(config, rows)));
  expect(state.round).toBe(2);
  state.seats.forEach((seat, s) => {
    expect(seat.queue.map((pack) => [pack.round, pack.originSeat])).toEqual([
      [2, s],
    ]);
  });
  return rows;
}

describe("M1-T7 notifications", () => {
  it("M1-T7-AC1: YOUR_TURN for the neighbour only when its queue goes from empty to non-empty", () => {
    for (const config of [TRI, TRI2]) {
      // Odd round, seat + 1. s1 passes to s2 (which holds p2), so s1 is
      // empty; then s0 passes p0 to s1.
      const [first, second] = play(config, [1, 0]);
      if (first === undefined || second === undefined) {
        throw new Error("missing step");
      }
      expect(queueLength(second.prev, 1)).toBe(0);
      expect(queueLength(second.next, 1)).toBe(1);
      expect(notifications(second.prev, second.next)).toEqual([yourTurn(1)]);

      // Wrap-around in an odd round: seat P−1 passes to seat 0.
      const [, wrap] = play(config, [0, 2]);
      if (wrap === undefined) {
        throw new Error("missing step");
      }
      expect(queueLength(wrap.prev, 0)).toBe(0);
      expect(notifications(wrap.prev, wrap.next)).toEqual([yourTurn(0)]);
    }
  });

  it("M1-T7-AC1: in an even round the neighbour is seat − 1", () => {
    for (const config of [TRI, TRI2]) {
      const start = roundTwo(config);

      // s1 passes to s0 (which holds its pack), then s2 passes to the empty s1.
      const [, toOne] = play(config, [1, 2], start);
      if (toOne === undefined) {
        throw new Error("missing step");
      }
      expect(toOne.prev.round).toBe(2);
      expect(queueLength(toOne.prev, 1)).toBe(0);
      expect(notifications(toOne.prev, toOne.next)).toEqual([yourTurn(1)]);

      // Wrap-around in an even round: seat 0 passes to seat P−1.
      const [, toLast] = play(config, [2, 0], start);
      if (toLast === undefined) {
        throw new Error("missing step");
      }
      expect(queueLength(toLast.prev, 2)).toBe(0);
      expect(notifications(toLast.prev, toLast.next)).toEqual([yourTurn(2)]);
    }
  });

  it("M1-T7-AC1: the picking seat itself gets no YOUR_TURN", () => {
    // s1 gets p0 from s0 and still holds p1: after its pick it keeps p0.
    const steps = play(TRI3, [0, 1]);
    const last = at(steps, 1);
    expect(queueLength(last.prev, 1)).toBe(2);
    expect(queueLength(last.next, 1)).toBe(1);
    expect(notifications(last.prev, last.next)).toEqual([]);
  });

  it("M1-T7-AC2: ROUND_STARTED with all seats when a new round starts", () => {
    const cases: [DraftConfig, number][] = [
      [TRI, 1],
      [TRI2, 1],
      [QUAD, 1],
      [QUAD, 2],
    ];
    for (const [config, round] of cases) {
      const last = lastPickOfRound(config, round);
      expect(last.next.round).toBe(round + 1);
      expect(last.next.status).toBe("running");
      // Some queues go from empty to non-empty, but the round message
      // mentions everyone: no YOUR_TURN in the list.
      const filled = indices(config.players).filter(
        (s) => queueLength(last.prev, s) === 0 && queueLength(last.next, s) > 0,
      );
      expect(filled.length).toBeGreaterThan(0);
      expect(notifications(last.prev, last.next)).toEqual([
        {
          type: "ROUND_STARTED",
          round: round + 1,
          seats: indices(config.players),
        },
      ]);
    }
  });

  it("M1-T7-AC3: DRAFT_DONE after the last pick", () => {
    for (const config of [TRI, TRI2, QUAD, SINGLE]) {
      const last = lastPickOfRound(config, config.packsPerPlayer);
      expect(last.prev.status).toBe("running");
      expect(last.next.status).toBe("done");
      expect(notifications(last.prev, last.next)).toEqual([
        { type: "DRAFT_DONE" },
      ]);
    }
  });

  it("M1-T7-AC4: no YOUR_TURN if the neighbour's queue was already non-empty", () => {
    // Odd round, from the start: s0 passes p0 to s1, which holds p1.
    const [fromStart] = play(TRI, [0]);
    if (fromStart === undefined) {
      throw new Error("missing step");
    }
    expect(queueLength(fromStart.prev, 1)).toBe(1);
    expect(queueLength(fromStart.next, 1)).toBe(2);
    expect(notifications(fromStart.prev, fromStart.next)).toEqual([]);

    // Neighbour with two packs: s1 → s2 ([p2, p1]); s0 → s1 (YOUR_TURN);
    // s1 passes p0 again, to s2 which already holds two packs.
    const steps = play(TRI3, [1, 0, 1]);
    expect(notifications(at(steps, 0).prev, at(steps, 0).next)).toEqual([]);
    expect(notifications(at(steps, 1).prev, at(steps, 1).next)).toEqual([
      yourTurn(1),
    ]);
    const third = at(steps, 2);
    expect(queueLength(third.prev, 2)).toBe(2);
    expect(queueLength(third.next, 2)).toBe(3);
    expect(notifications(third.prev, third.next)).toEqual([]);

    // Even round: s1 passes to s0, which holds its round-2 pack.
    const [even] = play(TRI, [1], roundTwo(TRI));
    if (even === undefined) {
      throw new Error("missing step");
    }
    expect(queueLength(even.prev, 0)).toBe(1);
    expect(notifications(even.prev, even.next)).toEqual([]);
  });

  it("M1-T7-AC1: events of every pick of random drafts follow the reference rule (property)", () => {
    fc.assert(
      fc.property(draftArb(), (c) => {
        const played = playRandom(c);
        const { config, rows, snapshots } = played;
        const n = config.picksPerPass;
        let roundsStarted = 0;
        let done = 0;
        for (let k = 0; k + 1 < snapshots.length; k += 1) {
          const prev = at(snapshots, k);
          const next = at(snapshots, k + 1);
          const events = notifications(prev, next);
          expect(events).toEqual(reference(prev, next));

          // YOUR_TURN only for the neighbour of the picking seat, in the
          // direction of the round of the pick.
          const picker = at(rows, k * n).seatNo;
          const { players } = config;
          const neighbour =
            prev.round % 2 === 1
              ? (picker + 1) % players
              : (picker - 1 + players) % players;
          for (const event of events) {
            if (event.type === "YOUR_TURN") {
              expect(event.seatNo).toBe(neighbour);
              // The picker held a pack, so its queue was not empty. With one
              // player the neighbour is the picker itself: never notified.
              expect(event.seatNo).not.toBe(picker);
            } else if (event.type === "ROUND_STARTED") {
              roundsStarted += 1;
            } else {
              done += 1;
            }
          }
          expect(events.length).toBeLessThanOrEqual(1);
        }
        expect(roundsStarted).toBe(config.packsPerPlayer - 1);
        expect(done).toBe(1);
      }),
    );
  });

  it("identical states give no events", () => {
    const states = [
      expectOk(replay(input(TRI, []))),
      expectOk(replay(input(TRI, logOf(TRI, 2)))),
      expectOk(replay(input(TRI, roundTwo(TRI)))),
      expectOk(replay(input(TRI, logOf(TRI, 2 * decisionsPerRound(TRI))))),
    ];
    expect(at(states, 3).status).toBe("done");
    for (const state of states) {
      expect(notifications(state, state)).toEqual([]);
      expect(notifications(state, clone(state))).toEqual([]);
    }
  });

  it("a pick that empties a pack before the barrier gives no events", () => {
    // TRI: s1 → s2, s0 → s1, then s1 takes the last card of p0 (dropped).
    const steps = play(TRI, [1, 0, 1]);
    const third = at(steps, 2);
    expect(third.next.round).toBe(1);
    expect(notifications(third.prev, third.next)).toEqual([]);
  });

  it("notifications does not mutate its inputs", () => {
    const last = lastPickOfRound(TRI, 1);
    const prevCopy = clone(last.prev);
    const nextCopy = clone(last.next);
    notifications(last.prev, last.next);
    expect(last.prev).toEqual(prevCopy);
    expect(last.next).toEqual(nextCopy);
  });
});

/** Reference rule, computed from queue lengths, round and status only. */
function reference(prev: DraftState, next: DraftState): DraftEvent[] {
  if (prev.status === "running" && next.status === "done") {
    return [{ type: "DRAFT_DONE" }];
  }
  if (next.round > prev.round) {
    return [
      {
        type: "ROUND_STARTED",
        round: next.round,
        seats: indices(next.config.players),
      },
    ];
  }
  return indices(next.config.players)
    .filter((s) => queueLength(prev, s) === 0 && queueLength(next, s) > 0)
    .map(yourTurn);
}

// Random drafts for the property test, same shape as M1-T6 (players from 1).
function draftArb() {
  return fc
    .record({
      players: fc.integer({ min: 1, max: 5 }),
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

/** A whole random draft, with its rows and the state after each decision. */
function playRandom(c: DraftCase) {
  const played = playDraft({
    config: c.config,
    cardIdxs: cubeFor(c.config),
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
  expect(played.expected.status).toBe("done");
  return { config: c.config, rows: played.rows, snapshots: played.snapshots };
}

/** Deep copy of a state (plain JSON-safe data, D-030). */
function clone(state: DraftState): DraftState {
  return JSON.parse(JSON.stringify(state)) as DraftState;
}
