import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  callApi,
  loginAs,
  sha256Base64Url,
  type TestUser,
} from "./helpers/auth";
import {
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
} from "./helpers/draft-seed";
import { TRI } from "./helpers/pool-fixture";

// Acceptance tests for M10-T37 «Invita al draft», server side (D-095;
// design: Modello dati, API dell'app, Permessi e sicurezza).
//
// Contract the implementer must meet (M10-T37 plan):
// - Migration 0009 adds `group_invites.draft_id TEXT NULL` (REFERENCES
//   drafts (id) ON DELETE SET NULL). Plain invites keep draft_id NULL.
// - POST /api/drafts/:id/invites, no body. No session 401
//   {error:"unauthorized"}; not a member of the draft's group or unknown id
//   404 {error:"not_found"}; status other than lobby 409
//   {error:"draft_not_open"}. 201 {token, url, expiresAt}, the same shape,
//   token, lifetime (7 days) and url (`<APP_BASE_URL>/invite/<token>`) as
//   POST /api/groups/:id/invites. The row has group_id = the draft's group,
//   draft_id = the draft, created_by = the caller. Revoke stays
//   DELETE /api/groups/:groupId/invites/:token.
// - GET /api/invites/:token (session): 404 not_found when unknown, expired
//   or revoked; 200 {groupId, draftId, member}. draftId is the linked draft
//   only when it still exists in the invite's group, else null; member says
//   whether the caller is already in the group. No side effect.
// - POST /api/invites/:token/join -> 200 {groupId, draftId}, with the same
//   draftId rule (any draft status). Plain invites give draftId null.
// - Deleting a draft (M10-T20) nulls group_invites.draft_id in the delete
//   batch (DRAFT_NULLED_TABLES): the invite keeps working for the playgroup.
//
// D1 is isolated per file, not per test (D-019): every test has its own tag.

const PREFIX = "m10t37";
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_LIFETIME_MS = 7 * DAY_MS;
const CLOCK_SLACK_MS = 5_000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type InviteView = { token: string; url: string; expiresAt: number };
type InviteInfo = { groupId: string; draftId: string | null; member: boolean };
type JoinView = { groupId: string; draftId: string | null };

type InviteRow = {
  token: string;
  group_id: string;
  created_by: string;
  expires_at: number;
  revoked_at: number | null;
  draft_id: string | null;
};

type Fixture = {
  admin: TestUser;
  member: TestUser;
  guest: TestUser;
  groupId: string;
  draftId: string;
};

// ---- Fixtures -------------------------------------------------------------

// A group with `admin` (owner) and `member`; a draft of the group in
// `status` with admin as its admin and joined player; `guest` is in no group.
async function setup(
  tag: string,
  status: DraftStatus = "lobby",
): Promise<Fixture> {
  const admin = await loginAs(`${PREFIX}_${tag}_admin`);
  const member = await loginAs(`${PREFIX}_${tag}_member`);
  const guest = await loginAs(`${PREFIX}_${tag}_guest`);
  const groupId = await insertGroup(env.DB, `G ${tag}`, admin.userId, [
    member.userId,
  ]);
  const started = status === "running" || status === "done";
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status,
    config: TRI,
    cards: testCube(`${PREFIX}${tag}`, 40),
    // TRI seats 3 players once started; in setup and lobby only the admin.
    seats: started
      ? [admin.userId, member.userId, guest.userId]
      : [admin.userId],
  });
  return { admin, member, guest, groupId, draftId };
}

// Another group with its own lobby draft, `outsider` as owner and admin.
async function otherGroup(
  tag: string,
): Promise<{ outsider: TestUser; groupId: string; draftId: string }> {
  const outsider = await loginAs(`${PREFIX}_${tag}_outsider`);
  const groupId = await insertGroup(env.DB, `Other ${tag}`, outsider.userId);
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: outsider.userId,
    status: "lobby",
    config: TRI,
    cards: testCube(`${PREFIX}${tag}o`, 40),
    seats: [outsider.userId],
  });
  return { outsider, groupId, draftId };
}

// ---- API ------------------------------------------------------------------

function enc(value: string): string {
  return encodeURIComponent(value);
}

function postDraftInvite(
  cookie: string | undefined,
  draftId: string,
  json?: unknown,
): Promise<Response> {
  const path = `/api/drafts/${enc(draftId)}/invites`;
  const options: Parameters<typeof callApi>[1] = { method: "POST" };
  if (cookie !== undefined) {
    options.cookie = cookie;
  }
  if (json !== undefined) {
    options.json = json;
  }
  return callApi(path, options);
}

