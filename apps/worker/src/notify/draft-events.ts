// The channel notices of a draft (design: Motore del draft > Avvio step 5,
// Pick: procedura del server steps 6 and 7; D-034, D-040, D-044). Pure: no
// I/O, no clock.
import {
  notifications,
  replay,
  type DraftEvent,
  type EngineResult,
  type ReplayInput,
} from "@mtg-draft/engine";

// One notice becomes one channel message. YOUR_TURN carries the number of
// packs waiting on the seat right after the decision.
export type DraftNotice =
  | { readonly type: "DRAFT_STARTED" }
  | {
      readonly type: "YOUR_TURN";
      readonly seatNo: number;
      readonly packsWaiting: number;
    }
  | Exclude<DraftEvent, { type: "YOUR_TURN" }>;

export type CommittedDecision = { seatNo: number; seatPickNo: number };

// The notices of a committed decision, computed from where its rows landed
// in the log (D-044, refines D-040): the state before them against the state
// after them. With concurrent picks every decision gets the events of its
// own place in the log, so none is lost or sent twice. `input.picks` is the
// log read after the commit. Empty when the decision is not in the log.
export function pickNotices(
  input: ReplayInput,
  decision: CommittedDecision,
): EngineResult<DraftNotice[]> {
  const start = input.picks.findIndex(
    (row) =>
      row.seatNo === decision.seatNo && row.seatPickNo === decision.seatPickNo,
  );
  if (start === -1) {
    return { ok: true, value: [] };
  }
  let end = start;
  while (
    end < input.picks.length &&
    input.picks[end]?.seatNo === decision.seatNo &&
    input.picks[end]?.seatPickNo === decision.seatPickNo
  ) {
    end += 1;
  }
  const previous = replay({ ...input, picks: input.picks.slice(0, start) });
  if (!previous.ok) {
    return previous;
  }
  const next = replay({ ...input, picks: input.picks.slice(0, end) });
  if (!next.ok) {
    return next;
  }
  const notices = notifications(previous.value, next.value).map(
    (event): DraftNotice =>
      event.type === "YOUR_TURN"
        ? {
            type: "YOUR_TURN",
            seatNo: event.seatNo,
            packsWaiting: next.value.seats[event.seatNo]?.queue.length ?? 0,
          }
        : event,
  );
  return { ok: true, value: notices };
}
