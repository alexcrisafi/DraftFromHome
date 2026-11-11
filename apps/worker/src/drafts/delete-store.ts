// Hard delete of a draft with everything that hangs from it (M10-T20, D-077,
// DEV-019). No migration: the child rows are deleted by hand, in one batch.

// The tables with a draft_id column. `drafts` itself goes last.
export const DRAFT_CHILD_TABLES = [
  "deck_cards",
  "decks",
  "matches",
  "picks",
  "cube_cards",
  "draft_players",
] as const;

// Tables whose draft_id is set to NULL, not deleted: the invites keep working
// for the playgroup (M10-T37, D-095).
export const DRAFT_NULLED_TABLES = ["group_invites"] as const;

export type DraftDeletion = {
  // False when the draft was not the admin's or a parallel delete won.
  deleted: boolean;
  // The players' time zones, read before the delete (night window, A-042).
  timeZones: string[];
};

// One batch: the zones of the players, a DELETE per child table, then the
// draft row, only for its admin. 0 rows changed on that last statement: a
// parallel delete won, the caller answers 404 and sends nothing.
export async function deleteDraftBatch(
  db: D1Database,
  draftId: string,
  adminUserId: string,
): Promise<DraftDeletion> {
  const results = await db.batch<{ timezone: string }>([
    db
      .prepare(
        `SELECT u.timezone FROM draft_players dp
         JOIN users u ON u.id = dp.user_id WHERE dp.draft_id = ?1`,
      )
      .bind(draftId),
    ...DRAFT_NULLED_TABLES.map((table) =>
      db
        .prepare(`UPDATE ${table} SET draft_id = NULL WHERE draft_id = ?1`)
        .bind(draftId),
    ),
    ...DRAFT_CHILD_TABLES.map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE draft_id = ?1`).bind(draftId),
    ),
    db
      .prepare("DELETE FROM drafts WHERE id = ?1 AND admin_user_id = ?2")
      .bind(draftId, adminUserId),
  ]);
  const last = results[results.length - 1];
  return {
    deleted: (last?.meta.changes ?? 0) > 0,
    timeZones: (results[0]?.results ?? []).map((row) => row.timezone),
  };
}
