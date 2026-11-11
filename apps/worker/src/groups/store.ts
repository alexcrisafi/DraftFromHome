// Groups, members and invites in D1 (M2-T3; design: Modello dati; D-035,
// DEV-002, A-018).
import { discordAvatarUrl } from "@mtg-draft/shared";
import { and, asc, eq, gt, isNull, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { INVITE_LIFETIME_MS } from "../config";
import {
  drafts,
  groupInvites,
  groupMembers,
  groups,
  users,
} from "../db/schema";
import { hashToken, randomToken } from "../auth/tokens";
import { listGroupDrafts, type DraftSummary } from "../drafts/store";

export type Group = typeof groups.$inferSelect;

export type MemberView = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
};

// The group's channel as members see it (M10-T5-AC5): the Discord guild and
// channel ids only when linked, null when Discord gave none.
export type ChannelView = {
  linked: boolean;
  status: "ok" | "invalid" | null;
  guildId: string | null;
  channelId: string | null;
};

// What GET /api/groups/:id returns. Never the webhook id or token.
export type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: MemberView[];
  channel: ChannelView;
  // Every draft of the group, newest first (D-036).
  drafts: DraftSummary[];
};

// Only the group owner links or changes the channel, with OAuth or plan B
// (D-055). The single place for the rule.
export function canManageChannel(group: Group, userId: string): boolean {
  return group.ownerUserId === userId;
}

// Only the group owner renames the group (D-068, A-065).
export function canRenameGroup(group: Group, userId: string): boolean {
  return group.ownerUserId === userId;
}

// Sets the group name (already validated by the route).
export async function renameGroup(
  db: D1Database,
  group: Group,
  name: string,
): Promise<Group> {
  await drizzle(db).update(groups).set({ name }).where(eq(groups.id, group.id));
  return { ...group, name };
}

// Creates the group with its owner as the first member.
export async function createGroup(
  db: D1Database,
  ownerUserId: string,
  name: string,
  now: number = Date.now(),
): Promise<Group> {
  const group: Group = {
    id: crypto.randomUUID(),
    name,
    ownerUserId,
    discordGuildId: null,
    discordChannelId: null,
    webhookId: null,
    webhookToken: null,
    webhookStatus: "ok",
    createdAt: now,
  };
  const orm = drizzle(db);
  await orm.batch([
    orm.insert(groups).values(group),
    orm
      .insert(groupMembers)
      .values({ groupId: group.id, userId: ownerUserId, joinedAt: now }),
  ]);
  return group;
}

// The group's linked channel with the encrypted token, for the Worker's own
// sends only (D-044); undefined when the group does not exist.
export type GroupChannel = Pick<
  Group,
  "id" | "webhookId" | "webhookToken" | "webhookStatus"
>;

