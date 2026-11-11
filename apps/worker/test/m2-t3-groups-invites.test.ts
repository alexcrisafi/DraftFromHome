import { fakeDiscordProfile } from "@mtg-draft/fakes";
import { discordAvatarUrl } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  callApi,
  loginAs,
  sessionCookieHeader,
  sha256Base64Url,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";

// Acceptance tests for M2-T3: groups, members and invites (requirements:
// Gruppi e ruoli; design: API dell'app, Permessi e sicurezza > Regole;
// D-035, DEV-002, A-018).
//
// - POST /api/groups {name} -> 201 GroupView. The creator is owner and member.
// - GET /api/groups/:id -> 200 for members. A missing group and a group of
//   which the caller is not a member give the same 404 {error:"not_found"}.
// - POST /api/groups/:id/invites -> 201 {token, url, expiresAt}. The token is
//   32 random bytes in base64url; D1 stores only its SHA-256. Valid 7 days,
//   usable by several people (A-018).
// - POST /api/invites/:token/join -> 200 {groupId, draftId}; idempotent.
//   draftId is null for a plain invite (M10-T37, D-095).
// - DELETE /api/groups/:id/invites/:token -> 204 by the group owner or the
//   invite creator; another member gets 403 {error:"forbidden"} (DEV-002).
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names, and counts are filtered by group or user.

const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_LIFETIME_MS = 7 * DAY_MS;
// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;
// 32 bytes in base64url without padding.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type MemberView = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
};

type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: MemberView[];
  channel: {
    linked: boolean;
    status: "ok" | "invalid" | null;
    guildId: string | null;
    channelId: string | null;
  };
  drafts: unknown[];
};

type InviteView = { token: string; url: string; expiresAt: number };

type GroupRow = {
  id: string;
  name: string;
  owner_user_id: string;
  discord_guild_id: string | null;
  discord_channel_id: string | null;
  webhook_id: string | null;
  webhook_token: string | null;
  webhook_status: string;
  created_at: number;
};

type MemberRow = { group_id: string; user_id: string; joined_at: number };

type InviteRow = {
  token: string;
  group_id: string;
  created_by: string;
  expires_at: number;
  revoked_at: number | null;
  draft_id: null;
};

// ---- API ------------------------------------------------------------------

function postGroup(
  options: Omit<ApiRequestOptions, "method">,
): Promise<Response> {
  return callApi("/api/groups", { ...options, method: "POST" });
}

function getGroup(user: TestUser, groupId: string): Promise<Response> {
  return callApi(`/api/groups/${encodeURIComponent(groupId)}`, {
    cookie: user.cookie,
  });
}

function postInvite(user: TestUser, groupId: string): Promise<Response> {
  return callApi(`/api/groups/${encodeURIComponent(groupId)}/invites`, {
    method: "POST",
    cookie: user.cookie,
  });
}

function joinRequest(
  token: string,
  cookie: string | undefined,
): Promise<Response> {
  const path = `/api/invites/${encodeURIComponent(token)}/join`;
  return callApi(
    path,
    cookie === undefined ? { method: "POST" } : { method: "POST", cookie },
  );
}

function join(user: TestUser, token: string): Promise<Response> {
  return joinRequest(token, user.cookie);
}

function revoke(
  user: TestUser,
  groupId: string,
  token: string,
): Promise<Response> {
  return callApi(
    `/api/groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(token)}`,
    { method: "DELETE", cookie: user.cookie },
  );
}

async function createGroup(owner: TestUser, name: string): Promise<GroupView> {
  const res = await postGroup({ cookie: owner.cookie, json: { name } });
  expect(res.status).toBe(201);
  return (await res.json()) as GroupView;
}

async function createInvite(
  user: TestUser,
  groupId: string,
): Promise<InviteView> {
  const res = await postInvite(user, groupId);
  expect(res.status).toBe(201);
  return (await res.json()) as InviteView;
}

async function joinOk(user: TestUser, token: string, groupId: string) {
  const res = await join(user, token);
  expect(res.status).toBe(200);
  // M10-T37 (D-095): a plain invite gives draftId null.
  expect(await res.json()).toEqual({ groupId, draftId: null });
}

