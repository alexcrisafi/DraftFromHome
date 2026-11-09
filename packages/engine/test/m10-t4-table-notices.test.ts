import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decisionNotice, replay, tableNotice } from "../src/index";
import type {
  DecisionRef,
  DraftConfig,
  EngineResult,
  PickRecord,
  TableNotice,
} from "../src/index";
import {
  at,
  cubeFor,
  expectErr,
  expectOk,
  indices,
  playDraft,
} from "./helpers/pick-log";

// Acceptance tests for M10-T4 (engine part) and the reworded M1-T7-AC2/AC3:
// channel notices by waves of picks (D-051; design "Motore del draft > Pick:
// procedura del server", step 6).
//
// Contract (M10-T4 plan):
// - D = packSize / picksPerPass: the decisions of a seat in one round. The
//   pick k of round r of a seat is its decision number (r − 1)·D + k.
// - G = min over the seats of the decisions made. A decision that raises G
//   to w gives: DRAFT_DONE when w is the last decision of a seat
//   (packsPerPlayer · D); ROUND_STARTED {round: w/D + 1} when w is a
//   multiple of D; else PICK_DONE {round: ceil(w/D), pickNo: w − (round−1)·D}.
//   Any other decision gives null.
// - tableNotice(config, before, after): the same rule on the decisions per
//   seat before and after one decision.
// - decisionNotice(config, log, decision): the notice of a committed
//   decision, from where its rows are in the log (DecisionRef = seatNo and
//   seatPickNo only; PickRecord rows are accepted). ok(null) when the
//   decision is not in the log; the config is validated; INVALID_INPUT for a
//   seat out of range.
//
// The expected notices come from a reference written from the AC text (every
// seat has at least (r−1)·D + k decisions), over the decisions per seat of
// the `playDraft` oracle (helpers/pick-log.ts), which replays the rules
// independently of the engine.

const SEED = "m10-t4-seed";
const T0 = 1_762_600_000_000;

/** 3 players, 2 packs of 3 cards, pick 1: D = 3. */
const TRI_P1: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
};

/** 3 players, 2 packs of 6 cards, pick 2: D = 3 decisions, 6 cards. */
const TRI_P2: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

/** 3 players, 2 packs of 4 cards, pick 2: D = 2, no «pick 2» of the cards. */
const TRI_P2_SHORT: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 4,
  picksPerPass: 2,
};

/** 4 players, 3 packs of 2 cards, pick 1: D = 2. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 3,
  packSize: 2,
  picksPerPass: 1,
};

/** 2 players, a single pack of 5 cards: round 1 is the last round. */
const SINGLE: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

const pickDone = (round: number, pickNo: number): TableNotice => ({
  type: "PICK_DONE",
  round,
  pickNo,
});
const roundStarted = (round: number): TableNotice => ({
  type: "ROUND_STARTED",
  round,
});
const DRAFT_DONE: TableNotice = { type: "DRAFT_DONE" };

// ---- Code under test ---------------------------------------------------------

function notice(
  config: DraftConfig,
  log: readonly DecisionRef[],
  decision: DecisionRef,
): EngineResult<TableNotice | null> {
  expect(
    decisionNotice,
    "decisionNotice exported by the engine (src/index.ts)",
  ).toBeTypeOf("function");
  return decisionNotice(config, log, decision);
}

function table(
  config: DraftConfig,
  before: readonly number[],
  after: readonly number[],
): TableNotice | null {
  expect(
    tableNotice,
    "tableNotice exported by the engine (src/index.ts)",
  ).toBeTypeOf("function");
  return tableNotice(config, before, after);
}

// ---- Reference ---------------------------------------------------------------

/** D: the decisions of one seat in one round. */
function decisionsPerRound(config: DraftConfig): number {
  return config.packSize / config.picksPerPass;
}

/** Every (round, k) that all seats have done: each seat ≥ (r−1)·D + k. */
function wavesDone(config: DraftConfig, counts: readonly number[]): string[] {
  const d = decisionsPerRound(config);
  const done: string[] = [];
  for (let r = 1; r <= config.packsPerPlayer; r += 1) {
    for (let k = 1; k <= d; k += 1) {
      if (counts.every((c) => c >= (r - 1) * d + k)) {
        done.push(`${String(r)}:${String(k)}`);
      }
    }
  }
  return done;
}

/**
 * The notice of one decision, from the AC text: the wave (r, k) the decision
 * completes, if any. k < D: «pick k done»; k = D: a new round, or the end of
 * the draft after the last round.
 */
