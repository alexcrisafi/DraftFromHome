import type { DraftState } from "./replay";

/** An event the server turns into a Discord channel message. */
export type DraftEvent =
  | { readonly type: "YOUR_TURN"; readonly seatNo: number }
  | {
      readonly type: "ROUND_STARTED";
      readonly round: number;
      readonly seats: readonly number[];
    }
  | { readonly type: "DRAFT_DONE" };

/**
 * Events to notify after a pick, as a pure diff of two states (design
 * "Motore del draft > Pick: procedura del server", steps 6 and 7).
 *
 * - The draft ends (`prev` running, `next` done): only `DRAFT_DONE`.
 * - A new round starts (`next.round > prev.round`): only `ROUND_STARTED`
 *   with every seat, since the round message mentions everyone.
 * - Otherwise (step 6): one `YOUR_TURN` per seat whose queue goes from
 *   empty to non-empty, in ascending `seatNo`.
 *
 * Identical states give no events. The inputs are never mutated.
 */
export function notifications(
  prev: DraftState,
  next: DraftState,
): readonly DraftEvent[] {
  if (prev.status === "running" && next.status === "done") {
    return [{ type: "DRAFT_DONE" }];
  }
  if (next.round > prev.round) {
    return [
      {
        type: "ROUND_STARTED",
        round: next.round,
        seats: next.seats.map((_, seatNo) => seatNo),
      },
    ];
  }
  const events: DraftEvent[] = [];
  next.seats.forEach((seat, seatNo) => {
    const before = prev.seats[seatNo];
    if (
      before !== undefined &&
      before.queue.length === 0 &&
      seat.queue.length > 0
    ) {
      events.push({ type: "YOUR_TURN", seatNo });
    }
  });
  return events;
}
