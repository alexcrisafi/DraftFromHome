// Drafts in D1 (M3-T2, M4-T1, M10-T6; design: Modello dati, Motore del
// draft > Avvio; D-036, D-039, D-050, DEV-013).
import { discordAvatarUrl, PLAYER_LIMITS } from "@mtg-draft/shared";
import { and, asc, count, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  cubeCards,
  draftPlayers,
  drafts,
  groupMembers,
  groups,
  users,
} from "../db/schema";

export type Draft = typeof drafts.$inferSelect;

// Statuses in which the configuration can still change (D-036).
export const EDITABLE_STATUSES = ["setup", "lobby"] as const;

export async function insertDraft(db: D1Database, draft: Draft): Promise<void> {
  await drizzle(db).insert(drafts).values(draft);
}

// The draft when `userId` is a member of its group; undefined when the draft
// does not exist or the user is not a member, so callers answer the same 404.
export async function findDraftForMember(
  db: D1Database,
  draftId: string,
  userId: string,
): Promise<Draft | undefined> {
  const [row] = await drizzle(db)
    .select({ draft: drafts })
    .from(drafts)
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, drafts.groupId),
        eq(groupMembers.userId, userId),
      ),
    )
    .where(eq(drafts.id, draftId))
    .limit(1);
  return row?.draft;
}

// The name of a draft's group (DEV-017), for the draft responses.
export async function findGroupName(
  db: D1Database,
  groupId: string,
): Promise<string> {
  const [row] = await drizzle(db)
    .select({ name: groups.name })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return row?.name ?? "";
}

export type DraftPatch = Partial<
  Pick<
    Draft,
    | "adminPlays"
    | "status"
    | "packsPerPlayer"
    | "packSize"
    | "picksPerPass"
    | "name"
  >
>;

// Applies `patch` only while the draft is in one of the `from` statuses
// (default: not started). Returns the updated draft, or undefined when the
// draft left those statuses in the meantime. With `from` ["setup"] it is the
// compare-and-swap of the registrations opening (A-049).
export async function updateDraftBeforeStart(
  db: D1Database,
  draftId: string,
  patch: DraftPatch,
  from: readonly (typeof EDITABLE_STATUSES)[number][] = EDITABLE_STATUSES,
): Promise<Draft | undefined> {
  const [row] = await drizzle(db)
    .update(drafts)
    .set(patch)
    .where(and(eq(drafts.id, draftId), inArray(drafts.status, [...from])))
    .returning();
  return row;
}

// Found cards of the cube: rows with an image (D-036).
export async function countFoundCards(
  db: D1Database,
  draftId: string,
): Promise<number> {
  const [row] = await drizzle(db)
    .select({ found: count() })
    .from(cubeCards)
    .where(and(eq(cubeCards.draftId, draftId), isNotNull(cubeCards.imageUrl)));
  return row?.found ?? 0;
}

export type DraftSummary = {
  id: string;
  status: Draft["status"];
  cubeName: string | null;
  name: string | null;
  adminUserId: string;
  createdAt: number;
};

// Every draft of the group, newest first.
export async function listGroupDrafts(
  db: D1Database,
  groupId: string,
): Promise<DraftSummary[]> {
  return drizzle(db)
    .select({
      id: drafts.id,
      status: drafts.status,
      cubeName: drafts.cubeName,
      name: drafts.name,
      adminUserId: drafts.adminUserId,
      createdAt: drafts.createdAt,
    })
    .from(drafts)
    .where(eq(drafts.groupId, groupId))
    .orderBy(desc(drafts.createdAt), desc(drafts.id));
}

// Card indexes of the found cards, ascending: the list buildPacks gets
// (D-029, D-036).
export async function foundCardIdxs(
  db: D1Database,
  draftId: string,
): Promise<number[]> {
  const rows = await drizzle(db)
    .select({ cardIdx: cubeCards.cardIdx })
    .from(cubeCards)
    .where(and(eq(cubeCards.draftId, draftId), isNotNull(cubeCards.imageUrl)))
    .orderBy(asc(cubeCards.cardIdx));
  return rows.map((row) => row.cardIdx);
}

export type DraftPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  seatNo: number | null;
  joinedAt: number;
};

// How many rows draft_players has for the draft (the joined members before
// the start).
export async function countDraftPlayers(
  db: D1Database,
  draftId: string,
): Promise<number> {
  const [row] = await drizzle(db)
    .select({ joined: count() })
    .from(draftPlayers)
    .where(eq(draftPlayers.draftId, draftId));
  return row?.joined ?? 0;
}

// The joined players with their user data. Seats are NULL before the start
// and all set after it, so one order gives joined_at, user_id before the
// start and seat_no after it.
export async function listDraftPlayers(
  db: D1Database,
  draftId: string,
): Promise<DraftPlayer[]> {
  const rows = await drizzle(db)
    .select({
      userId: draftPlayers.userId,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      discordId: users.discordId,
      seatNo: draftPlayers.seatNo,
      joinedAt: draftPlayers.joinedAt,
    })
    .from(draftPlayers)
    .innerJoin(users, eq(users.id, draftPlayers.userId))
    .where(eq(draftPlayers.draftId, draftId))
    .orderBy(
      asc(draftPlayers.seatNo),
      asc(draftPlayers.joinedAt),
      asc(draftPlayers.userId),
    );
  return rows.map(({ discordId, ...player }) => ({
    ...player,
    avatarUrl: discordAvatarUrl(discordId, player.avatar),
  }));
}

