import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRng, replay, seatProgress, tableView } from "../src/index";
import type {
  DraftConfig,
  DraftState,
  PickRecord,
  ReplayInput,
  Rng,
} from "../src/index";
import { at, cubeFor, decision, expectErr, expectOk } from "./helpers/pick-log";

// Acceptance tests for M10-T1, engine side (D-052, DEV-011, A-039): the home
// shows the state of a running draft from the pick counts only, without a
// replay of the cards.
//
// Contract of the new pure function (exported from packages/engine):
//
//   seatProgress(
//     config: DraftConfig,
//     packs: readonly { round: number; originSeat: number; decisions: number }[],
//     seatNo: number,
//   ): EngineResult<{
//     status: "running" | "done";
//     round: number;
//     queueLength: number;
//     nextFrom: number | null;
//   }>
//
// - `packs` holds the decisions taken from pack (round, originSeat), in any
//   order; a missing pack counts 0 decisions. D = packSize / picksPerPass.
// - round: the first round with an open pack (decisions < D); with none the
//   draft is done and round is packsPerPlayer.
// - Pack (r, o) with k decisions sits at seat (o + dir·k) mod players, dir +1
//   in odd rounds, −1 in even rounds. queueLength: open packs of the current
//   round at the seat (0 when done).
// - nextFrom, only with an empty queue (else null): among the open packs of
//   the round, dist = ((seat − pos)·dir) mod players; a pack reaches the seat
//   when 1 ≤ dist ≤ D − k − 1. The holder seat of the reaching pack with the
//   smallest dist, or null.
// - Errors: the config errors of validateConfig (INVALID_CONFIG, ...) and
//   {code: "INVALID_INPUT", field: "seatNo"} for a seat outside
//   0..players − 1.

const RUNS = 300;

type PackCount = { round: number; originSeat: number; decisions: number };

type Progress = {
  status: "running" | "done";
  round: number;
  queueLength: number;
  nextFrom: number | null;
};

/** AC1 ranges of M1-T8: 2–8 players, 1–4 packs, picks 1–3, size 5–15. */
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
});

/** `count` distinct random cards of `items`. */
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

/** Decisions per pack, from the log: one slot-0 row per decision. */
function packCounts(log: readonly PickRecord[]): PackCount[] {
  const counts = new Map<string, PackCount>();
  for (const row of log) {
    if (row.slot !== 0) {
      continue;
    }
    const key = `${String(row.round)}:${String(row.packOriginSeat)}`;
    const entry = counts.get(key) ?? {
      round: row.round,
      originSeat: row.packOriginSeat,
      decisions: 0,
    };
    entry.decisions += 1;
    counts.set(key, entry);
  }
  return [...counts.values()];
}

/** Every (round, origin) of the draft, with 0 for the packs not in `counts`. */
function withZeros(config: DraftConfig, counts: readonly PackCount[]) {
  const all: PackCount[] = [];
  for (let round = 1; round <= config.packsPerPlayer; round += 1) {
    for (let originSeat = 0; originSeat < config.players; originSeat += 1) {
      const found = counts.find(
        (c) => c.round === round && c.originSeat === originSeat,
      );
      all.push({ round, originSeat, decisions: found?.decisions ?? 0 });
    }
  }
  return all;
}

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = rng.nextInt(i + 1);
    const a = at(copy, i);
    copy[i] = at(copy, j);
    copy[j] = a;
  }
  return copy;
}

/**
 * Expected progress of `seatNo`, read from the replayed state: status, round
 * and queue length from tableView; nextFrom from the packs in the queues
 * (holder seat and cards left), per A-039.
 */
