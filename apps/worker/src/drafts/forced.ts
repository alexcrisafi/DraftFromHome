// Forced picks (M10-T26, D-083, A-078): a head pack with no more cards than
// a pick takes is picked by the server as soon as it reaches the head of the
// queue, without the player opening it. Each decision is its own batch (the
// commit of a manual pick), never part of the batch that triggered it: a
// UNIQUE conflict means another request already did it, so replay and go on.
// No "timed out" notice: a forced pick is not a timeout.
import {
  applyPick,
  forcedPick,
  replay,
  type DraftState,
} from "@mtg-draft/engine";
import { newMatchRows } from "../matches/schedule";
import type { CommittedDecision } from "../notify/draft-events";
import { commitPick } from "./picks-store";
import { DraftGoneError, loadPlay } from "./play";
import type { Draft, DraftPlayer } from "./store";

// Extra attempts over the number of decisions a draft can ever force, for
// the conflicts with concurrent requests. The loop is bounded.
const CONFLICT_MARGIN = 16;

export type ForcedResult = {
  // The decisions this call committed, in commit order.
  decisions: CommittedDecision[];
  // The state with no forced head left (the last replay).
  state: DraftState;
};

function hasForcedSeat(state: DraftState): boolean {
  return state.seats.some((_, seatNo) => forcedPick(state, seatNo) !== null);
}

// Commits every forced decision until none is left. `known`, a state the
// caller just replayed or built, saves the read when nothing is forced.
// Returns null when the draft was deleted meanwhile.
export async function resolveForcedPicks(
  db: D1Database,
  draft: Draft,
  players: readonly DraftPlayer[],
  now: number,
  known?: DraftState,
): Promise<ForcedResult | null> {
  if (known !== undefined && !hasForcedSeat(known)) {
    return { decisions: [], state: known };
  }
  const seatDecisions =
    (draft.packsPerPlayer * draft.packSize) / draft.picksPerPass;
  let budget = draft.players * seatDecisions + CONFLICT_MARGIN;
  const decisions: CommittedDecision[] = [];
  while (budget > 0) {
    let input;
    try {
      input = await loadPlay(db, draft);
    } catch (err) {
      if (err instanceof DraftGoneError) {
        return null;
      }
      throw err;
    }
    const replayed = replay(input);
    if (!replayed.ok) {
      throw new Error(`engine error ${replayed.error.code}`);
    }
    const state = replayed.value;
    let conflict = false;
    let any = false;
    for (
      let seatNo = 0;
      seatNo < state.seats.length && !conflict;
      seatNo += 1
    ) {
      const cardIdxs = forcedPick(state, seatNo);
      const seat = state.seats[seatNo];
      if (cardIdxs === null || seat === undefined) {
        continue;
      }
      any = true;
      budget -= 1;
      const seatPickNo = seat.decisions + 1;
      const outcome = applyPick(input, { seatNo, seatPickNo, cardIdxs }, now);
      if (!outcome.ok) {
        throw new Error(`engine error ${outcome.error.code}`);
      }
      const matchRows =
        seatPickNo === seatDecisions ? newMatchRows(players) : [];
      const committed = await commitPick(
        db,
        draft,
        outcome.value.rows,
        now,
        matchRows,
      );
      if (committed === "gone") {
        return null;
      }
      if (committed === "ok") {
        decisions.push({ seatNo, seatPickNo });
      } else {
        conflict = true;
      }
    }
    if (!any) {
      return { decisions, state };
    }
  }
  // Out of budget: leave the rest to the next request.
  let lastInput;
  try {
    lastInput = await loadPlay(db, draft);
  } catch (err) {
    if (err instanceof DraftGoneError) {
      return null;
    }
    throw err;
  }
  const last = replay(lastInput);
  if (!last.ok) {
    throw new Error(`engine error ${last.error.code}`);
  }
  return { decisions, state: last.value };
}