function reference(
  config: DraftConfig,
  before: readonly number[],
  after: readonly number[],
): TableNotice | null {
  const old = new Set(wavesDone(config, before));
  const fresh = wavesDone(config, after).filter((w) => !old.has(w));
  expect(fresh.length, "one decision completes at most one wave").toBeLessThan(
    2,
  );
  const [wave] = fresh;
  if (wave === undefined) {
    return null;
  }
  const [r = 0, k = 0] = wave.split(":").map(Number);
  if (k < decisionsPerRound(config)) {
    return pickDone(r, k);
  }
  return r < config.packsPerPlayer ? roundStarted(r + 1) : DRAFT_DONE;
}

/** The sequence of notices of a whole draft, in order. */
function wholeDraftNotices(config: DraftConfig): TableNotice[] {
  const d = decisionsPerRound(config);
  const notices: TableNotice[] = [];
  for (let r = 1; r <= config.packsPerPlayer; r += 1) {
    for (let k = 1; k < d; k += 1) {
      notices.push(pickDone(r, k));
    }
    notices.push(r < config.packsPerPlayer ? roundStarted(r + 1) : DRAFT_DONE);
  }
  return notices;
}

// ---- Drafts ------------------------------------------------------------------

interface Played {
  readonly config: DraftConfig;
  readonly rows: readonly PickRecord[];
  /** counts[k]: decisions per seat after k decisions. */
  readonly counts: readonly (readonly number[])[];
  /** rounds[k] and statuses[k]: round and status after k decisions. */
  readonly rounds: readonly number[];
  readonly statuses: readonly string[];
  /** refs[k]: the (k+1)-th decision. */
  readonly refs: readonly DecisionRef[];
}

function played(
  config: DraftConfig,
  chooseSeat?: (ready: readonly number[], decisionNo: number) => number,
  chooseCards?: (
    cards: readonly number[],
    n: number,
    decisionNo: number,
  ) => readonly number[],
): Played {
  const result = playDraft({
    config,
    cardIdxs: cubeFor(config),
    seed: SEED,
    startedAt: T0,
    ...(chooseSeat === undefined ? {} : { chooseSeat }),
    ...(chooseCards === undefined ? {} : { chooseCards }),
  });
  expect(result.expected.status).toBe("done");
  const n = config.picksPerPass;
  const refs = indices(result.rows.length / n).map((k) => {
    const row = at(result.rows, k * n);
    return { seatNo: row.seatNo, seatPickNo: row.seatPickNo };
  });
  return {
    config,
    rows: result.rows,
    counts: result.snapshots.map((s) => s.seats.map((seat) => seat.decisions)),
    rounds: result.snapshots.map((s) => s.round),
    statuses: result.snapshots.map((s) => s.status),
    refs,
  };
}

/** Balanced play: the ready seat with the fewest decisions, lowest seatNo. */
function balanced(config: DraftConfig): Played {
  const made = indices(config.players).map(() => 0);
  return played(config, (ready) => {
    const seat = ready.reduce((best, s) =>
      at(made, s) < at(made, best) ? s : best,
    );
    made[seat] = at(made, seat) + 1;
    return seat;
  });
}

/** The notice of every decision of the draft, through decisionNotice. */
function noticesOf(
  p: Played,
  log: readonly DecisionRef[] = p.rows,
): (TableNotice | null)[] {
  return p.refs.map((ref) => expectOk(notice(p.config, log, ref)));
}

/** Seat refs only, without the other columns of the rows. */
function refsOnly(rows: readonly PickRecord[]): DecisionRef[] {
  return rows.map((row) => ({
    seatNo: row.seatNo,
    seatPickNo: row.seatPickNo,
  }));
}

// ---- Fixed cases ---------------------------------------------------------------