async function createDraftInvite(
  user: TestUser,
  draftId: string,
): Promise<InviteView> {
  const res = await postDraftInvite(user.cookie, draftId);
  expect(res.status, "POST /api/drafts/:id/invites").toBe(201);
  return (await res.json()) as InviteView;
}

async function createGroupInvite(
  user: TestUser,
  groupId: string,
): Promise<InviteView> {
  const res = await callApi(`/api/groups/${enc(groupId)}/invites`, {
    method: "POST",
    cookie: user.cookie,
  });
  expect(res.status, "POST /api/groups/:id/invites").toBe(201);
  return (await res.json()) as InviteView;
}

function getInvite(
  cookie: string | undefined,
  token: string,
): Promise<Response> {
  const path = `/api/invites/${enc(token)}`;
  return callApi(path, cookie === undefined ? {} : { cookie });
}

function join(user: TestUser, token: string): Promise<Response> {
  return callApi(`/api/invites/${enc(token)}/join`, {
    method: "POST",
    cookie: user.cookie,
  });
}

async function joinOk(user: TestUser, token: string): Promise<JoinView> {
  const res = await join(user, token);
  expect(res.status, "POST /api/invites/:token/join").toBe(200);
  return (await res.json()) as JoinView;
}

function getDraft(user: TestUser, draftId: string): Promise<Response> {
  return callApi(`/api/drafts/${enc(draftId)}`, { cookie: user.cookie });
}

function deleteDraft(user: TestUser, draftId: string): Promise<Response> {
  return callApi(`/api/drafts/${enc(draftId)}`, {
    method: "DELETE",
    cookie: user.cookie,
  });
}

function revoke(
  user: TestUser,
  groupId: string,
  token: string,
): Promise<Response> {
  return callApi(`/api/groups/${enc(groupId)}/invites/${enc(token)}`, {
    method: "DELETE",
    cookie: user.cookie,
  });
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

// ---- D1 -------------------------------------------------------------------

async function inviteRowFor(rawToken: string): Promise<InviteRow | null> {
  return env.DB.prepare("SELECT * FROM group_invites WHERE token = ?")
    .bind(await sha256Base64Url(rawToken))
    .first<InviteRow>();
}

async function inviteCountFor(groupId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM group_invites WHERE group_id = ?",
  )
    .bind(groupId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function isMember(groupId: string, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 AS one FROM group_members WHERE group_id = ? AND user_id = ?",
  )
    .bind(groupId, userId)
    .first<{ one: number }>();
  return row !== null;
}

// A draft-linked invite row written with SQL (expired, revoked or with a
// draft of another group).
async function insertDraftInvite(fields: {
  rawToken: string;
  groupId: string;
  draftId: string;
  createdBy: string;
  expiresAt: number;
  revokedAt?: number;
}): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO group_invites (token, group_id, created_by, expires_at, revoked_at, draft_id) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      await sha256Base64Url(fields.rawToken),
      fields.groupId,
      fields.createdBy,
      fields.expiresAt,
      fields.revokedAt ?? null,
      fields.draftId,
    )
    .run();
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

// ---- AC1 ------------------------------------------------------------------

