import type { DraftConfig } from "@mtg-draft/engine";
import { fakeDiscordProfile } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callApi, loginAs, type TestUser } from "./helpers/auth";
import { insertGroup, seedDraft, testCube } from "./helpers/draft-seed";

// Acceptance tests for M10-T21-AC1 and AC2, worker side: the API gives the
// URL of the Discord avatar (D-078, DEV-020, A-074).
//
// Contract:
// - `avatarUrl: string | null` next to `avatar` (kept) in:
//   GET and PUT /api/me; `members[]` of the GroupView (POST /api/groups,
//   GET and PATCH /api/groups/:id); `players[]` of GET
//   /api/drafts/:id/players and of the POST /api/drafts/:id/join answer.
// - avatarUrl = https://cdn.discordapp.com/avatars/{discord_id}/{avatar}.png?size=128
//   built at read time from users.discord_id and users.avatar
//   (discordAvatarUrl of @mtg-draft/shared). null without an avatar or with
//   an avatar that is not ^(a_)?[0-9a-f]{32}$. users.avatar refreshes at
//   every login (M2-T1), so the URL follows a new hash after a login.
// - discord_id never leaves as a field (no `discordId`, no `discord_id`):
//   it shows only inside avatarUrl.
// - Fake (fakes/src/users.ts): fakeDiscordProfile(name).avatar is a
//   deterministic 32-hex hash for names that start with FAKE_AVATAR_PREFIX
//   ("avatar"), null for every other name. Expected URLs are computed here
//   from the fake profile, never from the function under test.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names.

const CDN_AVATARS = "https://cdn.discordapp.com/avatars";
const HEX32 = /^[0-9a-f]{32}$/;
const OTHER_HASH = "fedcba9876543210fedcba9876543210";

const CONFIG: DraftConfig = {
  players: 0,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

type WithAvatar = {
  userId?: string;
  id?: string;
  avatar: string | null;
  avatarUrl?: string | null;
};

type GroupView = { id: string; members: (WithAvatar & { userId: string })[] };
type PlayersAnswer = { players: (WithAvatar & { userId: string })[] };

function urlFor(discordId: string, hash: string): string {
  return `${CDN_AVATARS}/${discordId}/${hash}.png?size=128`;
}

// The avatar hash the fake gives to `name`: asserted to be 32 hex.
function fakeHashOf(name: string): string {
  const avatar = fakeDiscordProfile(name).avatar;
  expect(
    avatar ?? "null",
    `fake profile of "${name}" has a 32-hex avatar (FAKE_AVATAR_PREFIX "avatar")`,
  ).toMatch(HEX32);
  return avatar as string;
}

function expectedUrlOf(name: string): string {
  return urlFor(fakeDiscordProfile(name).id, fakeHashOf(name));
}

async function okJson<T>(res: Response, status: number, what: string) {
  const text = await res.text();
  expect(res.status, `${what}: ${text}`).toBe(status);
  return JSON.parse(text) as T;
}

async function getMe(user: TestUser): Promise<WithAvatar> {
  return okJson<WithAvatar>(
    await callApi("/api/me", { cookie: user.cookie }),
    200,
    "GET /api/me",
  );
}

async function putMe(user: TestUser): Promise<WithAvatar> {
  return okJson<WithAvatar>(
    await callApi("/api/me", {
      method: "PUT",
      cookie: user.cookie,
      json: { timezone: "Europe/Rome" },
    }),
    200,
    "PUT /api/me",
  );
}

async function createGroup(owner: TestUser, name: string): Promise<GroupView> {
  return okJson<GroupView>(
    await callApi("/api/groups", {
      method: "POST",
      cookie: owner.cookie,
      json: { name },
    }),
    201,
    "POST /api/groups",
  );
}

async function getGroup(user: TestUser, groupId: string): Promise<GroupView> {
  return okJson<GroupView>(
    await callApi(`/api/groups/${groupId}`, { cookie: user.cookie }),
    200,
    "GET /api/groups/:id",
  );
}

async function renameGroup(
  owner: TestUser,
  groupId: string,
  name: string,
): Promise<GroupView> {
  return okJson<GroupView>(
    await callApi(`/api/groups/${groupId}`, {
      method: "PATCH",
      cookie: owner.cookie,
      json: { name },
    }),
    200,
    "PATCH /api/groups/:id",
  );
}

async function joinGroup(owner: TestUser, member: TestUser, groupId: string) {
  const invite = await okJson<{ token: string }>(
    await callApi(`/api/groups/${groupId}/invites`, {
      method: "POST",
      cookie: owner.cookie,
    }),
    201,
    "POST invite",
  );
  await okJson<unknown>(
    await callApi(`/api/invites/${invite.token}/join`, {
      method: "POST",
      cookie: member.cookie,
    }),
    200,
    "POST invite join",
  );
}

// A lobby draft (no players yet) in a group of `owner` and `members`.
async function lobbyDraft(
  tag: string,
  owner: TestUser,
  members: TestUser[],
): Promise<string> {
  const groupId = await insertGroup(
    env.DB,
    `M10-T21 ${tag}`,
    owner.userId,
    members.map((m) => m.userId),
  );
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: owner.userId,
    status: "lobby",
    config: CONFIG,
    cards: testCube(`m10t21${tag}`, 10),
    seats: [],
  });
  return draftId;
}