describe("M10-T4 waves of picks (engine)", () => {
  it("M10-T4-AC2: tableNotice, Pick 1: pick k of round r is done when every seat has (r−1)·D + k decisions", () => {
    // D = 3: rounds 1 and 2 are decisions 1–3 and 4–6 of each seat.
    const cases: [number[], number[], TableNotice | null][] = [
      [[0, 0, 0], [1, 0, 0], null],
      [[1, 0, 0], [1, 1, 0], null],
      [[1, 1, 0], [1, 1, 1], pickDone(1, 1)],
      // A fast seat does not complete anything.
      [[1, 1, 1], [1, 2, 1], null],
      [[1, 3, 1], [2, 3, 1], null],
      [[2, 3, 1], [2, 3, 2], pickDone(1, 2)],
      [[3, 3, 2], [3, 3, 3], roundStarted(2)],
      [[3, 4, 3], [4, 4, 3], null],
      [[3, 4, 4], [4, 4, 4], pickDone(2, 1)],
      [[5, 4, 5], [5, 5, 5], pickDone(2, 2)],
      [[5, 6, 6], [5, 6, 6], null],
      [[6, 5, 6], [6, 6, 6], DRAFT_DONE],
    ];
    for (const [before, after, expected] of cases) {
      const label = `${JSON.stringify(before)} → ${JSON.stringify(after)}`;
      expect(reference(TRI_P1, before, after), `reference ${label}`).toEqual(
        expected,
      );
      expect(table(TRI_P1, before, after), label).toEqual(expected);
    }
  });

  it("M10-T4-AC2: tableNotice, Pick 2: k counts the decisions, not the cards", () => {
    // 6 cards, pick 2: D = 3 decisions per round, as with Pick 1 and 3 cards.
    expect(table(TRI_P2, [1, 1, 0], [1, 1, 1])).toEqual(pickDone(1, 1));
    expect(table(TRI_P2, [2, 2, 1], [2, 2, 2])).toEqual(pickDone(1, 2));
    expect(table(TRI_P2, [3, 3, 2], [3, 3, 3])).toEqual(roundStarted(2));
    expect(table(TRI_P2, [5, 6, 6], [6, 6, 6])).toEqual(DRAFT_DONE);
    // 4 cards, pick 2: D = 2. After the first decision of everyone the next
    // wave closes the round: there is no «pick 2» message (it would be the
    // cards 3–4).
    expect(table(TRI_P2_SHORT, [1, 1, 0], [1, 1, 1])).toEqual(pickDone(1, 1));
    expect(table(TRI_P2_SHORT, [2, 2, 1], [2, 2, 2])).toEqual(roundStarted(2));
    expect(table(TRI_P2_SHORT, [3, 2, 3], [3, 3, 3])).toEqual(pickDone(2, 1));
    expect(table(TRI_P2_SHORT, [4, 4, 3], [4, 4, 4])).toEqual(DRAFT_DONE);
  });

  it("M10-T4-AC2: decisionNotice, Pick 1, balanced play: one notice every round of the table", () => {
    const p = balanced(TRI_P1);
    expect(noticesOf(p)).toEqual([
      null,
      null,
      pickDone(1, 1),
      null,
      null,
      pickDone(1, 2),
      null,
      null,
      roundStarted(2),
      null,
      null,
      pickDone(2, 1),
      null,
      null,
      pickDone(2, 2),
      null,
      null,
      DRAFT_DONE,
    ]);
    // The same with the seat refs only.
    expect(noticesOf(p, refsOnly(p.rows))).toEqual(noticesOf(p));
  });

  it("M10-T4-AC2: decisionNotice, Pick 2: two rows per decision, k counts the decisions", () => {
    const p = balanced(TRI_P2);
    expect(p.rows).toHaveLength(2 * p.refs.length);
    expect(noticesOf(p)).toEqual([
      null,
      null,
      pickDone(1, 1),
      null,
      null,
      pickDone(1, 2),
      null,
      null,
      roundStarted(2),
      null,
      null,
      pickDone(2, 1),
      null,
      null,
      pickDone(2, 2),
      null,
      null,
      DRAFT_DONE,
    ]);

    const short = balanced(TRI_P2_SHORT);
    expect(noticesOf(short)).toEqual([
      null,
      null,
      pickDone(1, 1),
      null,
      null,
      roundStarted(2),
      null,
      null,
      pickDone(2, 1),
      null,
      null,
      DRAFT_DONE,
    ]);

    // Hand-made log with two rows per decision: counting rows instead of
    // decisions would say «pick 2».
    const log: DecisionRef[] = [
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
      { seatNo: 2, seatPickNo: 1 },
      { seatNo: 2, seatPickNo: 1 },
    ];
    expect(expectOk(notice(TRI_P2, log, { seatNo: 2, seatPickNo: 1 }))).toEqual(
      pickDone(1, 1),
    );
    expect(
      expectOk(notice(TRI_P2, log, { seatNo: 0, seatPickNo: 1 })),
    ).toBeNull();
  });

  it("M10-T4-AC2: the decision that completes the wave is the one that raises the slowest seat, not the last seat of the table", () => {
    // Seat 1 is fast: it plays its own pack and the one from seat 0 before
    // seat 2 plays at all. Seat 2's first decision completes pick 1.
    const order = [0, 1, 1, 2];
    const p = played(TRI_P1, (ready, k) => {
      const seat = order[k] ?? at(ready, 0);
      expect(ready, `decision ${String(k)}`).toContain(seat);
      return seat;
    });
    expect(p.refs.slice(0, 4)).toEqual([
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 2 },
      { seatNo: 2, seatPickNo: 1 },
    ]);
    expect(noticesOf(p).slice(0, 4)).toEqual([
      null,
      null,
      null,
      pickDone(1, 1),
    ]);
  });

  it("M10-T4-AC2: two decisions validated together get the notice of their place in the log", () => {
    // Seat 0 has decided; seats 1 and 2 decide at the same time. Whichever
    // lands last in the log completes pick 1, the other gives nothing.
    const firstTwo: DecisionRef[] = [
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 2, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
    ];
    expect(
      expectOk(notice(TRI_P1, firstTwo, { seatNo: 2, seatPickNo: 1 })),
    ).toBeNull();
    expect(
      expectOk(notice(TRI_P1, firstTwo, { seatNo: 1, seatPickNo: 1 })),
    ).toEqual(pickDone(1, 1));

    const swapped: DecisionRef[] = [
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
      { seatNo: 2, seatPickNo: 1 },
    ];
    expect(
      expectOk(notice(TRI_P1, swapped, { seatNo: 1, seatPickNo: 1 })),
    ).toBeNull();
    expect(
      expectOk(notice(TRI_P1, swapped, { seatNo: 2, seatPickNo: 1 })),
    ).toEqual(pickDone(1, 1));
  });

  it("M10-T4-AC2: a decision that is not in the log gives no notice", () => {
    expect(
      expectOk(notice(TRI_P1, [], { seatNo: 0, seatPickNo: 1 })),
    ).toBeNull();
    const log: DecisionRef[] = [
      { seatNo: 0, seatPickNo: 1 },
      { seatNo: 1, seatPickNo: 1 },
    ];
    expect(
      expectOk(notice(TRI_P1, log, { seatNo: 2, seatPickNo: 1 })),
    ).toBeNull();
    expect(
      expectOk(notice(TRI_P1, log, { seatNo: 0, seatPickNo: 2 })),
    ).toBeNull();
  });

  it("M10-T4-AC2: decisionNotice rejects a bad config and a seat out of range", () => {
    const log: DecisionRef[] = [{ seatNo: 0, seatPickNo: 1 }];
    const decision = { seatNo: 0, seatPickNo: 1 };
    expect(
      expectErr(
        notice({ ...TRI_P1, packSize: 5, picksPerPass: 2 }, log, decision),
      ),
    ).toMatchObject({ code: "PACK_SIZE_NOT_MULTIPLE" });
    expect(
      expectErr(notice({ ...TRI_P1, players: 0 }, log, decision)),
    ).toMatchObject({ code: "INVALID_CONFIG", field: "players" });

    for (const seatNo of [3, -1]) {
      const bad = { seatNo, seatPickNo: 1 };
      expect(
        expectErr(notice(TRI_P1, [...log, bad], bad)),
        `seat ${String(seatNo)}`,
      ).toMatchObject({ code: "INVALID_INPUT" });
    }
  });

  it("M10-T4-AC2: decisionNotice and tableNotice do not mutate their inputs", () => {
    const p = balanced(TRI_P1);
    const log = Object.freeze(refsOnly(p.rows).map((r) => Object.freeze(r)));
    const decision = Object.freeze({ ...at(p.refs, 2) });
    expect(expectOk(notice(TRI_P1, log, decision))).toEqual(pickDone(1, 1));
    const before = Object.freeze([1, 1, 0]);
    const after = Object.freeze([1, 1, 1]);
    expect(table(TRI_P1, before, after)).toEqual(pickDone(1, 1));
  });
});

