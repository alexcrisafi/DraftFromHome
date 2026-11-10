// The timer of an opened pack: 1 minute per card, at most 15 (M10-T9, D-059,
// D-083, DEV-015). The state
// lives in draft_players.open_pick_no and opened_at, outside the pick log.
import { pickTimerMs } from "@mtg-draft/engine";

export type PackTimer =
  | { state: "closed" }
  | { state: "running"; openedAt: number; deadline: number; durationMs: number }
  | {
      state: "expired";
      openedAt: number;
      deadline: number;
      durationMs: number;
    };

// The timer of the pack `seatPickNo` from the stored columns. Closed when
// that pack was never opened or was already picked (opened_at NULL).
export function timerOf(
  openPickNo: number | null,
  openedAt: number | null,
  deadlineAt: number | null,
  seatPickNo: number,
  now: number,
): PackTimer {
  if (openPickNo !== seatPickNo || openedAt === null || deadlineAt === null) {
    return { state: "closed" };
  }
  return {
    state: now >= deadlineAt ? "expired" : "running",
    openedAt,
    deadline: deadlineAt,
    durationMs: deadlineAt - openedAt,
  };
}

type TimerRow = {
  open_pick_no: number | null;
  opened_at: number | null;
  deadline_at: number | null;
};

// Opens the pack `seatPickNo` of the seat and reads the timer back, in one
// batch. Only the first open counts: the guarded UPDATE does nothing when
// the pack is already open or was picked (also by a late read).
export async function openPack(
  db: D1Database,
  draftId: string,
  seatNo: number,
  seatPickNo: number,
  now: number,
  cardsInPack: number,
): Promise<PackTimer> {
  const [, read] = await db.batch<TimerRow>([
    db
      .prepare(
        `UPDATE draft_players
         SET open_pick_no = ?1, opened_at = ?2, deadline_at = ?2 + ?5
         WHERE draft_id = ?3 AND seat_no = ?4
           AND (open_pick_no IS NULL OR open_pick_no < ?1)
           AND NOT EXISTS (
             SELECT 1 FROM picks
             WHERE draft_id = ?3 AND seat_no = ?4 AND seat_pick_no = ?1)`,
      )
      .bind(seatPickNo, now, draftId, seatNo, pickTimerMs(cardsInPack)),
    db
      .prepare(
        `SELECT open_pick_no, opened_at, deadline_at FROM draft_players
         WHERE draft_id = ?1 AND seat_no = ?2`,
      )
      .bind(draftId, seatNo),
  ]);
  const row = read?.results[0];
  if (row === undefined) {
    return { state: "closed" };
  }
  return timerOf(
    row.open_pick_no,
    row.opened_at,
    row.deadline_at,
    seatPickNo,
    now,
  );
}

// Reads the timer of the pack `seatPickNo` without writing (GET /pack?peek=1).
export async function readTimer(
  db: D1Database,
  draftId: string,
  seatNo: number,
  seatPickNo: number,
  now: number,
): Promise<PackTimer> {
  const row = await db
    .prepare(
      `SELECT open_pick_no, opened_at, deadline_at FROM draft_players
       WHERE draft_id = ?1 AND seat_no = ?2`,
    )
    .bind(draftId, seatNo)
    .first<TimerRow>();
  return row === null
    ? { state: "closed" }
    : timerOf(
        row.open_pick_no,
        row.opened_at,
        row.deadline_at,
        seatPickNo,
        now,
      );
}

// The open timers of a draft by seat: open_pick_no and opened_at of every
// seat that has them (GET /table, M10-T9-AC28).
export async function listOpenTimers(
  db: D1Database,
  draftId: string,
): Promise<
  Map<number, { openPickNo: number; openedAt: number; deadlineAt: number }>
> {
  const { results } = await db
    .prepare(
      `SELECT seat_no, open_pick_no, opened_at, deadline_at FROM draft_players
       WHERE draft_id = ?1 AND seat_no IS NOT NULL
         AND open_pick_no IS NOT NULL AND opened_at IS NOT NULL
         AND deadline_at IS NOT NULL`,
    )
    .bind(draftId)
    .all<{
      seat_no: number;
      open_pick_no: number;
      opened_at: number;
      deadline_at: number;
    }>();
  return new Map(
    results.map((row) => [
      row.seat_no,
      {
        openPickNo: row.open_pick_no,
        openedAt: row.opened_at,
        deadlineAt: row.deadline_at,
      },
    ]),
  );
}