async function join(user: TestUser, draftId: string): Promise<PlayersAnswer> {
  return okJson<PlayersAnswer>(
    await callApi(`/api/drafts/${draftId}/join`, {
      method: "POST",
      cookie: user.cookie,
    }),
    200,
    "POST join",
  );
}

async function players(
  user: TestUser,
  draftId: string,
): Promise<PlayersAnswer> {
  return okJson<PlayersAnswer>(
    await callApi(`/api/drafts/${draftId}/players`, { cookie: user.cookie }),
    200,
    "GET players",
  );
}

function entryOf<T extends { userId: string }>(list: T[], user: TestUser): T {
  const entry = list.find((item) => item.userId === user.userId);
  if (entry === undefined) {
    throw new Error(`no entry for ${user.username}`);
  }
  return entry;
}

function expectAvatarUrl(
  entry: WithAvatar,
  expected: string | null,
  what: string,
): void {
  expect(entry, `${what} has avatarUrl`).toHaveProperty("avatarUrl");
  expect(entry.avatarUrl, what).toBe(expected);
}

async function setAvatarInDb(userId: string, avatar: string | null) {
  await env.DB.prepare("UPDATE users SET avatar = ? WHERE id = ?")
    .bind(avatar, userId)
    .run();
}

// No field named like the Discord id, at any depth.
function expectNoDiscordIdField(value: unknown, what: string): void {
  const keys: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node !== null && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        keys.push(key);
        walk(child);
      }
    }
  };
  walk(value);
  expect(
    keys.filter((key) => /discord_?id/i.test(key)),
    `${what}: no discord id field`,
  ).toEqual([]);
}

