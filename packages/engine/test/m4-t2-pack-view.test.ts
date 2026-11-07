import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { packView, replay } from "../src/index";
import type { DraftConfig, DraftState, PickRecord } from "../src/index";
import {
  at,
  cubeFor,
  decision,
  expectErr,
  expectOk,
  packOf,
  playDraft,
} from "./helpers/pick-log";

// Acceptance tests for M4-T2 (engine part): packView (D-040).
// packView(state, seatNo) gives a copy of the seat's head pack only:
//   { seatPickNo: decisions + 1,
//     pack: { round, originSeat, pickNo, cards, arrivedAt } | null }
// with pickNo = (packSize − cards in the head) / picksPerPass + 1 (D-030).
// pack is null when the queue is empty (also when the draft is done). A seat
// outside 0..players−1 gives INVALID_INPUT (field seatNo, like infoBar).
// Expected values come from `playDraft`, an oracle independent of the engine.

const SEED = "m4-t2-seed";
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

function stateOf(
  config: DraftConfig,
  picks: readonly PickRecord[],
): DraftState {
  return expectOk(
    replay({
      config,
      cardIdxs: cubeFor(config),
      seed: SEED,
      startedAt: T0,
      picks,
    }),
  );
}

type ExpectedView = {
  seatPickNo: number;
  pack: {
    round: number;
    originSeat: number;
    pickNo: number;
    cards: number[];
    arrivedAt: number;
  } | null;
};

/** What packView must give, read straight from the state. */
function expectedView(state: DraftState, seatNo: number): ExpectedView {
  const seat = at(state.seats, seatNo);
  const head = seat.queue[0];
  const { packSize, picksPerPass } = state.config;
  return {
    seatPickNo: seat.decisions + 1,
    pack:
      head === undefined
        ? null
        : {
            round: head.round,
            originSeat: head.originSeat,
            pickNo: (packSize - head.cards.length) / picksPerPass + 1,
            cards: [...head.cards],
            arrivedAt: head.arrivedAt,
          },
  };
}

const tri = (round: number, seat: number) =>
  packOf(TRI, cubeFor(TRI), SEED, round, seat);

