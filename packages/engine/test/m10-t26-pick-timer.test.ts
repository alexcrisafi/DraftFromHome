import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as engine from "../src/index";
import type { DraftConfig, DraftState } from "../src/index";
import { at, cubeFor, playDraft } from "./helpers/pick-log";

// Acceptance tests for M10-T26-AC1 and AC2, engine part (D-083, A-078):
// - pickTimerMs(cardsInPack): min(15, cards) × 1 minute. Cards count, not
//   picks.
// - forcedPick(state, seatNo): the card_idx of the seat's head pack when it
//   holds no more cards than a pick takes (<= picksPerPass), else null; null
//   with no head pack, a done draft or a seat outside the table.
// Loaded through the module namespace, so a missing export fails each test
// on its own.

const MINUTE = 60_000;

type PickTimerMs = (cardsInPack: number) => number;
type ForcedPick = (state: DraftState, seatNo: number) => number[] | null;

function pickTimerMs(): PickTimerMs {
  const fn = (engine as unknown as Record<string, unknown>).pickTimerMs;
  expect(fn, "pickTimerMs exported by the engine").toBeTypeOf("function");
  return fn as PickTimerMs;
}

function forcedPick(): ForcedPick {
  const fn = (engine as unknown as Record<string, unknown>).forcedPick;
  expect(fn, "forcedPick exported by the engine").toBeTypeOf("function");
  return fn as ForcedPick;
}

const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

const DUO2: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

function snapshots(config: DraftConfig): DraftState[] {
  return playDraft({
    config,
    cardIdxs: cubeFor(config),
    seed: "m10-t26-seed",
    startedAt: 1_000_000,
  }).snapshots;
}

describe("M10-T26 pickTimerMs", () => {
  it("M10-T26-AC1: 15 cards give 15 minutes, 5 give 5, 2 give 2", () => {
    const timer = pickTimerMs();
    expect(timer(15)).toBe(15 * MINUTE);
    expect(timer(5)).toBe(5 * MINUTE);
    expect(timer(2)).toBe(2 * MINUTE);
  });

  it("M10-T26-AC1: more than 15 cards still give 15 minutes (20 cards: 15 min)", () => {
    const timer = pickTimerMs();
    expect(timer(20)).toBe(15 * MINUTE);
    expect(timer(16)).toBe(15 * MINUTE);
    expect(engine.PICK_TIMER_MS).toBe(15 * MINUTE);
  });

  it("M10-T26-AC1: with pick 2 the cards count, not the picks: a 14-card pack gives 14 minutes, a 6-card pack 6", () => {
    const timer = pickTimerMs();
    expect(timer(14)).toBe(14 * MINUTE);
    expect(timer(6)).toBe(6 * MINUTE);
  });

  it("M10-T26-AC1: property: one minute per card, at most 15 minutes", () => {
    const timer = pickTimerMs();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), (cards) => {
        expect(timer(cards)).toBe(Math.min(15, cards) * MINUTE);
      }),
    );
  });
});

describe("M10-T26 forcedPick", () => {
  it("M10-T26-AC2: pick 1, 5-card packs: only the last card of a pack is forced", () => {
    const forced = forcedPick();
    for (const state of snapshots(TRI)) {
      state.seats.forEach((seat, seatNo) => {
        const head = seat.queue[0];
        const result = forced(state, seatNo);
        if (state.status === "done" || head === undefined) {
          expect(
            result,
            `seat ${String(seatNo)} without a head pack`,
          ).toBeNull();
        } else if (head.cards.length === 1) {
          expect(result).toEqual([...head.cards]);
        } else {
          expect(result, `${String(head.cards.length)} cards`).toBeNull();
        }
      });
    }
  });

  it("M10-T26-AC2: pick 2, 6-card packs: the last 2 cards are forced and both are taken", () => {
    const forced = forcedPick();
    let seen = 0;
    for (const state of snapshots(DUO2)) {
      state.seats.forEach((seat, seatNo) => {
        const head = seat.queue[0];
        const result = forced(state, seatNo);
        if (head !== undefined && head.cards.length === 2) {
          seen += 1;
          expect(result).toEqual([...head.cards]);
          expect(result).toHaveLength(2);
        } else {
          expect(result).toBeNull();
        }
      });
    }
    expect(seen, "forced heads met while playing").toBeGreaterThan(0);
  });

  it("M10-T26-AC2: the result is applyPick-ready and the state is not mutated", () => {
    const forced = forcedPick();
    const states = snapshots(TRI);
    const state = states.find((s) =>
      s.seats.some((seat) => seat.queue[0]?.cards.length === 1),
    );
    if (state === undefined) {
      throw new Error("no forced head while playing");
    }
    const seatNo = state.seats.findIndex(
      (seat) => seat.queue[0]?.cards.length === 1,
    );
    const before = JSON.stringify(state);
    const result = forced(state, seatNo);
    expect(result).toEqual([
      ...(at(state.seats, seatNo).queue[0]?.cards ?? []),
    ]);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("M10-T26-AC2: a done draft, a seat with no pack and a seat outside the table give null", () => {
    const forced = forcedPick();
    const states = snapshots(TRI);
    const done = at(states, states.length - 1);
    expect(done.status).toBe("done");
    for (let seatNo = 0; seatNo < TRI.players; seatNo += 1) {
      expect(forced(done, seatNo)).toBeNull();
    }
    const start = at(states, 0);
    expect(forced(start, -1)).toBeNull();
    expect(forced(start, TRI.players)).toBeNull();
    expect(forced(start, 0.5)).toBeNull();
  });
});
