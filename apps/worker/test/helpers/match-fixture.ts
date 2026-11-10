// Fixtures for the match and standings tests (M7-T1, M7-T2, M7-T3; design:
// Mazzi, partite e classifica; D-043): the matches rows in D1, the pairings
// the engine gives for a fixture, and the match body of the API.
//
// Drafts come from helpers/pool-fixture.ts (players[seatNo] sits at seatNo).
// D1 is isolated per file, not per test (D-019).
import { roundRobin } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { ensureMatches } from "../../src/matches/schedule";
import { findDraftForMember, listDraftPlayers } from "../../src/drafts/store";
import type { PoolFixture } from "./pool-fixture";

export type MatchStatus = "pending" | "reported" | "not_played";

// One row of matches, as stored.
export type MatchRow = {
  id: string;
  draft_id: string;
  home_user_id: string;
  away_user_id: string;
  status: MatchStatus;
  games_home: number | null;
  games_away: number | null;
  games_draw: number | null;
  reported_by: string | null;
  reported_at: number | null;
  edited_by_admin_at: number | null;
};

// One match in the API (GET /matches items, POST result and not-played).
export type MatchView = {
  id: string;
  round: number;
  homeUserId: string;
  awayUserId: string;
  status: MatchStatus;
  gamesHome: number | null;
  gamesAway: number | null;
  gamesDraw: number | null;
  reportedBy: string | null;
  reportedAt: number | null;
  editedByAdminAt: number | null;
};

export type Pairing = { round: number; home: string; away: string };

// The pairings of the fixture: roundRobin over the user ids by seat.
export function expectedPairings(f: Pick<PoolFixture, "players">): Pairing[] {
  return roundRobin(f.players.map((p) => p.userId));
}

export async function readMatchRows(draftId: string): Promise<MatchRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM matches WHERE draft_id = ? ORDER BY home_user_id, away_user_id",
  )
    .bind(draftId)
    .all<MatchRow>();
  return results;
}

export async function matchCount(draftId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM matches WHERE draft_id = ?",
  )
    .bind(draftId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

// ensureMatches with the draft and players as the API reads them.
export async function ensureFixtureMatches(f: PoolFixture): Promise<void> {
  const draft = await findDraftForMember(env.DB, f.draftId, f.member.userId);
  if (draft === undefined) {
    throw new Error("fixture draft not found");
  }
  const players = await listDraftPlayers(env.DB, f.draftId);
  await ensureMatches(env.DB, draft, players);
}

// The stored row of the match between `home` and `away`.
export async function matchRow(
  draftId: string,
  home: string,
  away: string,
): Promise<MatchRow> {
  const row = await env.DB.prepare(
    "SELECT * FROM matches WHERE draft_id = ? AND home_user_id = ? AND away_user_id = ?",
  )
    .bind(draftId, home, away)
    .first<MatchRow>();
  if (row === null) {
    throw new Error(`no match ${home} vs ${away}`);
  }
  return row;
}

export async function matchRowById(id: string): Promise<MatchRow> {
  const row = await env.DB.prepare("SELECT * FROM matches WHERE id = ?")
    .bind(id)
    .first<MatchRow>();
  if (row === null) {
    throw new Error(`no match ${id}`);
  }
  return row;
}

// The API view of a stored row; the round comes from the pairings.
export function viewOf(
  f: Pick<PoolFixture, "players">,
  row: MatchRow,
): MatchView {
  const pairing = expectedPairings(f).find(
    (p) => p.home === row.home_user_id && p.away === row.away_user_id,
  );
  if (pairing === undefined) {
    throw new Error(`row ${row.id} is not a pairing of the fixture`);
  }
  return {
    id: row.id,
    round: pairing.round,
    homeUserId: row.home_user_id,
    awayUserId: row.away_user_id,
    status: row.status,
    gamesHome: row.games_home,
    gamesAway: row.games_away,
    gamesDraw: row.games_draw,
    reportedBy: row.reported_by,
    reportedAt: row.reported_at,
    editedByAdminAt: row.edited_by_admin_at,
  };
}

// What GET /matches must list: every pairing in round, then pair order, with
// its stored row.
export async function expectedMatchList(f: PoolFixture): Promise<MatchView[]> {
  const rows = await readMatchRows(f.draftId);
  return expectedPairings(f).map((p) => {
    const row = rows.find(
      (r) => r.home_user_id === p.home && r.away_user_id === p.away,
    );
    if (row === undefined) {
      throw new Error(`no row for ${p.home} vs ${p.away}`);
    }
    return viewOf(f, row);
  });
}

// Creates the matches of the fixture (if missing) and gives a result to
// all of them but `leavePending` (M10-T29, D-086: the tournament is done
// when every match has a result). Results are written in D1 directly: a 2-0
// win of the home player, reported by them; with `notPlayed`, the status
// not_played instead. Returns the stored rows.
export async function finishFixtureMatches(
  f: PoolFixture,
  options: { leavePending?: number; notPlayed?: boolean } = {},
): Promise<MatchRow[]> {
  await ensureFixtureMatches(f);
  const rows = await readMatchRows(f.draftId);
  const leavePending = options.leavePending ?? 0;
  if (leavePending > rows.length) {
    throw new Error(`only ${String(rows.length)} matches`);
  }
  const now = Date.now();
  for (const row of rows.slice(leavePending)) {
    const stmt =
      options.notPlayed === true
        ? env.DB.prepare(
            `UPDATE matches SET status = 'not_played', games_home = NULL,
               games_away = NULL, games_draw = NULL, reported_by = ?,
               reported_at = ? WHERE id = ?`,
          )
        : env.DB.prepare(
            `UPDATE matches SET status = 'reported', games_home = 2,
               games_away = 0, games_draw = 0, reported_by = ?,
               reported_at = ? WHERE id = ?`,
          );
    await stmt.bind(row.home_user_id, now, row.id).run();
  }
  return readMatchRows(f.draftId);
}