describe("M10-T37 draft invite: create (AC1)", () => {
  it("M10-T37-AC1: migration 0009 adds group_invites.draft_id, nullable", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name, \"notnull\" AS not_null FROM pragma_table_info('group_invites')",
    ).all<{ name: string; not_null: number }>();
    const column = results.find((row) => row.name === "draft_id");
    expect(column, "group_invites.draft_id").toBeDefined();
    expect(column?.not_null).toBe(0);
  });

  it("M10-T37-AC1: a member creates a draft invite in lobby: 201 {token, url, expiresAt}, row linked to the draft", async () => {
    const f = await setup("ac1create");

    const before = Date.now();
    const res = await postDraftInvite(f.member.cookie, f.draftId);
    const after = Date.now();

    expect(res.status).toBe(201);
    const invite = (await res.json()) as InviteView;
    expect(Object.keys(invite).sort()).toEqual(["expiresAt", "token", "url"]);
    expect(invite.token).toMatch(TOKEN_PATTERN);
    expect(invite.url).toBe(`${BASE_URL}/invite/${invite.token}`);
    expect(invite.expiresAt).toBeGreaterThanOrEqual(
      before + INVITE_LIFETIME_MS - CLOCK_SLACK_MS,
    );
    expect(invite.expiresAt).toBeLessThanOrEqual(
      after + INVITE_LIFETIME_MS + CLOCK_SLACK_MS,
    );

    const row = await inviteRowFor(invite.token);
    expect(row).toEqual({
      token: await sha256Base64Url(invite.token),
      group_id: f.groupId,
      created_by: f.member.userId,
      expires_at: invite.expiresAt,
      revoked_at: null,
      draft_id: f.draftId,
    });
  });

  it("M10-T37-AC1: the admin creates one too, and every tap makes a new invite", async () => {
    const f = await setup("ac1admin");
    const first = await createDraftInvite(f.admin, f.draftId);
    const second = await createDraftInvite(f.admin, f.draftId);
    expect(second.token).not.toBe(first.token);
    expect((await inviteRowFor(first.token))?.draft_id).toBe(f.draftId);
    expect((await inviteRowFor(second.token))?.draft_id).toBe(f.draftId);
    expect(await inviteCountFor(f.groupId)).toBe(2);
  });

  it("M10-T37-AC1: a plain group invite keeps draft_id NULL", async () => {
    const f = await setup("ac1plain");
    const invite = await createGroupInvite(f.admin, f.groupId);
    expect((await inviteRowFor(invite.token))?.draft_id).toBeNull();
  });

  it.each(["setup", "running", "done"] as const)(
    "M10-T37-AC1: a draft in %s gives 409 draft_not_open and no invite",
    async (status) => {
      const f = await setup(`ac1st${status}`, status);
      await expectJsonError(
        await postDraftInvite(f.admin.cookie, f.draftId),
        409,
        "draft_not_open",
      );
      expect(await inviteCountFor(f.groupId)).toBe(0);
    },
  );

  it("M10-T37-AC1: without a session 401 unauthorized and no invite", async () => {
    const f = await setup("ac1anon");
    await expectJsonError(
      await postDraftInvite(undefined, f.draftId),
      401,
      "unauthorized",
    );
    expect(await inviteCountFor(f.groupId)).toBe(0);
  });

  it("M10-T37-AC1: the draft invite is revoked like the others (creator: 204, then join 404)", async () => {
    const f = await setup("ac1revoke");
    const invite = await createDraftInvite(f.member, f.draftId);
    const res = await revoke(f.member, f.groupId, invite.token);
    expect(res.status).toBe(204);
    expect((await inviteRowFor(invite.token))?.revoked_at).not.toBeNull();
    await expectJsonError(await join(f.guest, invite.token), 404, "not_found");
    expect(await isMember(f.groupId, f.guest.userId)).toBe(false);
  });
});

// ---- AC2 ------------------------------------------------------------------

describe("M10-T37 draft invite: join (AC2)", () => {
  it("M10-T37-AC2: GET /api/invites/:token tells a non-member the group and the draft, without joining", async () => {
    const f = await setup("ac2info");
    const invite = await createDraftInvite(f.member, f.draftId);

    const res = await getInvite(f.guest.cookie, invite.token);
    expect(res.status).toBe(200);
    expect((await res.json()) as InviteInfo).toEqual({
      groupId: f.groupId,
      draftId: f.draftId,
      member: false,
    });
    expect(await isMember(f.groupId, f.guest.userId)).toBe(false);
  });

  it("M10-T37-AC2: a non-member joins with the draft invite: 200 {groupId, draftId}, then sees the lobby and can join it", async () => {
    const f = await setup("ac2join");
    const invite = await createDraftInvite(f.member, f.draftId);

    expect(await joinOk(f.guest, invite.token)).toEqual({
      groupId: f.groupId,
      draftId: f.draftId,
    });
    expect(await isMember(f.groupId, f.guest.userId)).toBe(true);

    const draft = await getDraft(f.guest, f.draftId);
    expect(draft.status).toBe(200);
    expect(((await draft.json()) as { status: string }).status).toBe("lobby");

    const joined = await callApi(`/api/drafts/${enc(f.draftId)}/join`, {
      method: "POST",
      cookie: f.guest.cookie,
    });
    expect(joined.status, "«Partecipa» works after the invite").toBe(200);
  });

  it("M10-T37-AC2: a member opening the invite gets member: true and the draft; join is a no-op with the draft", async () => {
    const f = await setup("ac2member");
    const invite = await createDraftInvite(f.admin, f.draftId);

    const res = await getInvite(f.member.cookie, invite.token);
    expect(res.status).toBe(200);
    expect((await res.json()) as InviteInfo).toEqual({
      groupId: f.groupId,
      draftId: f.draftId,
      member: true,
    });

    expect(await joinOk(f.member, invite.token)).toEqual({
      groupId: f.groupId,
      draftId: f.draftId,
    });
    const { results } = await env.DB.prepare(
      "SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ?",
    )
      .bind(f.groupId, f.member.userId)
      .all();
    expect(results).toHaveLength(1);
  });

  it("M10-T37-AC2: a plain invite gives draftId null on GET and on join", async () => {
    const f = await setup("ac2plain");
    const invite = await createGroupInvite(f.admin, f.groupId);

    const res = await getInvite(f.guest.cookie, invite.token);
    expect(res.status).toBe(200);
    expect((await res.json()) as InviteInfo).toEqual({
      groupId: f.groupId,
      draftId: null,
      member: false,
    });
    expect(await joinOk(f.guest, invite.token)).toEqual({
      groupId: f.groupId,
      draftId: null,
    });
  });

  it("M10-T37-AC2: GET /api/invites/:token without a session gives 401 unauthorized", async () => {
    const f = await setup("ac2anon");
    const invite = await createDraftInvite(f.admin, f.draftId);
    await expectJsonError(
      await getInvite(undefined, invite.token),
      401,
      "unauthorized",
    );
  });
});