// Adds the user to the lobby: only while the draft is in the lobby and has
// fewer than PLAYER_LIMITS.max joined (A-046). A repeat join changes nothing.
// True when a row was written.
export async function joinDraft(
  db: D1Database,
  draftId: string,
  userId: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO draft_players (draft_id, user_id, seat_no, joined_at)
       SELECT ?1, ?2, NULL, ?3
       WHERE EXISTS (
         SELECT 1 FROM drafts
         WHERE id = ?1 AND status = 'lobby'
           AND (SELECT COUNT(*) FROM draft_players WHERE draft_id = ?1) < ?4
       )`,
    )
    .bind(draftId, userId, now, PLAYER_LIMITS.max)
    .run();
  return result.meta.changes > 0;
}

// Removes the user from the draft while it is not started. A repeat leave
// changes nothing.
export async function leaveDraft(
  db: D1Database,
  draftId: string,
  userId: string,
): Promise<void> {
  const [setup, lobby] = EDITABLE_STATUSES;
  await db
    .prepare(
      `DELETE FROM draft_players
       WHERE draft_id = ?1 AND user_id = ?2
         AND EXISTS (SELECT 1 FROM drafts WHERE id = ?1 AND status IN (?3, ?4))`,
    )
    .bind(draftId, userId, setup, lobby)
    .run();
}

export type DraftStart = {
  seed: string;
  startedAt: number;
  adminPlays: 0 | 1;
  seats: readonly { userId: string; seatNo: number }[];
};

// Starts the draft in one batch that acts as a compare-and-swap (D-039).
// The draft becomes running only if it is still in the lobby with the
// configuration, cube sync and joined players read by the caller (`draft`,
// `start.seats`); drafts.players becomes the seat count (D-050) and the seats
// are written only if that update happened. False, with nothing written,
// when anything changed.
export async function startDraftBatch(
  db: D1Database,
  draft: Draft,
  start: DraftStart,
): Promise<boolean> {
  const userIds = JSON.stringify(start.seats.map((seat) => seat.userId));
  const seats = JSON.stringify(
    start.seats.map((seat) => [seat.userId, seat.seatNo]),
  );
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE drafts SET status = 'running', seed = ?2, started_at = ?3, admin_plays = ?4,
           players = ?6
         WHERE id = ?1 AND status = 'lobby' AND cube_synced_at = ?5
           AND packs_per_player = ?7 AND pack_size = ?8
           AND picks_per_pass = ?9
           AND (SELECT COUNT(*) FROM draft_players WHERE draft_id = ?1) = ?10
           AND NOT EXISTS (
             SELECT 1 FROM draft_players
             WHERE draft_id = ?1 AND user_id NOT IN (SELECT value FROM json_each(?11))
           )`,
      )
      .bind(
        draft.id,
        start.seed,
        start.startedAt,
        start.adminPlays,
        draft.cubeSyncedAt,
        start.seats.length,
        draft.packsPerPlayer,
        draft.packSize,
        draft.picksPerPass,
        start.seats.length,
        userIds,
      ),
    db
      .prepare(
        `UPDATE draft_players SET seat_no = s.seat
         FROM (
           SELECT json_extract(value, '$[0]') AS uid, json_extract(value, '$[1]') AS seat
           FROM json_each(?3)
         ) AS s
         WHERE draft_players.draft_id = ?1 AND draft_players.user_id = s.uid
           AND EXISTS (
             SELECT 1 FROM drafts WHERE id = ?1 AND status = 'running' AND seed = ?2
           )`,
      )
      .bind(draft.id, start.seed, seats),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}

// Who a channel message mentions: the seated players with their Discord id
// and time zone (design: Messaggi nel canale; A-001), by seat.
export type SeatRecipient = {
  seatNo: number;
  discordId: string;
  timeZone: string;
  // The display name, else the username.
  displayName: string;
};

export async function listSeatRecipients(
  db: D1Database,
  draftId: string,
): Promise<SeatRecipient[]> {
  const rows = await drizzle(db)
    .select({
      seatNo: draftPlayers.seatNo,
      discordId: users.discordId,
      timeZone: users.timezone,
      displayName: users.displayName,
      username: users.username,
    })
    .from(draftPlayers)
    .innerJoin(users, eq(users.id, draftPlayers.userId))
    .where(
      and(eq(draftPlayers.draftId, draftId), isNotNull(draftPlayers.seatNo)),
    )
    .orderBy(asc(draftPlayers.seatNo));
  return rows.flatMap((row) =>
    row.seatNo === null
      ? []
      : [
          {
            seatNo: row.seatNo,
            discordId: row.discordId,
            timeZone: row.timeZone,
            displayName: row.displayName ?? row.username,
          },
        ],
  );
}
