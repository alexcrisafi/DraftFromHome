// The matches of a finished draft (M7-T1; design: Mazzi, partite e
// classifica > Partite; D-037, D-040, D-043).
import { roundRobin } from "@mtg-draft/engine";
import type { Draft, DraftPlayer } from "../drafts/store";
import { listMatches } from "./store";

export type NewMatchRow = { id: string; home: string; away: string };

// The user ids of the seated players, by seat.
export function seatedUserIds(
  players: readonly Pick<DraftPlayer, "userId" | "seatNo">[],
): string[] {
  return players
    .flatMap((p) => (p.seatNo === null ? [] : [{ ...p, seatNo: p.seatNo }]))
    .sort((a, b) => a.seatNo - b.seatNo)
    .map((p) => p.userId);
}

// The round-robin matches of the seated players, each with a new id.
export function newMatchRows(
  players: readonly Pick<DraftPlayer, "userId" | "seatNo">[],
): NewMatchRow[] {
  return roundRobin(seatedUserIds(players)).map((p) => ({
    id: crypto.randomUUID(),
    home: p.home,
    away: p.away,
  }));
}

// Inserts the matches only when the draft is done, in one statement with
// the rows as one JSON parameter (D-037). Rows of a pair that already has a
// match are skipped, so racing writers create the matches once.
export function insertMatchesStatement(
  db: D1Database,
  draftId: string,
  rows: readonly NewMatchRow[],
): D1PreparedStatement {
  const json = JSON.stringify(rows.map((r) => [r.id, r.home, r.away]));
  return db
    .prepare(
      `INSERT INTO matches (id, draft_id, home_user_id, away_user_id)
       SELECT json_extract(value, '$[0]'), ?1,
              json_extract(value, '$[1]'), json_extract(value, '$[2]')
       FROM json_each(?2)
       WHERE EXISTS (SELECT 1 FROM drafts WHERE id = ?1 AND status = 'done')
       ORDER BY key
       ON CONFLICT (draft_id, home_user_id, away_user_id) DO NOTHING`,
    )
    .bind(draftId, json);
}

// Creates the missing matches of a done draft, for drafts finished before
// M7. Idempotent.
export async function ensureMatches(
  db: D1Database,
  draft: Pick<Draft, "id" | "status">,
  players: readonly Pick<DraftPlayer, "userId" | "seatNo">[],
): Promise<void> {
  if (draft.status !== "done") {
    return;
  }
  const rows = newMatchRows(players);
  if (rows.length === 0) {
    return;
  }
  await insertMatchesStatement(db, draft.id, rows).run();
}

// The tournament is done when the draft is done and every round-robin match
// exists with a result (D-086). `reported` and `not_played` both count: a
// player cannot write again after either. Creates missing matches first.
export async function tournamentDone(
  db: D1Database,
  draft: Pick<Draft, "id" | "status">,
  players: readonly Pick<DraftPlayer, "userId" | "seatNo">[],
): Promise<boolean> {
  if (draft.status !== "done") {
    return false;
  }
  await ensureMatches(db, draft, players);
  const expected = newMatchRows(players).length;
  const rows = await listMatches(db, draft.id);
  return (
    rows.length >= expected && rows.every((match) => match.status !== "pending")
  );
}
