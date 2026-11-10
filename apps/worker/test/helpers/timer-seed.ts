// Direct writes of a seat's pick timer for the tests (M10-T9, M10-T26,
// DEV-015, DEV-021). A timer opened by hand gets the deadline_at the server
// would write on open: opened_at + min(15, cards of the pack) minutes, where
// the pack of decision k has packSize − ((k − 1) mod (packSize /
// picksPerPass)) × picksPerPass cards. Without opened_at (or without a
// pack number) deadline_at is NULL, as after a pick.

const DEADLINE_SQL = `CASE WHEN ?1 IS NULL OR ?2 IS NULL THEN NULL ELSE ?2 + MIN(15,
  (SELECT d.pack_size - ((?1 - 1) % (d.pack_size / d.picks_per_pass)) * d.picks_per_pass
   FROM drafts d WHERE d.id = draft_players.draft_id)) * 60000 END`;

// Sets open_pick_no, opened_at and the matching deadline_at of one seat.
export function writeTimer(
  db: D1Database,
  draftId: string,
  seatNo: number,
  openPickNo: number | null,
  openedAt: number | null,
): Promise<D1Result> {
  return db
    .prepare(
      `UPDATE draft_players SET open_pick_no = ?1, opened_at = ?2,
         deadline_at = ${DEADLINE_SQL}
       WHERE draft_id = ?3 AND seat_no = ?4`,
    )
    .bind(openPickNo, openedAt, draftId, seatNo)
    .run();
}

// Clears every open timer of the local D1 (afterEach of the cron tests).
export const CLEAR_ALL_TIMERS_SQL =
  "UPDATE draft_players SET opened_at = NULL, deadline_at = NULL WHERE opened_at IS NOT NULL OR deadline_at IS NOT NULL";