function expectedProgress(state: DraftState, seatNo: number): Progress {
  const table = tableView(state);
  const seat = at(table.seats, seatNo);
  const { players, packSize, picksPerPass } = state.config;
  let nextFrom: number | null = null;
  if (state.status === "running" && seat.queueLength === 0) {
    let best = Number.POSITIVE_INFINITY;
    state.seats.forEach((holder, holderNo) => {
      for (const pack of holder.queue) {
        const left = pack.cards.length / picksPerPass;
        const k = packSize / picksPerPass - left;
        const dist =
          ((((seatNo - holderNo) * table.direction) % players) + players) %
          players;
        const D = packSize / picksPerPass;
        if (dist >= 1 && dist <= D - k - 1 && dist < best) {
          best = dist;
          nextFrom = holderNo;
        }
      }
    });
  }
  return {
    status: table.status,
    round: table.round,
    queueLength: seat.queueLength,
    nextFrom,
  };
}

/**
 * Plays a whole draft with `replay`: at each step a random lit seat takes
 * picksPerPass random cards of its head pack. After each decision (and at
 * the start) `check` gets the log and the replayed state.
 */
function playChecking(
  config: DraftConfig,
  seed: string,
  rng: Rng,
  check: (log: readonly PickRecord[], state: DraftState) => void,
): void {
  const cardIdxs = cubeFor(config);
  const startedAt = 1_700_000_000_000;
  const input = (picks: readonly PickRecord[]): ReplayInput => ({
    config,
    cardIdxs,
    seed,
    startedAt,
    picks,
  });
  let log: PickRecord[] = [];
  let state = expectOk(replay(input(log)));
  check(log, state);
  const total =
    (config.players * config.packsPerPlayer * config.packSize) /
    config.picksPerPass;
  for (let k = 0; state.status === "running"; k += 1) {
    if (k >= total) {
      throw new Error("draft still running after every decision");
    }
    const lit = state.seats.flatMap((s, i) => (s.queue.length > 0 ? [i] : []));
    const seatNo = at(lit, rng.nextInt(lit.length));
    const seat = at(state.seats, seatNo);
    const head = at(seat.queue, 0);
    const cards = sample(head.cards, config.picksPerPass, rng);
    const pickNo =
      (config.packSize - head.cards.length) / config.picksPerPass + 1;
    log = [
      ...log,
      ...decision(
        seatNo,
        seat.decisions + 1,
        cards,
        { round: head.round, origin: head.originSeat, pickNo },
        startedAt + 1000 * (k + 1),
      ),
    ];
    state = expectOk(replay(input(log)));
    check(log, state);
  }
}

/** 4 players, 2 packs of 3, pick 1: D = 3. */
const C4: DraftConfig = {
  players: 4,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
};

function full(config: DraftConfig, round: number): PackCount[] {
  const D = config.packSize / config.picksPerPass;
  return Array.from({ length: config.players }, (_, originSeat) => ({
    round,
    originSeat,
    decisions: D,
  }));
}

