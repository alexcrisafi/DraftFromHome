import {
  applyPick,
  notifications,
  replay,
  type DraftState,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { describe, expect, it } from "vitest";
import { pickNotices } from "../../src/notify/draft-events";

// pickNotices: the notices of a decision come from where its rows landed in
// the log read after the commit (D-044), so two concurrent picks get the
// events of their real order.

const BASE: ReplayInput = {
  config: { players: 3, packsPerPlayer: 2, packSize: 5, picksPerPass: 1 },
  cardIdxs: Array.from({ length: 30 }, (_, i) => i),
  seed: "pick-notices-seed",
  startedAt: 1_000,
  picks: [],
};

function withPicks(picks: readonly PickRecord[]): ReplayInput {
  return { ...BASE, picks };
}

function stateOf(picks: readonly PickRecord[]): DraftState {
  const state = replay(withPicks(picks));
  if (!state.ok) {
    throw new Error("replay failed");
  }
  return state.value;
}

function litSeats(state: DraftState): number[] {
  return state.seats.flatMap((seat, seatNo) =>
    seat.queue.length > 0 ? [seatNo] : [],
  );
}

// The rows of `seatNo`'s next decision (its head pack's last card).
function decide(picks: readonly PickRecord[], seatNo: number, at: number) {
  const seat = stateOf(picks).seats[seatNo];
  const pack = seat?.queue[0];
  if (seat === undefined || pack === undefined) {
    throw new Error("no pack");
  }
  const outcome = applyPick(
    withPicks(picks),
    {
      seatNo,
      seatPickNo: seat.decisions + 1,
      cardIdxs: pack.cards.slice(-1),
    },
    at,
  );
  if (!outcome.ok) {
    throw new Error("pick failed");
  }
  return outcome.value;
}

// Plays the seat with the fewest decisions until `left` decisions remain.
function playUntil(left: number): PickRecord[] {
  let picks: PickRecord[] = [];
  const total = 30;
  for (let k = 0; k < total - left; k += 1) {
    const state = stateOf(picks);
    const seatNo = litSeats(state).reduce((best, s) =>
      (state.seats[s]?.decisions ?? 0) < (state.seats[best]?.decisions ?? 0)
        ? s
        : best,
    );
    picks = [...picks, ...decide(picks, seatNo, 2_000 + k).rows];
  }
  return picks;
}

describe("pickNotices", () => {
  it("gives DRAFT_DONE to the concurrent decision that landed last", () => {
    const prefix = playUntil(2);
    const [first, second] = litSeats(stateOf(prefix));
    if (first === undefined || second === undefined) {
      throw new Error("expected two seats with a pack");
    }
    // Both decisions are validated against the same log...
    const a = decide(prefix, first, 9_000);
    const b = decide(prefix, second, 9_001);
    // ...so neither sees the end of the draft before the commit.
    expect(notifications(a.previous, a.state)).toEqual([]);
    expect(notifications(b.previous, b.state)).toEqual([]);

    // B commits first, A lands after it.
    const log = withPicks([...prefix, ...b.rows, ...a.rows]);
    const decisionOf = (rows: readonly PickRecord[]) => {
      const [row] = rows;
      if (row === undefined) {
        throw new Error("no rows");
      }
      return { seatNo: row.seatNo, seatPickNo: row.seatPickNo };
    };
    expect(pickNotices(log, decisionOf(b.rows))).toEqual({
      ok: true,
      value: [],
    });
    expect(pickNotices(log, decisionOf(a.rows))).toEqual({
      ok: true,
      value: [{ type: "DRAFT_DONE" }],
    });
  });

  it("adds the packs waiting to YOUR_TURN", () => {
    // Seat 1 played its first pack; seat 0 now passes into its empty queue.
    const prefix = decide([], 1, 2_000).rows;
    const rows = decide(prefix, 0, 2_001).rows;
    expect(
      pickNotices(withPicks([...prefix, ...rows]), {
        seatNo: 0,
        seatPickNo: 1,
      }),
    ).toEqual({
      ok: true,
      value: [{ type: "YOUR_TURN", seatNo: 1, packsWaiting: 1 }],
    });
  });

  it("gives nothing for a decision that is not in the log", () => {
    expect(pickNotices(withPicks([]), { seatNo: 0, seatPickNo: 1 })).toEqual({
      ok: true,
      value: [],
    });
  });
});