// ---- AC3 ------------------------------------------------------------------

describe("M10-T37 draft invite: draft gone or started, expired, revoked (AC3)", () => {
  it("M10-T37-AC3: after the draft is deleted the invite still joins the playgroup, with draftId null", async () => {
    const f = await setup("ac3deleted");
    const invite = await createDraftInvite(f.member, f.draftId);

    const deleted = await deleteDraft(f.admin, f.draftId);
    expect(deleted.status, "DELETE /api/drafts/:id").toBe(204);

    const row = await inviteRowFor(invite.token);
    expect(row, "the invite survives the delete").not.toBeNull();
    expect(row?.draft_id).toBeNull();
    expect(row?.revoked_at).toBeNull();

    const info = await getInvite(f.guest.cookie, invite.token);
    expect(info.status).toBe(200);
    expect((await info.json()) as InviteInfo).toEqual({
      groupId: f.groupId,
      draftId: null,
      member: false,
    });
    expect(await joinOk(f.guest, invite.token)).toEqual({
      groupId: f.groupId,
      draftId: null,
    });
    expect(await isMember(f.groupId, f.guest.userId)).toBe(true);
  });

  it("M10-T37-AC3: DRAFT_NULLED_TABLES lists group_invites, apart from DRAFT_CHILD_TABLES", async () => {
    const mod = (await import("../src/drafts/delete-store")) as {
      DRAFT_CHILD_TABLES?: unknown;
      DRAFT_NULLED_TABLES?: unknown;
    };
    expect(mod.DRAFT_NULLED_TABLES).toEqual(["group_invites"]);
    expect(mod.DRAFT_CHILD_TABLES).not.toContain("group_invites");
  });

  it("M10-T37-AC3: after the start the invite joins and still points to the draft page", async () => {
    // The invite was made in lobby; the draft has started since. A running
    // draft is seeded directly, so its seats are consistent.
    const f = await setup("ac3started", "running");
    const late = await loginAs(`${PREFIX}_ac3started_late`);
    const rawToken = randomToken();
    await insertDraftInvite({
      rawToken,
      groupId: f.groupId,
      draftId: f.draftId,
      createdBy: f.member.userId,
      expiresAt: Date.now() + DAY_MS,
    });

    expect(await joinOk(late, rawToken)).toEqual({
      groupId: f.groupId,
      draftId: f.draftId,
    });
    const draft = await getDraft(late, f.draftId);
    expect(draft.status, "the draft page loads for the new member").toBe(200);
  });

  it("M10-T37-AC3: an expired draft invite gives 404 on GET and on join, and nobody joins", async () => {
    const f = await setup("ac3expired");
    const rawToken = randomToken();
    await insertDraftInvite({
      rawToken,
      groupId: f.groupId,
      draftId: f.draftId,
      createdBy: f.admin.userId,
      expiresAt: Date.now() - 1000,
    });
    await expectJsonError(
      await getInvite(f.guest.cookie, rawToken),
      404,
      "not_found",
    );
    await expectJsonError(await join(f.guest, rawToken), 404, "not_found");
    expect(await isMember(f.groupId, f.guest.userId)).toBe(false);
  });

  it("M10-T37-AC3: a revoked draft invite gives 404 on GET and on join, and nobody joins", async () => {
    const f = await setup("ac3revoked");
    const rawToken = randomToken();
    await insertDraftInvite({
      rawToken,
      groupId: f.groupId,
      draftId: f.draftId,
      createdBy: f.admin.userId,
      expiresAt: Date.now() + DAY_MS,
      revokedAt: Date.now() - 1000,
    });
    await expectJsonError(
      await getInvite(f.guest.cookie, rawToken),
      404,
      "not_found",
    );
    await expectJsonError(await join(f.guest, rawToken), 404, "not_found");
    expect(await isMember(f.groupId, f.guest.userId)).toBe(false);
  });

  it("M10-T37-AC3: an unknown token gives 404 not_found on GET", async () => {
    const f = await setup("ac3unknown");
    await expectJsonError(
      await getInvite(f.guest.cookie, randomToken()),
      404,
      "not_found",
    );
    await expectJsonError(
      await getInvite(f.guest.cookie, "not-a-token"),
      404,
      "not_found",
    );
  });
});