describe("M10-T1 seatProgress", () => {
  it("M10-T1-AC6: seatProgress matches replay + tableView on random drafts", () => {
    fc.assert(
      fc.property(caseArb, ({ config, seed, choiceSeed }) => {
        const rng = createRng(choiceSeed, "m10-t1-choices");
        playChecking(config, seed, rng, (log, state) => {
          const counts = packCounts(log);
          const zeros = shuffled(withZeros(config, counts), rng);
          for (let seatNo = 0; seatNo < config.players; seatNo += 1) {
            const expected = expectedProgress(state, seatNo);
            const fromCounts = expectOk(
              seatProgress(config, shuffled(counts, rng), seatNo),
            );
            expect(fromCounts).toStrictEqual(expected);
            // Explicit zero entries give the same answer as missing packs.
            expect(expectOk(seatProgress(config, zeros, seatNo))).toStrictEqual(
              expected,
            );
          }
        });
      }),
      { numRuns: RUNS },
    );
  }, 180_000);

  it("M10-T1-AC6: at the start every seat has its own pack and no nextFrom", () => {
    for (let seatNo = 0; seatNo < C4.players; seatNo += 1) {
      expect(expectOk(seatProgress(C4, [], seatNo))).toStrictEqual({
        status: "running",
        round: 1,
        queueLength: 1,
        nextFrom: null,
      });
    }
  });

  it("M10-T1-AC6: an empty queue waits for the nearest pack that still reaches the seat (odd round)", () => {
    // Seat 0 took its own pack, seat 3 took its own, seat 0 took pack 3:
    // p0 k1 and p3 k2 at seat 1, p1 at seat 1, p2 at seat 2, seat 3 empty.
    const packs = [
      { round: 1, originSeat: 0, decisions: 1 },
      { round: 1, originSeat: 3, decisions: 2 },
    ];
    expect(expectOk(seatProgress(C4, packs, 0))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 0,
      nextFrom: 2,
    });
    expect(expectOk(seatProgress(C4, packs, 1))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 3,
      nextFrom: null,
    });
    expect(expectOk(seatProgress(C4, packs, 3))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 0,
      nextFrom: 2,
    });
  });

  it("M10-T1-AC6: a nearer pack that empties before the seat is skipped", () => {
    // p1 k2 at seat 3 (one decision left: it never reaches seat 0), p2 k0
    // at seat 2 (reaches seat 0 at its third decision).
    const packs = [
      { round: 1, originSeat: 0, decisions: 1 },
      { round: 1, originSeat: 1, decisions: 2 },
      { round: 1, originSeat: 3, decisions: 3 },
    ];
    expect(expectOk(seatProgress(C4, packs, 0))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 0,
      nextFrom: 2,
    });
  });

  it("M10-T1-AC6: nextFrom is null when no pack of the round can reach the seat", () => {
    // Seat 0 made its 3 decisions of round 1; p0 k1, p1 k0, p3 k2 are all
    // at seat 1 and empty before seat 0.
    const packs = [
      { round: 1, originSeat: 0, decisions: 1 },
      { round: 1, originSeat: 3, decisions: 2 },
      { round: 1, originSeat: 2, decisions: 3 },
    ];
    expect(expectOk(seatProgress(C4, packs, 0))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 0,
      nextFrom: null,
    });
  });

  it("M10-T1-AC6: in even rounds packs move to seat − 1", () => {
    const packs = [...full(C4, 1), { round: 2, originSeat: 0, decisions: 1 }];
    expect(expectOk(seatProgress(C4, packs, 0))).toStrictEqual({
      status: "running",
      round: 2,
      queueLength: 0,
      nextFrom: 1,
    });
    expect(expectOk(seatProgress(C4, packs, 3))).toStrictEqual({
      status: "running",
      round: 2,
      queueLength: 2,
      nextFrom: null,
    });
  });

  it("M10-T1-AC6: with picksPerPass 2, D is packSize / picksPerPass", () => {
    const config: DraftConfig = {
      players: 3,
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    };
    const packs = [{ round: 1, originSeat: 0, decisions: 1 }];
    expect(expectOk(seatProgress(config, packs, 0))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 0,
      nextFrom: 2,
    });
    expect(expectOk(seatProgress(config, packs, 1))).toStrictEqual({
      status: "running",
      round: 1,
      queueLength: 2,
      nextFrom: null,
    });
  });

  it("M10-T1-AC6: a draft with every pack empty is done at the last round", () => {
    const packs = [...full(C4, 1), ...full(C4, 2)];
    for (let seatNo = 0; seatNo < C4.players; seatNo += 1) {
      expect(expectOk(seatProgress(C4, packs, seatNo))).toStrictEqual({
        status: "done",
        round: 2,
        queueLength: 0,
        nextFrom: null,
      });
    }
  });

  it("M10-T1-AC6: invalid config and seat are engine errors", () => {
    expect(expectErr(seatProgress({ ...C4, players: 0 }, [], 0))).toStrictEqual(
      { code: "INVALID_CONFIG", field: "players", value: 0 },
    );
    expect(
      expectErr(seatProgress({ ...C4, packSize: 5, picksPerPass: 2 }, [], 0)),
    ).toStrictEqual({
      code: "PACK_SIZE_NOT_MULTIPLE",
      packSize: 5,
      picksPerPass: 2,
    });
    for (const seatNo of [-1, 4, 1.5, Number.NaN]) {
      expect(expectErr(seatProgress(C4, [], seatNo))).toStrictEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
    }
  });
});