// Creates a group owned by `owner` with every user of `members` joined.
async function groupWithMembers(
  owner: TestUser,
  name: string,
  members: TestUser[],
): Promise<GroupView> {
  const group = await createGroup(owner, name);
  const invite = await createInvite(owner, group.id);
  for (const member of members) {
    await joinOk(member, invite.token, group.id);
  }
  return group;
}

// ---- Expectations ---------------------------------------------------------

function memberView(user: TestUser): MemberView {
  const discord = fakeDiscordProfile(user.username);
  return {
    userId: user.userId,
    username: discord.username,
    displayName: discord.global_name,
    avatar: discord.avatar,
    avatarUrl: discordAvatarUrl(discord.id, discord.avatar),
  };
}

function byUserId(a: MemberView, b: MemberView): number {
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

function sortedMembers(members: MemberView[]): MemberView[] {
  return [...members].sort(byUserId);
}

async function expectMembers(
  viewer: TestUser,
  groupId: string,
  users: TestUser[],
): Promise<void> {
  const res = await getGroup(viewer, groupId);
  expect(res.status).toBe(200);
  const view = (await res.json()) as GroupView;
  expect(sortedMembers(view.members)).toEqual(
    sortedMembers(users.map(memberView)),
  );
}

async function expectJsonError(
  res: Response,
  status: number,
  error: string,
  label?: string,
): Promise<void> {
  expect(res.status, label).toBe(status);
  expect(await res.json(), label).toEqual({ error });
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

function randomBase64UrlToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

// ---- D1 -------------------------------------------------------------------

async function groupRow(id: string): Promise<GroupRow | null> {
  return env.DB.prepare("SELECT * FROM groups WHERE id = ?")
    .bind(id)
    .first<GroupRow>();
}

async function groupCountOwnedBy(userId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM groups WHERE owner_user_id = ?",
  )
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function memberRows(groupId: string): Promise<MemberRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT group_id, user_id, joined_at FROM group_members WHERE group_id = ?",
  )
    .bind(groupId)
    .all<MemberRow>();
  return results;
}

async function membershipRowsOf(userId: string): Promise<MemberRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT group_id, user_id, joined_at FROM group_members WHERE user_id = ?",
  )
    .bind(userId)
    .all<MemberRow>();
  return results;
}

async function inviteRows(groupId: string): Promise<InviteRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM group_invites WHERE group_id = ?",
  )
    .bind(groupId)
    .all<InviteRow>();
  return results;
}

async function inviteRowFor(rawToken: string): Promise<InviteRow | null> {
  return env.DB.prepare("SELECT * FROM group_invites WHERE token = ?")
    .bind(await sha256Base64Url(rawToken))
    .first<InviteRow>();
}

async function insertInvite(fields: {
  rawToken: string;
  groupId: string;
  createdBy: string;
  expiresAt: number;
  revokedAt?: number;
}): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO group_invites (token, group_id, created_by, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      await sha256Base64Url(fields.rawToken),
      fields.groupId,
      fields.createdBy,
      fields.expiresAt,
      fields.revokedAt ?? null,
    )
    .run();
}

// ---- Tests ----------------------------------------------------------------