// ---- AC4 ------------------------------------------------------------------

describe("M10-T37 draft invite: privacy (AC4)", () => {
  it("M10-T37-AC4: a non-member still gets 404 on the draft, also holding a draft invite he has not used", async () => {
    const f = await setup("ac4private");
    await createDraftInvite(f.member, f.draftId);
    await expectJsonError(await getDraft(f.guest, f.draftId), 404, "not_found");
  });

  it("M10-T37-AC4: a non-member cannot create an invite for the draft: 404 not_found, no row", async () => {
    const f = await setup("ac4create");
    const other = await otherGroup("ac4create");
    await expectJsonError(
      await postDraftInvite(other.outsider.cookie, f.draftId),
      404,
      "not_found",
    );
    await expectJsonError(
      await postDraftInvite(f.member.cookie, crypto.randomUUID()),
      404,
      "not_found",
    );
    expect(await inviteCountFor(f.groupId)).toBe(0);
  });

  it("M10-T37-AC4: the invite is always for the draft's group; a body asking another group is ignored or refused", async () => {
    const f = await setup("ac4body");
    const other = await otherGroup("ac4body");
    const res = await postDraftInvite(f.member.cookie, f.draftId, {
      groupId: other.groupId,
      draftId: other.draftId,
    });
    expect([201, 400]).toContain(res.status);
    expect(await inviteCountFor(other.groupId)).toBe(0);
    if (res.status === 201) {
      const invite = (await res.json()) as InviteView;
      const row = await inviteRowFor(invite.token);
      expect(row?.group_id).toBe(f.groupId);
      expect(row?.draft_id).toBe(f.draftId);
    }
  });

  it("M10-T37-AC4: joining with a draft invite gives no access to drafts of other groups", async () => {
    const f = await setup("ac4cross");
    const other = await otherGroup("ac4cross");
    const invite = await createDraftInvite(f.member, f.draftId);

    await joinOk(f.guest, invite.token);
    expect((await getDraft(f.guest, f.draftId)).status).toBe(200);
    await expectJsonError(
      await getDraft(f.guest, other.draftId),
      404,
      "not_found",
    );
    expect(await isMember(other.groupId, f.guest.userId)).toBe(false);
  });

  it("M10-T37-AC4: an invite row pointing to a draft of another group never returns that draft", async () => {
    const f = await setup("ac4mixed");
    const other = await otherGroup("ac4mixed");
    const rawToken = randomToken();
    await insertDraftInvite({
      rawToken,
      groupId: f.groupId,
      draftId: other.draftId,
      createdBy: f.admin.userId,
      expiresAt: Date.now() + DAY_MS,
    });

    const info = await getInvite(f.guest.cookie, rawToken);
    expect(info.status).toBe(200);
    expect((await info.json()) as InviteInfo).toEqual({
      groupId: f.groupId,
      draftId: null,
      member: false,
    });
    expect(await joinOk(f.guest, rawToken)).toEqual({
      groupId: f.groupId,
      draftId: null,
    });
    expect(await isMember(other.groupId, f.guest.userId)).toBe(false);
    await expectJsonError(
      await getDraft(f.guest, other.draftId),
      404,
      "not_found",
    );
  });
});