// ---- M1-T7, reworded by D-051 ---------------------------------------------------

describe("M1-T7 round and draft notices (D-051)", () => {
  it("M1-T7-AC2: ROUND_STARTED of round r+1 for the decision that closes round r, and for no other", () => {
    for (const config of [TRI_P1, TRI_P2, TRI_P2_SHORT, QUAD]) {
      // An unbalanced order too: always the last ready seat.
      for (const p of [
        balanced(config),
        played(config, (r) => at(r, r.length - 1)),
      ]) {
        const notices = noticesOf(p);
        notices.forEach((n, k) => {
          const closes =
            at(p.statuses, k + 1) === "running" &&
            at(p.rounds, k + 1) === at(p.rounds, k) + 1;
          const label = `${JSON.stringify(config)} decision ${String(k + 1)}`;
          if (closes) {
            expect(n, label).toEqual(roundStarted(at(p.rounds, k + 1)));
          } else {
            expect(n?.type, label).not.toBe("ROUND_STARTED");
          }
        });
        expect(notices.filter((n) => n?.type === "ROUND_STARTED")).toHaveLength(
          config.packsPerPlayer - 1,
        );
      }
    }
  });

  it("M1-T7-AC3: DRAFT_DONE for the last decision of the draft, and for no other", () => {
    for (const config of [TRI_P1, TRI_P2, TRI_P2_SHORT, QUAD, SINGLE]) {
      for (const p of [
        balanced(config),
        played(config, (r) => at(r, r.length - 1)),
      ]) {
        const notices = noticesOf(p);
        expect(at(p.statuses, p.statuses.length - 1)).toBe("done");
        expect(at(p.statuses, p.statuses.length - 2)).toBe("running");
        expect(notices.at(-1), JSON.stringify(config)).toEqual(DRAFT_DONE);
        expect(
          notices.slice(0, -1).filter((n) => n?.type === "DRAFT_DONE"),
          JSON.stringify(config),
        ).toEqual([]);
      }
    }
  });
});

