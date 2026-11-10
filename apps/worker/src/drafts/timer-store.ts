// The 15-minute timer of an opened pack (M10-T9, D-059, DEV-015). The state
// lives in draft_players.open_pick_no and opened_at, outside the pick log.
import { PICK_TIMER_MS } from "@mtg-draft/engine";

export type PackTimer =
  | { state: "closed" }
  | { state: "running"; openedAt: number; deadline: number }
  | { state: "expired"; openedAt: number; deadline: number };

// The timer of the pack `seatPickNo` from the stored columns. Closed when
// that pack was never opened or was already picked (opened_at NULL).
export function timerOf(
  openPickNo: number | null,
  openedAt: number | null,
  seatPickNo: number,
  now: number,
): PackTimer {
  if (openPickNo !== seatPickNo || openedAt === null) {
    return { state: "closed" };
  }
  const deadline = openedAt + PICK_TIMER_MS;
  return { state: now >= deadline ? "expired" : "running", openedAt, deadline };
}

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

// Opens the pack `seatPickNo` of the seat and reads the timer back, in one
// batch. Only the first open counts: the guarded UPDATE does nothing when
// the pack is already open or was picked (also by a late read).
export async function openPack(
  db: D1Database,
  draftId: string,
  seatNo: number,
  seatPickNo: number,
  now: number,
): Promise<PackTimer> {
  const [, read] = await db.batch<TimerRow>([
    db
      .prepare(
        `UPDATE draft_players SET open_pick_no = ?1, opened_at = ?2
         WHERE draft_id = ?3 AND seat_no = ?4
           AND (open_pick_no IS NULL OR open_pick_no < ?1)
           AND NOT EXISTS (
             SELECT 1 FROM picks
             WHERE draft_id = ?3 AND seat_no = ?4 AND seat_pick_no = ?1)`,
      )
      .bind(seatPickNo, now, draftId, seatNo),
    db
      .prepare(
        `SELECT open_pick_no, opened_at FROM draft_players
         WHERE draft_id = ?1 AND seat_no = ?2`,
      )
      .bind(draftId, seatNo),
  ]);
  const row = read?.results[0];
  if (row === undefined) {
    return { state: "closed" };
  }
  return timerOf(row.open_pick_no, row.opened_at, seatPickNo, now);
}