describe("M4-T2 packView", () => {
  it("M4-T2-AC1: at the start each seat sees its own round-1 pack, pick 1", () => {
    const state = stateOf(TRI, []);
    for (let seatNo = 0; seatNo < TRI.players; seatNo += 1) {
      const view = expectOk(packView(state, seatNo));
      expect(view).toEqual({
        seatPickNo: 1,
        pack: {
          round: 1,
          originSeat: seatNo,
          pickNo: 1,
          cards: [...tri(1, seatNo)],
          arrivedAt: T0,
        },
      });
    }
  });

  it("M4-T2-AC1: with several packs queued only the head is shown, with its pick number and arrival", () => {
    // Seat 0 takes p0[2] at T0 + 10: p0 (4 cards) goes behind p1 at seat 1.
    const p0 = tri(1, 0);
    const picks = decision(
      0,
      1,
      [at(p0, 2)],
      { round: 1, origin: 0, pickNo: 1 },
      T0 + 10,
    );
    const state = stateOf(TRI, picks);
    expect(at(state.seats, 1).queue).toHaveLength(2);

    expect(expectOk(packView(state, 1))).toEqual({
      seatPickNo: 1,
      pack: {
        round: 1,
        originSeat: 1,
        pickNo: 1,
        cards: [...tri(1, 1)],
        arrivedAt: T0,
      },
    });
    // The pack behind the head is never shown.
    const view = expectOk(packView(state, 1));
    for (const cardIdx of p0) {
      expect(view.pack?.cards).not.toContain(cardIdx);
    }

    // Seat 1 takes from its own pack: now p0 is its head, pick 2.
    const p1 = tri(1, 1);
    const next = stateOf(TRI, [
      ...picks,
      ...decision(
        1,
        1,
        [at(p1, 0)],
        { round: 1, origin: 1, pickNo: 1 },
        T0 + 20,
      ),
    ]);
    expect(expectOk(packView(next, 1))).toEqual({
      seatPickNo: 2,
      pack: {
        round: 1,
        originSeat: 0,
        pickNo: 2,
        cards: p0.filter((_, i) => i !== 2),
        arrivedAt: T0 + 10,
      },
    });
  });

  it("M4-T2-AC1: a seat with an empty queue gets pack null and its next seat_pick_no", () => {
    const p0 = tri(1, 0);
    const state = stateOf(
      TRI,
      decision(0, 1, [at(p0, 0)], { round: 1, origin: 0, pickNo: 1 }, T0 + 5),
    );
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(expectOk(packView(state, 0))).toEqual({
      seatPickNo: 2,
      pack: null,
    });
  });

  it("M4-T2-AC1: in a done draft every seat gets pack null", () => {
    const played = playDraft({
      config: DUO2,
      cardIdxs: cubeFor(DUO2),
      seed: SEED,
      startedAt: T0,
    });
    const state = stateOf(DUO2, played.rows);
    expect(state.status).toBe("done");
    const total = (DUO2.packsPerPlayer * DUO2.packSize) / DUO2.picksPerPass;
    for (let seatNo = 0; seatNo < DUO2.players; seatNo += 1) {
      expect(expectOk(packView(state, seatNo))).toEqual({
        seatPickNo: total + 1,
        pack: null,
      });
    }
  });

  it("M4-T2-AC1: packView matches the head of every seat along whole drafts (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(TRI, DUO2),
        fc.array(fc.nat(), { minLength: 1, maxLength: 40 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 40 }),
        (config, seatChoices, cardChoices) => {
          const played = playDraft({
            config,
            cardIdxs: cubeFor(config),
            seed: SEED,
            startedAt: T0,
            chooseSeat: (ready, k) =>
              at(ready, at(seatChoices, k % seatChoices.length) % ready.length),
            chooseCards: (cards, n, k) => {
              const first =
                at(cardChoices, k % cardChoices.length) %
                (cards.length - n + 1);
              return Array.from({ length: n }, (_, i) => first + i);
            },
          });
          played.snapshots.forEach((expected, k) => {
            const rows = played.rows.slice(0, k * config.picksPerPass);
            const state = stateOf(config, rows);
            for (let seatNo = 0; seatNo < config.players; seatNo += 1) {
              expect(expectOk(packView(state, seatNo))).toEqual(
                expectedView(expected, seatNo),
              );
            }
          });
        },
      ),
      { numRuns: 30 },
    );
  });

  it("M4-T2-AC6: packView returns a copy: changing it leaves the state untouched", () => {
    const state = stateOf(TRI, []);
    const before = JSON.parse(JSON.stringify(state)) as DraftState;
    const view = expectOk(packView(state, 2));
    const pack = view.pack;
    if (pack === null) {
      throw new Error("seat 2 should hold a pack");
    }
    const head = at(at(state.seats, 2).queue, 0);
    expect(pack.cards).not.toBe(head.cards);

    pack.cards.push(999);
    pack.cards.splice(0, 2);
    pack.cards.reverse();
    (pack as { round: number }).round = 7;
    (pack as { arrivedAt: number }).arrivedAt = 0;

    expect(state).toEqual(before);
    expect(expectOk(packView(state, 2))).toEqual(expectedView(before, 2));
  });

  it("M4-T2-AC6: packView of one seat never carries another seat's cards", () => {
    const state = stateOf(DUO2, []);
    const mine = expectOk(packView(state, 0));
    const other = at(at(state.seats, 1).queue, 0).cards;
    for (const cardIdx of other) {
      expect(mine.pack?.cards).not.toContain(cardIdx);
    }
    expect(Object.keys(mine).sort()).toEqual(["pack", "seatPickNo"]);
    expect(Object.keys(mine.pack ?? {}).sort()).toEqual([
      "arrivedAt",
      "cards",
      "originSeat",
      "pickNo",
      "round",
    ]);
  });

  it("M4-T2-AC6: a seat outside 0..players-1 gives INVALID_INPUT", () => {
    const state = stateOf(TRI, []);
    for (const seatNo of [-1, TRI.players, 1.5, Number.NaN, 99]) {
      expect(expectErr(packView(state, seatNo)), String(seatNo)).toEqual({
        code: "INVALID_INPUT",
        field: "seatNo",
      });
    }
  });
});