describe("M2-T3 groups, members and invites", () => {
  it("M2-T3-AC1: POST /api/groups creates the group; the creator is owner and member", async () => {
    const owner = await loginAs("t3_ac1_owner");

    const before = Date.now();
    const res = await postGroup({
      cookie: owner.cookie,
      json: { name: "  Friday Cube  " },
    });
    const after = Date.now();

    expect(res.status).toBe(201);
    const view = (await res.json()) as GroupView;
    expect(view).toEqual({
      id: expect.any(String),
      name: "Friday Cube",
      ownerUserId: owner.userId,
      members: [memberView(owner)],
      channel: { linked: false, status: null, guildId: null, channelId: null },
      drafts: [],
    });
    expect(view.id).not.toBe("");

    const row = await groupRow(view.id);
    expect(row).toMatchObject({
      id: view.id,
      name: "Friday Cube",
      owner_user_id: owner.userId,
      discord_guild_id: null,
      discord_channel_id: null,
      webhook_id: null,
      webhook_token: null,
    });
    expectRecent(row?.created_at ?? 0, before, after);

    const members = await memberRows(view.id);
    expect(members).toEqual([
      {
        group_id: view.id,
        user_id: owner.userId,
        joined_at: expect.any(Number),
      },
    ]);
    expectRecent(members[0]?.joined_at ?? 0, before, after);

    const got = await getGroup(owner, view.id);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(view);
  });

  it("M2-T3-AC1: an invalid group name is 400 and creates no group", async () => {
    const owner = await loginAs("t3_ac1_badname");

    const cases: [string, ApiRequestOptions][] = [
      ["empty", { json: { name: "" } }],
      ["only spaces", { json: { name: "   " } }],
      ["61 characters", { json: { name: "x".repeat(61) } }],
      ["number", { json: { name: 42 } }],
      ["null", { json: { name: null } }],
      ["missing field", { json: {} }],
      ["not an object", { json: ["Friday Cube"] }],
      ["malformed JSON", { rawBody: '{"name": "Friday' }],
    ];
    for (const [label, options] of cases) {
      const res = await postGroup({ ...options, cookie: owner.cookie });
      await expectJsonError(res, 400, "invalid_request", label);
    }
    expect(await groupCountOwnedBy(owner.userId)).toBe(0);

    // The limits: 1 and 60 characters after trimming.
    for (const name of ["A", "y".repeat(60), `   ${"z".repeat(60)}   `]) {
      const res = await postGroup({ cookie: owner.cookie, json: { name } });
      expect(res.status, name).toBe(201);
      expect(((await res.json()) as GroupView).name).toBe(name.trim());
    }
    expect(await groupCountOwnedBy(owner.userId)).toBe(3);
  });

  it("M2-T3-AC1: POST /api/groups without session is 401", async () => {
    const cases: [string, string | undefined][] = [
      ["no cookie", undefined],
      ["unknown token", sessionCookieHeader(crypto.randomUUID())],
    ];
    const before = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM groups",
    ).first<{ n: number }>();

    for (const [label, cookie] of cases) {
      const body = { name: "No Session Cube" };
      const res = await postGroup(
        cookie === undefined ? { json: body } : { cookie, json: body },
      );
      await expectJsonError(res, 401, "unauthorized", label);
    }

    const after = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM groups",
    ).first<{ n: number }>();
    expect(after?.n).toBe(before?.n);
  });

  it("M2-T3-AC1: the group view never exposes the webhook id or token", async () => {
    const owner = await loginAs("t3_ac1_channel");
    const group = await createGroup(owner, "Channel Cube");

    const webhookId = "SENTINEL-WEBHOOK-ID-5f0c2a";
    const webhookToken = "SENTINEL-WEBHOOK-TOKEN-9d41be";
    await env.DB.prepare(
      "UPDATE groups SET discord_guild_id = ?, discord_channel_id = ?, webhook_id = ?, webhook_token = ?, webhook_status = 'invalid' WHERE id = ?",
    )
      .bind(
        "111111111111111111",
        "222222222222222222",
        webhookId,
        webhookToken,
        group.id,
      )
      .run();

    const res = await getGroup(owner, group.id);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(webhookId);
    expect(text).not.toContain(webhookToken);
    expect(text.toLowerCase()).not.toContain("webhook");
    expect(JSON.parse(text)).toEqual({
      id: group.id,
      name: "Channel Cube",
      ownerUserId: owner.userId,
      members: [memberView(owner)],
      channel: {
        linked: true,
        status: "invalid",
        guildId: "111111111111111111",
        channelId: "222222222222222222",
      },
      drafts: [],
    });
  });

  it("M2-T3-AC2: an invite has a long random token with a 7-day expiry, and D1 stores only its hash", async () => {
    const owner = await loginAs("t3_ac2_inviter");
    const group = await createGroup(owner, "Invite Cube");

    const before = Date.now();
    const res = await postInvite(owner, group.id);
    const after = Date.now();

    expect(res.status).toBe(201);
    const invite = (await res.json()) as InviteView;
    expect(Object.keys(invite).sort()).toEqual(["expiresAt", "token", "url"]);
    expect(invite.token).toMatch(TOKEN_PATTERN);
    expect(invite.url).toBe(`${BASE_URL}/invite/${invite.token}`);
    expect(typeof invite.expiresAt).toBe("number");
    expectRecent(
      invite.expiresAt,
      before + INVITE_LIFETIME_MS,
      after + INVITE_LIFETIME_MS,
    );

    // A second invite gets a different token.
    const second = await createInvite(owner, group.id);
    expect(second.token).toMatch(TOKEN_PATTERN);
    expect(second.token).not.toBe(invite.token);

    // D1 has the SHA-256 of each token, never the token itself.
    const row = await inviteRowFor(invite.token);
    expect(row).toEqual({
      token: await sha256Base64Url(invite.token),
      group_id: group.id,
      created_by: owner.userId,
      expires_at: invite.expiresAt,
      revoked_at: null,
      // M10-T37 (D-095): a plain invite is not linked to a draft.
      draft_id: null,
    });
    const rows = await inviteRows(group.id);
    expect(rows).toHaveLength(2);
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(invite.token);
    expect(stored).not.toContain(second.token);

    // The stored value is not a usable link.
    const outsider = await loginAs("t3_ac2_hash_user");
    await expectJsonError(
      await join(outsider, row?.token ?? ""),
      404,
      "not_found",
    );
    expect(await membershipRowsOf(outsider.userId)).toEqual([]);
  });

  it("M2-T3-AC2: joining with an invite link adds the user to the group", async () => {
    const owner = await loginAs("t3_ac2_host");
    const guest = await loginAs("t3_ac2_guest");
    const third = await loginAs("t3_ac2_third");
    const group = await createGroup(owner, "Join Cube");
    const invite = await createInvite(owner, group.id);

    // Not a member yet.
    await expectJsonError(await getGroup(guest, group.id), 404, "not_found");

    const before = Date.now();
    await joinOk(guest, invite.token, group.id);
    const after = Date.now();

    const rows = await membershipRowsOf(guest.userId);
    expect(rows).toEqual([
      {
        group_id: group.id,
        user_id: guest.userId,
        joined_at: expect.any(Number),
      },
    ]);
    expectRecent(rows[0]?.joined_at ?? 0, before, after);

    await expectMembers(guest, group.id, [owner, guest]);
    await expectMembers(owner, group.id, [owner, guest]);

    // The same link works for more people (A-018).
    await joinOk(third, invite.token, group.id);
    await expectMembers(third, group.id, [owner, guest, third]);

    // The owner does not change.
    const view = (await (await getGroup(third, group.id)).json()) as GroupView;
    expect(view.ownerUserId).toBe(owner.userId);
  });

  it("M2-T3-AC2: a member can create invites and the link works", async () => {
    const owner = await loginAs("t3_ac2_m_owner");
    const member = await loginAs("t3_ac2_m_member");
    const friend = await loginAs("t3_ac2_m_friend");
    const group = await groupWithMembers(owner, "Member Invite Cube", [member]);

    const invite = await createInvite(member, group.id);
    expect(invite.token).toMatch(TOKEN_PATTERN);
    expect((await inviteRowFor(invite.token))?.created_by).toBe(member.userId);

    await joinOk(friend, invite.token, group.id);
    await expectMembers(friend, group.id, [owner, member, friend]);
  });

  it("M2-T3-AC2: a non-member cannot create invites (404)", async () => {
    const owner = await loginAs("t3_ac2_nm_owner");
    const outsider = await loginAs("t3_ac2_nm_outsider");
    const group = await createGroup(owner, "Closed Cube");

    await expectJsonError(
      await postInvite(outsider, group.id),
      404,
      "not_found",
    );
    await expectJsonError(
      await postInvite(owner, crypto.randomUUID()),
      404,
      "not_found",
    );
    expect(await inviteRows(group.id)).toEqual([]);
    expect(await membershipRowsOf(outsider.userId)).toEqual([]);
  });

  it("M2-T3-AC2: join without session is 401 and adds nobody", async () => {
    const owner = await loginAs("t3_ac2_ns_owner");
    const group = await createGroup(owner, "No Session Join Cube");
    const invite = await createInvite(owner, group.id);

    for (const cookie of [
      undefined,
      sessionCookieHeader(crypto.randomUUID()),
    ]) {
      await expectJsonError(
        await joinRequest(invite.token, cookie),
        401,
        "unauthorized",
      );
    }
    expect(await memberRows(group.id)).toHaveLength(1);
  });

  it("M2-T3-AC3: an unknown, malformed or expired token is 404 and adds nobody", async () => {
    const owner = await loginAs("t3_ac3_owner");
    const user = await loginAs("t3_ac3_user");
    const group = await createGroup(owner, "Expiry Cube");

    const expiredToken = randomBase64UrlToken();
    await insertInvite({
      rawToken: expiredToken,
      groupId: group.id,
      createdBy: owner.userId,
      expiresAt: Date.now() - 1_000,
    });

    const cases: [string, string][] = [
      ["unknown token", randomBase64UrlToken()],
      ["too short", "abc"],
      ["invalid characters", "not a token!"],
      ["too long", "x".repeat(200)],
      ["expired", expiredToken],
    ];
    for (const [label, token] of cases) {
      await expectJsonError(await join(user, token), 404, "not_found", label);
    }
    expect(await membershipRowsOf(user.userId)).toEqual([]);
    await expectJsonError(await getGroup(user, group.id), 404, "not_found");

    // A valid invite of the same group still works.
    const valid = await createInvite(owner, group.id);
    await joinOk(user, valid.token, group.id);
    await expectMembers(user, group.id, [owner, user]);
  });

  it("M2-T3-AC4: a non-member gets the same 404 as for a missing group", async () => {
    const owner = await loginAs("t3_ac4_owner");
    const outsider = await loginAs("t3_ac4_outsider");
    const group = await createGroup(owner, "Private Cube");
    // The outsider is a member of another group.
    await createGroup(outsider, "Outsider Cube");

    const existing = await getGroup(outsider, group.id);
    const missing = await getGroup(outsider, crypto.randomUUID());

    expect(existing.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(existing.headers.get("content-type")).toBe(
      missing.headers.get("content-type"),
    );
    const existingBody = await existing.text();
    const missingBody = await missing.text();
    expect(existingBody).toBe(missingBody);
    expect(JSON.parse(existingBody)).toEqual({ error: "not_found" });

    // The member sees the group.
    expect((await getGroup(owner, group.id)).status).toBe(200);
  });

  it("M2-T3-AC5: joining the same group twice does not duplicate the membership", async () => {
    const owner = await loginAs("t3_ac5_owner");
    const guest = await loginAs("t3_ac5_guest");
    const group = await createGroup(owner, "Twice Cube");
    const invite = await createInvite(owner, group.id);
    const other = await createInvite(owner, group.id);

    await joinOk(guest, invite.token, group.id);
    const [first] = await membershipRowsOf(guest.userId);
    expect(first).toBeDefined();

    // Same link again, then a different link of the same group.
    await joinOk(guest, invite.token, group.id);
    await joinOk(guest, other.token, group.id);

    expect(await membershipRowsOf(guest.userId)).toEqual([first]);
    expect(await memberRows(group.id)).toHaveLength(2);
    await expectMembers(guest, group.id, [owner, guest]);
  });

  it("M2-T3-AC5: the owner joining their own invite stays a single member", async () => {
    const owner = await loginAs("t3_ac5_self");
    const group = await createGroup(owner, "Self Join Cube");
    const invite = await createInvite(owner, group.id);
    const [ownerRow] = await memberRows(group.id);

    await joinOk(owner, invite.token, group.id);

    expect(await memberRows(group.id)).toEqual([ownerRow]);
    const res = await getGroup(owner, group.id);
    expect(res.status).toBe(200);
    const view = (await res.json()) as GroupView;
    expect(view.ownerUserId).toBe(owner.userId);
    expect(view.members).toEqual([memberView(owner)]);
  });

  it("M2-T3-AC6: a revoked invite answers 404 on join", async () => {
    const owner = await loginAs("t3_ac6_owner");
    const guest = await loginAs("t3_ac6_guest");
    const group = await createGroup(owner, "Revoke Cube");
    const invite = await createInvite(owner, group.id);

    const before = Date.now();
    const res = await revoke(owner, group.id, invite.token);
    const after = Date.now();
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const row = await inviteRowFor(invite.token);
    expect(row?.revoked_at).toEqual(expect.any(Number));
    expectRecent(row?.revoked_at ?? 0, before, after);

    await expectJsonError(await join(guest, invite.token), 404, "not_found");
    expect(await membershipRowsOf(guest.userId)).toEqual([]);

    // Revoking again is a no-op.
    const again = await revoke(owner, group.id, invite.token);
    expect(again.status).toBe(204);
    expect((await inviteRowFor(invite.token))?.revoked_at).toBe(
      row?.revoked_at,
    );

    // Another invite of the group still works.
    const fresh = await createInvite(owner, group.id);
    await joinOk(guest, fresh.token, group.id);
  });

  it("M2-T3-AC6: the invite creator and the group owner can revoke a member's invite", async () => {
    const owner = await loginAs("t3_ac6_who_owner");
    const member = await loginAs("t3_ac6_who_member");
    const friend = await loginAs("t3_ac6_who_friend");
    const group = await groupWithMembers(owner, "Who Revokes Cube", [member]);

    // The creator revokes their own invite.
    const own = await createInvite(member, group.id);
    expect((await revoke(member, group.id, own.token)).status).toBe(204);
    await expectJsonError(await join(friend, own.token), 404, "not_found");

    // The owner revokes an invite created by another member.
    const members = await createInvite(member, group.id);
    expect((await revoke(owner, group.id, members.token)).status).toBe(204);
    await expectJsonError(await join(friend, members.token), 404, "not_found");

    expect(await membershipRowsOf(friend.userId)).toEqual([]);
  });

  it("M2-T3-AC6: a plain member cannot revoke someone else's invite (403)", async () => {
    const owner = await loginAs("t3_ac6_pm_owner");
    const creator = await loginAs("t3_ac6_pm_creator");
    const plain = await loginAs("t3_ac6_pm_plain");
    const newcomer = await loginAs("t3_ac6_pm_newcomer");
    const group = await groupWithMembers(owner, "Plain Member Cube", [
      creator,
      plain,
    ]);

    const creatorsInvite = await createInvite(creator, group.id);
    const ownersInvite = await createInvite(owner, group.id);

    for (const invite of [creatorsInvite, ownersInvite]) {
      await expectJsonError(
        await revoke(plain, group.id, invite.token),
        403,
        "forbidden",
      );
      expect((await inviteRowFor(invite.token))?.revoked_at).toBeNull();
    }

    // The invite still works.
    await joinOk(newcomer, creatorsInvite.token, group.id);
    await expectMembers(newcomer, group.id, [owner, creator, plain, newcomer]);
  });

  it("M2-T3-AC6: a non-member, or a token of another group, cannot revoke (404)", async () => {
    const owner = await loginAs("t3_ac6_x_owner");
    const outsider = await loginAs("t3_ac6_x_outsider");
    const guest = await loginAs("t3_ac6_x_guest");
    const group = await createGroup(owner, "First Cube");
    const otherGroup = await createGroup(owner, "Second Cube");
    const invite = await createInvite(owner, group.id);
    const otherInvite = await createInvite(owner, otherGroup.id);

    // Not a member of the group.
    await expectJsonError(
      await revoke(outsider, group.id, invite.token),
      404,
      "not_found",
    );
    expect((await inviteRowFor(invite.token))?.revoked_at).toBeNull();

    // The token belongs to another group, even for the owner of both.
    await expectJsonError(
      await revoke(owner, group.id, otherInvite.token),
      404,
      "not_found",
    );
    expect((await inviteRowFor(otherInvite.token))?.revoked_at).toBeNull();

    // Without session.
    const noSession = await callApi(
      `/api/groups/${group.id}/invites/${invite.token}`,
      { method: "DELETE" },
    );
    await expectJsonError(noSession, 401, "unauthorized");
    expect((await inviteRowFor(invite.token))?.revoked_at).toBeNull();

    // Both invites still work.
    await joinOk(guest, invite.token, group.id);
    await joinOk(guest, otherInvite.token, otherGroup.id);
  });
});
