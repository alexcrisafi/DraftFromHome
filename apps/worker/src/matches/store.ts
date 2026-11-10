// Matches in D1 (M7-T2, M7-T3; design: Mazzi, partite e classifica >
// Risultati; A-002, D-043). A player's write is conditioned on the match
// being pending, so the first of two reports wins (A-002); the admin's write
// is not.
import { roundRobin } from "@mtg-draft/engine";
import type { MatchResult } from "@mtg-draft/shared";
import { and, eq, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { drafts, groupMembers, matches } from "../db/schema";
import type { Draft, DraftPlayer } from "../drafts/store";
import { seatedUserIds } from "./schedule";

export type Match = typeof matches.$inferSelect;

// A match in the API.
export type MatchView = {
  id: string;
  round: number;
  homeUserId: string;
  awayUserId: string;
  status: Match["status"];
  gamesHome: number | null;
  gamesAway: number | null;
  gamesDraw: number | null;
  reportedBy: string | null;
  reportedAt: number | null;
  editedByAdminAt: number | null;
};

// The match and its draft when `userId` is a member of the draft's group;
// undefined when the match does not exist or the user is not a member, so
// callers answer the same 404.
export async function findMatchForMember(
  db: D1Database,
  matchId: string,
  userId: string,
): Promise<{ match: Match; draft: Draft } | undefined> {
  const [row] = await drizzle(db)
    .select({ match: matches, draft: drafts })
    .from(matches)
    .innerJoin(drafts, eq(drafts.id, matches.draftId))
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, drafts.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .where(eq(matches.id, matchId))
    .limit(1);
  return row;
}

export async function listMatches(
  db: D1Database,
  draftId: string,
): Promise<Match[]> {
  return drizzle(db).select().from(matches).where(eq(matches.draftId, draftId));
}

async function findMatch(db: D1Database, matchId: string): Promise<Match> {
  const [row] = await drizzle(db)
    .select()
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);
  if (row === undefined) {
    throw new Error("match disappeared");
  }
  return row;
}

// The outcome of a player's write: the saved match when it was still
// pending, else the match as it is.
export type PlayerWrite =
  { ok: true; match: Match } | { ok: false; match: Match };

async function playerWrite(
  db: D1Database,
  matchId: string,
  userId: string,
  set: Partial<Match>,
): Promise<PlayerWrite> {
  const [row] = await drizzle(db)
    .update(matches)
    .set(set)
    .where(
      and(
        eq(matches.id, matchId),
        eq(matches.status, "pending"),
        or(eq(matches.homeUserId, userId), eq(matches.awayUserId, userId)),
      ),
    )
    .returning();
  return row === undefined
    ? { ok: false, match: await findMatch(db, matchId) }
    : { ok: true, match: row };
}

async function adminWrite(
  db: D1Database,
  matchId: string,
  set: Partial<Match>,
): Promise<Match> {
  const [row] = await drizzle(db)
    .update(matches)
    .set(set)
    .where(eq(matches.id, matchId))
    .returning();
  if (row === undefined) {
    throw new Error("match disappeared");
  }
  return row;
}

export function reportAsPlayer(
  db: D1Database,
  matchId: string,
  userId: string,
  result: MatchResult,
  now: number,
): Promise<PlayerWrite> {
  return playerWrite(db, matchId, userId, {
    status: "reported",
    ...result,
    reportedBy: userId,
    reportedAt: now,
  });
}

// Keeps reported_by and reported_at.
export function reportAsAdmin(
  db: D1Database,
  matchId: string,
  result: MatchResult,
  now: number,
): Promise<Match> {
  return adminWrite(db, matchId, {
    status: "reported",
    ...result,
    editedByAdminAt: now,
  });
}

const NO_GAMES = { gamesHome: null, gamesAway: null, gamesDraw: null };

export function notPlayedAsPlayer(
  db: D1Database,
  matchId: string,
  userId: string,
  now: number,
): Promise<PlayerWrite> {
  return playerWrite(db, matchId, userId, {
    status: "not_played",
    ...NO_GAMES,
    reportedBy: userId,
    reportedAt: now,
  });
}

export function notPlayedAsAdmin(
  db: D1Database,
  matchId: string,
  now: number,
): Promise<Match> {
  return adminWrite(db, matchId, {
    status: "not_played",
    ...NO_GAMES,
    editedByAdminAt: now,
  });
}

export function pairKey(home: string, away: string): string {
  return JSON.stringify([home, away]);
}

// Round and list position of each pairing of the seated players: the round
// is not stored, it is recomputed (D-043).
export type Rounds = Map<string, { round: number; order: number }>;

export function roundsOf(
  players: readonly Pick<DraftPlayer, "userId" | "seatNo">[],
): Rounds {
  return new Map(
    roundRobin(seatedUserIds(players)).map((p, order) => [
      pairKey(p.home, p.away),
      { round: p.round, order },
    ]),
  );
}

function positionOf(
  rounds: Rounds,
  match: Match,
): { round: number; order: number } {
  const position = rounds.get(pairKey(match.homeUserId, match.awayUserId));
  if (position === undefined) {
    throw new Error("match is not a pairing of the draft");
  }
  return position;
}

export function matchView(match: Match, rounds: Rounds): MatchView {
  return {
    id: match.id,
    round: positionOf(rounds, match).round,
    homeUserId: match.homeUserId,
    awayUserId: match.awayUserId,
    status: match.status,
    gamesHome: match.gamesHome,
    gamesAway: match.gamesAway,
    gamesDraw: match.gamesDraw,
    reportedBy: match.reportedBy,
    reportedAt: match.reportedAt,
    editedByAdminAt: match.editedByAdminAt,
  };
}

// The matches in round, then pair order.
export function sortedMatchViews(
  list: readonly Match[],
  rounds: Rounds,
): MatchView[] {
  return [...list]
    .sort((a, b) => positionOf(rounds, a).order - positionOf(rounds, b).order)
    .map((m) => matchView(m, rounds));
}