// ---- Properties -------------------------------------------------------------------

/**
 * M1-T8 ranges: 2–8 players, 1–4 packs, pick 1–3, pack size 5–15 and an
 * exact multiple of the pick (D-023).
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

const caseArb = fc.record({
  config: configArb,
  seatChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
  cardChoices: fc.array(fc.nat(), { minLength: 1, maxLength: 64 }),
});

type RandomCase = {
  config: DraftConfig;
  seatChoices: number[];
  cardChoices: number[];
};

/** A whole draft with random ready seats and random cards. */
function playRandom(c: RandomCase): Played {
  return played(
    c.config,
    (ready, k) =>
      at(ready, at(c.seatChoices, k % c.seatChoices.length) % ready.length),
    (cards, n, k) => {
      const free = indices(cards.length);
      const positions: number[] = [];
      for (let j = 0; j < n; j += 1) {
        const choice = at(c.cardChoices, (k * 3 + j) % c.cardChoices.length);
        positions.push(...free.splice(choice % free.length, 1));
      }
      return positions;
    },
  );
}

const RUNS = 100;

describe("M10-T4 waves of picks on random drafts (property)", () => {
  it("M10-T4-AC2: on random drafts decisionNotice and tableNotice match the replay reference for every decision", () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const p = playRandom(c);
        // The oracle agrees with the engine's replay of the whole log.
        const final = expectOk(
          replay({
            config: c.config,
            cardIdxs: cubeFor(c.config),
            seed: SEED,
            startedAt: T0,
            picks: p.rows,
          }),
        );
        expect(final.seats.map((s) => s.decisions)).toEqual(p.counts.at(-1));

        const log = refsOnly(p.rows);
        p.refs.forEach((ref, k) => {
          const before = at(p.counts, k);
          const after = at(p.counts, k + 1);
          const expected = reference(c.config, before, after);
          expect(expectOk(notice(c.config, log, ref))).toEqual(expected);
          expect(table(c.config, before, after)).toEqual(expected);
        });
      }),
      { numRuns: RUNS },
    );
  });

  it("M10-T4-AC9: a whole random draft has packs × (D−1) pick notices, packs − 1 round notices and one draft done, each once and in order", () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const p = playRandom(c);
        const notices = noticesOf(p, refsOnly(p.rows)).filter(
          (n): n is TableNotice => n !== null,
        );
        const d = decisionsPerRound(c.config);
        const packs = c.config.packsPerPlayer;
        const ofType = (type: TableNotice["type"]) =>
          notices.filter((n) => n.type === type);
        expect(ofType("PICK_DONE")).toHaveLength(packs * (d - 1));
        expect(ofType("ROUND_STARTED")).toHaveLength(packs - 1);
        expect(ofType("DRAFT_DONE")).toHaveLength(1);
        // Each (round, pick) once, and the whole sequence in order.
        expect(notices).toEqual(wholeDraftNotices(c.config));
      }),
      { numRuns: RUNS },
    );
  });
});