describe("M10-T21 avatarUrl in the API", () => {
  it("M10-T21-AC1: the fake gives a 32-hex avatar only to names starting with «avatar»", () => {
    expect(fakeDiscordProfile("avatar_t21_fake").avatar ?? "null").toMatch(
      HEX32,
    );
    expect(fakeDiscordProfile("avatar_t21_fake").avatar).toBe(
      fakeDiscordProfile("avatar_t21_fake").avatar,
    );
    expect(fakeDiscordProfile("avatar_t21_fake_b").avatar).not.toBe(
      fakeDiscordProfile("avatar_t21_fake").avatar,
    );
    expect(fakeDiscordProfile("plain_t21_fake").avatar).toBeNull();
    expect(fakeDiscordProfile("fake-user").avatar).toBeNull();
  });

  it("M10-T21-AC1: GET and PUT /api/me give avatarUrl on the Discord CDN, size 128, and keep avatar", async () => {
    const name = "avatar_t21_me";
    const user = await loginAs(name);
    const hash = fakeHashOf(name);

    for (const me of [await getMe(user), await putMe(user)]) {
      expect(me.avatar).toBe(hash);
      expectAvatarUrl(me, expectedUrlOf(name), "/api/me");
      expectNoDiscordIdField(me, "/api/me");
    }
  });

  it("M10-T21-AC1: the group members of POST, GET and PATCH /api/groups carry avatarUrl", async () => {
    const ownerName = "avatar_t21_gowner";
    const owner = await loginAs(ownerName);
    const plain = await loginAs("plain_t21_gmember");
    const pic = await loginAs("avatar_t21_gmember");

    const created = await createGroup(owner, "M10-T21 gruppo");
    expectAvatarUrl(
      entryOf(created.members, owner),
      expectedUrlOf(ownerName),
      "POST /api/groups owner",
    );

    await joinGroup(owner, plain, created.id);
    await joinGroup(owner, pic, created.id);

    const viewed = await getGroup(plain, created.id);
    const renamed = await renameGroup(owner, created.id, "M10-T21 rinominato");
    for (const [what, view] of [
      ["GET", viewed],
      ["PATCH", renamed],
    ] as const) {
      expect(view.members).toHaveLength(3);
      expectAvatarUrl(
        entryOf(view.members, owner),
        expectedUrlOf(ownerName),
        `${what} owner`,
      );
      expectAvatarUrl(
        entryOf(view.members, pic),
        expectedUrlOf("avatar_t21_gmember"),
        `${what} member with avatar`,
      );
      expectAvatarUrl(
        entryOf(view.members, plain),
        null,
        `${what} member without avatar`,
      );
      expectNoDiscordIdField(view, `${what} /api/groups/:id`);
    }
  });

  it("M10-T21-AC1: the players of the join answer and of GET /players carry avatarUrl", async () => {
    const adminName = "avatar_t21_padmin";
    const admin = await loginAs(adminName);
    const plain = await loginAs("plain_t21_pmember");
    const draftId = await lobbyDraft("players", admin, [plain]);

    const afterAdmin = await join(admin, draftId);
    expectAvatarUrl(
      entryOf(afterAdmin.players, admin),
      expectedUrlOf(adminName),
      "join answer, admin",
    );
    const afterPlain = await join(plain, draftId);
    expectAvatarUrl(
      entryOf(afterPlain.players, plain),
      null,
      "join answer, member without avatar",
    );

    const list = await players(plain, draftId);
    expect(list.players).toHaveLength(2);
    expectAvatarUrl(
      entryOf(list.players, admin),
      expectedUrlOf(adminName),
      "GET players, admin",
    );
    expectAvatarUrl(entryOf(list.players, plain), null, "GET players, member");
    expect(entryOf(list.players, admin).avatar).toBe(fakeHashOf(adminName));
    expectNoDiscordIdField(afterPlain, "join answer");
    expectNoDiscordIdField(list, "GET players");
  });

  it("M10-T21-AC1: avatarUrl follows users.avatar: a new hash shows at once, a login brings back Discord's hash", async () => {
    const name = "avatar_t21_refresh";
    const user = await loginAs(name);
    const discordId = fakeDiscordProfile(name).id;
    const draftId = await lobbyDraft("refresh", user, []);
    await join(user, draftId);

    await setAvatarInDb(user.userId, OTHER_HASH);
    expectAvatarUrl(
      await getMe(user),
      urlFor(discordId, OTHER_HASH),
      "/api/me with the new hash",
    );
    expectAvatarUrl(
      entryOf((await players(user, draftId)).players, user),
      urlFor(discordId, OTHER_HASH),
      "players with the new hash",
    );
    const animated = `a_${OTHER_HASH}`;
    await setAvatarInDb(user.userId, animated);
    expectAvatarUrl(
      await getMe(user),
      urlFor(discordId, animated),
      "/api/me with an animated hash (static png)",
    );

    // A login writes the profile of Discord again (M2-T1).
    const again = await loginAs(name);
    expectAvatarUrl(
      await getMe(again),
      expectedUrlOf(name),
      "/api/me after a new login",
    );
  });

  it("M10-T21-AC2: without an avatar avatarUrl is null in /api/me, members and players, and the Discord id does not show", async () => {
    const name = "plain_t21_none";
    const user = await loginAs(name);
    expect(fakeDiscordProfile(name).avatar).toBeNull();
    const discordId = fakeDiscordProfile(name).id;

    const meRes = await callApi("/api/me", { cookie: user.cookie });
    const meText = await meRes.text();
    expect(meRes.status).toBe(200);
    const me = JSON.parse(meText) as WithAvatar;
    expect(me.avatar).toBeNull();
    expectAvatarUrl(me, null, "/api/me");
    expect(meText).not.toContain(discordId);

    const group = await createGroup(user, "M10-T21 senza avatar");
    expectAvatarUrl(entryOf(group.members, user), null, "members");
    expect(JSON.stringify(group)).not.toContain(discordId);

    const draftId = await lobbyDraft("none", user, []);
    const answer = await join(user, draftId);
    expectAvatarUrl(entryOf(answer.players, user), null, "join answer");
    const list = await players(user, draftId);
    expectAvatarUrl(entryOf(list.players, user), null, "GET players");
    expect(JSON.stringify(list)).not.toContain(discordId);
  });

  it("M10-T21-AC2: a malformed hash in D1 gives avatarUrl null", async () => {
    const user = await loginAs("avatar_t21_malformed");
    const draftId = await lobbyDraft("malformed", user, []);
    await join(user, draftId);
    const group = await createGroup(user, "M10-T21 hash rotto");

    for (const bad of [
      "",
      "../../evil",
      `${OTHER_HASH}/../x`,
      OTHER_HASH.toUpperCase(),
      OTHER_HASH.slice(1),
      "avatar-hash",
    ]) {
      await setAvatarInDb(user.userId, bad);
      const label = JSON.stringify(bad);
      expectAvatarUrl(await getMe(user), null, `/api/me ${label}`);
      expectAvatarUrl(
        entryOf((await getGroup(user, group.id)).members, user),
        null,
        `members ${label}`,
      );
      expectAvatarUrl(
        entryOf((await players(user, draftId)).players, user),
        null,
        `players ${label}`,
      );
    }
  });
});
