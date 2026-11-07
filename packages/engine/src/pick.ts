import { err, ok, type EngineResult } from "./errors";
import {
  replay,
  type DraftState,
  type PickRecord,
  type ReplayInput,
} from "./replay";
import { seatOf } from "./views";

/** A pick as sent by a player: one decision of `picksPerPass` cards. */
export interface PickRequest {
  readonly seatNo: number;
  /** Decision number the client believes is next (decisions + 1). */
  readonly seatPickNo: number;
  /** Chosen cards, in slot order. */
  readonly cardIdxs: readonly number[];
}

/** Rows to append to `picks`, with the states before and after them. */
export interface PickOutcome {
  readonly rows: readonly PickRecord[];
  /** State after the new rows. */
  readonly state: DraftState;
  /**
   * State before the new rows (the replayed log). With `state` it feeds
   * `notifications(previous, state)`, so the server needs no third replay.
   */
  readonly previous: DraftState;
}

/**
 * Validates a pick and builds its rows (design "Motore del draft > Pick:
 * procedura del server", D-033). The log is replayed, the request checked,
 * and the log replayed again with the new rows (D-030: no incremental API).
 *
 * Order of the checks (D-033): replay errors, seatNo (INVALID_INPUT),
 * DRAFT_DONE, STALE_PICK (before NO_PACK, so a double tap is a 409),
 * NO_PACK, WRONG_PICK_COUNT, CARD_NOT_IN_PACK (also for repeated or
 * non-integer cards). The input is never mutated.
 */
export function applyPick(
  input: ReplayInput,
  request: PickRequest,
  now: number,
): EngineResult<PickOutcome> {
  const replayed = replay(input);
  if (!replayed.ok) {
    return replayed;
  }
  const state = replayed.value;
  const seat = seatOf(state, request.seatNo);
  if (seat === undefined) {
    return err({ code: "INVALID_INPUT", field: "seatNo" });
  }
  if (state.status === "done") {
    return err({ code: "DRAFT_DONE" });
  }
  const seatPickNo = seat.decisions + 1;
  if (request.seatPickNo !== seatPickNo) {
    return err({ code: "STALE_PICK", expected: seatPickNo });
  }
  const head = seat.queue[0];
  if (head === undefined) {
    return err({ code: "NO_PACK" });
  }
  const { packSize, picksPerPass: n } = state.config;
  if (request.cardIdxs.length !== n) {
    return err({
      code: "WRONG_PICK_COUNT",
      expected: n,
      received: request.cardIdxs.length,
    });
  }
  const taken = new Set<number>();
  for (const cardIdx of request.cardIdxs) {
    if (
      !Number.isInteger(cardIdx) ||
      taken.has(cardIdx) ||
      !head.cards.includes(cardIdx)
    ) {
      return err({ code: "CARD_NOT_IN_PACK", cardIdx });
    }
    taken.add(cardIdx);
  }

  const pickNo = (packSize - head.cards.length) / n + 1;
  const rows: PickRecord[] = request.cardIdxs.map((cardIdx, slot) => ({
    seatNo: request.seatNo,
    seatPickNo,
    slot,
    round: head.round,
    packOriginSeat: head.originSeat,
    pickNo,
    cardIdx,
    createdAt: now,
  }));

  const next = replay({ ...input, picks: [...input.picks, ...rows] });
  if (!next.ok) {
    return next;
  }
  return ok({ rows, state: next.value, previous: state });
}