export async function findGroupChannel(
  db: D1Database,
  groupId: string,
): Promise<GroupChannel | undefined> {
  const [row] = await drizzle(db)
    .select({
      id: groups.id,
      webhookId: groups.webhookId,
      webhookToken: groups.webhookToken,
      webhookStatus: groups.webhookStatus,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return row;
}

// A member to mention in the «iscrizioni aperte» message (D-058, A-049).
export type OpenRecipient = { discordId: string; timeZone: string };

// The group's members except `adminUserId`, the first `limit` by date of
// joining the group, then by user id (A-050).
export async function listOpenRecipients(
  db: D1Database,
  groupId: string,
  adminUserId: string,
  limit: number,
): Promise<OpenRecipient[]> {
  return drizzle(db)
    .select({ discordId: users.discordId, timeZone: users.timezone })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(
      and(
        eq(groupMembers.groupId, groupId),
        ne(groupMembers.userId, adminUserId),
      ),
    )
    .orderBy(asc(groupMembers.joinedAt), asc(groupMembers.userId))
    .limit(limit);
}

// What GET /api/groups returns for each group (DEV-006).
export type GroupListItem = { id: string; name: string; ownerUserId: string };

// The groups of which `userId` is a member, in the order they were joined,
// then by group id.
export async function listMemberGroups(
  db: D1Database,
  userId: string,
): Promise<GroupListItem[]> {
  return drizzle(db)
    .select({
      id: groups.id,
      name: groups.name,
      ownerUserId: groups.ownerUserId,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(eq(groupMembers.userId, userId))
    .orderBy(asc(groupMembers.joinedAt), asc(groups.id));
}

// The group when `userId` is one of its members; undefined when the group
// does not exist or the user is not a member, so callers answer the same 404.
export async function findMemberGroup(
  db: D1Database,
  groupId: string,
  userId: string,
): Promise<Group | undefined> {
  const [row] = await drizzle(db)
    .select({ group: groups })
    .from(groups)
    .innerJoin(
      groupMembers,
      and(eq(groupMembers.groupId, groups.id), eq(groupMembers.userId, userId)),
    )
    .where(eq(groups.id, groupId))
    .limit(1);
  return row?.group;
}

export async function groupView(
  db: D1Database,
  group: Group,
): Promise<GroupView> {
  const memberRows = await drizzle(db)
    .select({
      userId: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      discordId: users.discordId,
    })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(eq(groupMembers.groupId, group.id))
    .orderBy(asc(groupMembers.joinedAt), asc(groupMembers.userId));
  const members: MemberView[] = memberRows.map(({ discordId, ...member }) => ({
    ...member,
    avatarUrl: discordAvatarUrl(discordId, member.avatar),
  }));
  const linked = group.webhookId !== null;
  const channel: ChannelView = linked
    ? {
        linked,
        status: group.webhookStatus,
        guildId: group.discordGuildId,
        channelId: group.discordChannelId,
      }
    : { linked, status: null, guildId: null, channelId: null };
  return {
    id: group.id,
    name: group.name,
    ownerUserId: group.ownerUserId,
    members,
    channel,
    drafts: await listGroupDrafts(db, group.id),
  };
}

export type GroupWebhook = {
  webhookId: string;
  // Encrypted with encryptWebhookToken, never the plaintext token.
  encryptedToken: string;
  guildId: string | null;
  channelId: string;
};

// Links the group's channel (M2-T4, D-044): replaces any previous webhook and
// marks the channel ok. Returns the updated group.
export async function saveGroupWebhook(
  db: D1Database,
  group: Group,
  webhook: GroupWebhook,
): Promise<Group> {
  const fields = {
    webhookId: webhook.webhookId,
    webhookToken: webhook.encryptedToken,
    discordGuildId: webhook.guildId,
    discordChannelId: webhook.channelId,
    webhookStatus: "ok" as const,
  };
  await drizzle(db).update(groups).set(fields).where(eq(groups.id, group.id));
  return { ...group, ...fields };
}

// Marks the channel invalid after Discord answered 404 for `webhookId`
// (design: Rate limit, step 3; M5-T4). Only while the group still uses that
// webhook: a channel linked again in the meantime stays ok.
export async function markGroupWebhookInvalid(
  db: D1Database,
  groupId: string,
  webhookId: string,
): Promise<void> {
  await drizzle(db)
    .update(groups)
    .set({ webhookStatus: "invalid" })
    .where(and(eq(groups.id, groupId), eq(groups.webhookId, webhookId)));
}

export type NewInvite = {
  // Raw token for the link. D1 stores only its hash.
  token: string;
  expiresAt: number;
};

export async function createInvite(
  db: D1Database,
  groupId: string,
  createdBy: string,
  now: number = Date.now(),
  draftId: string | null = null,
): Promise<NewInvite> {
  const token = randomToken();
  const expiresAt = now + INVITE_LIFETIME_MS;
  await drizzle(db)
    .insert(groupInvites)
    .values({
      token: await hashToken(token),
      groupId,
      createdBy,
      expiresAt,
      draftId,
    });
  return { token, expiresAt };
}

// The group of an invite that is neither revoked nor expired, and its draft
// when that draft still exists in the same group (else null).
export async function findActiveInvite(
  db: D1Database,
  rawToken: string,
  now: number = Date.now(),
): Promise<{ groupId: string; draftId: string | null } | undefined> {
  const orm = drizzle(db);
  const [row] = await orm
    .select({ groupId: groupInvites.groupId, draftId: groupInvites.draftId })
    .from(groupInvites)
    .where(
      and(
        eq(groupInvites.token, await hashToken(rawToken)),
        isNull(groupInvites.revokedAt),
        gt(groupInvites.expiresAt, now),
      ),
    )
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  if (row.draftId === null) {
    return { groupId: row.groupId, draftId: null };
  }
  const [draft] = await orm
    .select({ id: drafts.id })
    .from(drafts)
    .where(and(eq(drafts.id, row.draftId), eq(drafts.groupId, row.groupId)))
    .limit(1);
  return { groupId: row.groupId, draftId: draft?.id ?? null };
}

export async function isGroupMember(
  db: D1Database,
  groupId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await drizzle(db)
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(
      and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)),
    )
    .limit(1);
  return row !== undefined;
}

// Adds the user to the group. A second join is a no-op.
export async function joinGroup(
  db: D1Database,
  groupId: string,
  userId: string,
  now: number = Date.now(),
): Promise<void> {
  await drizzle(db)
    .insert(groupMembers)
    .values({ groupId, userId, joinedAt: now })
    .onConflictDoNothing();
}

export type RevokeResult = "ok" | "not_found" | "forbidden";

// Revokes an invite of `group` (DEV-002). Allowed to the group owner and to
// the invite creator. Revoking a revoked invite is a no-op.
export async function revokeInvite(
  db: D1Database,
  group: Group,
  rawToken: string,
  userId: string,
  now: number = Date.now(),
): Promise<RevokeResult> {
  const orm = drizzle(db);
  const hash = await hashToken(rawToken);
  const [invite] = await orm
    .select({ createdBy: groupInvites.createdBy })
    .from(groupInvites)
    .where(
      and(eq(groupInvites.token, hash), eq(groupInvites.groupId, group.id)),
    )
    .limit(1);
  if (invite === undefined) {
    return "not_found";
  }
  if (userId !== group.ownerUserId && userId !== invite.createdBy) {
    return "forbidden";
  }
  await orm
    .update(groupInvites)
    .set({ revokedAt: now })
    .where(and(eq(groupInvites.token, hash), isNull(groupInvites.revokedAt)));
  return "ok";
}
