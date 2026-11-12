import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import {
  apiRequest,
  callApp,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";
import {
  discordIdOf,
  discordRecorder,
  linkChannel,
  messagesFor,
  newMessagesSince,
  webhookIdOf,
  type ExecuteWebhookAnswer,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
} from "./helpers/draft-seed";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T38 AC1-AC3: the admin adds and removes players,
// and every new join sends a message to the group's channel (D-096, A-081,
// A-082; design: API dell'app, Permessi e sicurezza, Integrazione Discord >
// Messaggi nel canale; M10-T14-AC6).
//
// Contract (M10-T38 plan):
// - POST /api/drafts/:id/players {userId} (strict zod schema): 404
//   not_found (missing draft, caller not a member); 403 forbidden (member,
//   not the admin); 409 draft_started (running, done); 409 draft_not_open
//   (setup); 400 invalid_request (bad body, or userId not a member of the
//   draft's group); 409 draft_full (PLAYER_LIMITS.max joined); already
//   joined: 200 and nothing changes. Answer 200 {players}, as POST /join.
// - DELETE /api/drafts/:id/players/:userId: 404 / 403 as above; allowed in
//   setup and lobby; 409 draft_started after the start; not joined: 200.
//   Answer 200 {players}.
// - A new join (POST /join or POST /players that wrote a row) sends, in the
//   background, buildPlayerJoinedMessage / buildPlayerAddedMessage through
//   AppDeps.externalFetch, with silentAtNight on the joined user's time zone
//   (A-082). Repeats, leaves and removals send nothing (A-081). No channel:
//   no call. A webhook failure does not undo the join.
//
// D1 and the fake's message list are shared by the whole file (D-019):
// every test uses its own users, group and webhook id. callApp waits for the
// waitUntil work, so the message is in the fake when callApp returns.

const CONFIG: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};
const MAX_PLAYERS = 8;
const SUPPRESS_NOTIFICATIONS = 4096;

// ---- Fixtures ---------------------------------------------------------------

type Table = {
  tag: string;
  admin: TestUser;
  members: TestUser[];
  outsider: TestUser;
  groupId: string;
  webhookId: string | null;
};

async function seedTable(
  tag: string,
  options: { members?: number; channel?: boolean } = {},
): Promise<Table> {
  const admin = await loginAs(`m10t38_${tag}_admin`);
  const members: TestUser[] = [];
  for (let i = 0; i < (options.members ?? 3); i += 1) {
    members.push(await loginAs(`m10t38_${tag}_m${String(i)}`));
  }
  const outsider = await loginAs(`m10t38_${tag}_out`);
  // The outsider is in another group with the admin: still not a member of
  // this draft's group.
  await insertGroup(env.DB, `M10-T38 ${tag} other`, outsider.userId, [
    admin.userId,
  ]);
  const groupId = await insertGroup(
    env.DB,
    `M10-T38 ${tag}`,
    admin.userId,
    members.map((m) => m.userId),
  );
  const webhookId =
    options.channel === false ? null : await linkChannel(admin, groupId);
  return { tag, admin, members, outsider, groupId, webhookId };
}

let draftCounter = 0;

async function seedTableDraft(
  t: Table,
  options: {
    status?: DraftStatus;
    joined?: readonly TestUser[];
    name?: string | null;
    cubeName?: string | null;
  } = {},
): Promise<string> {
  draftCounter += 1;
  const status = options.status ?? "lobby";
  const started = status === "running" || status === "done";
  const joined = options.joined ?? [];
  const seats = joined.map((u) => u.userId);
  if (started && seats.length < 2) {
    seats.splice(0, seats.length, t.admin.userId, at(t.members, 0).userId);
  }
  const { draftId } = await seedDraft(env.DB, {
    groupId: t.groupId,
    adminId: t.admin.userId,
    status,
    config: CONFIG,
    cards: testCube(`m10t38${t.tag}d${String(draftCounter)}`, 20),
    seats,
  });
  await env.DB.prepare("UPDATE drafts SET name = ?, cube_name = ? WHERE id = ?")
    .bind(
      options.name === undefined ? "Draft del venerdì" : options.name,
      options.cubeName === undefined ? "Cubo di Alex" : options.cubeName,
      draftId,
    )
    .run();
  return draftId;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item ${String(index)}`);
  }
  return item;
}

// ---- API --------------------------------------------------------------------

function draftPath(draftId: string, suffix = ""): string {
  return `/api/drafts/${encodeURIComponent(draftId)}${suffix}`;
}

function call(
  user: TestUser,
  path: string,
  options: Omit<ApiRequestOptions, "cookie"> = {},
  deps: AppDeps = {},
): Promise<Response> {
  return callApp(apiRequest(path, { ...options, cookie: user.cookie }), deps);
}

function addPlayer(
  user: TestUser,
  draftId: string,
  json: unknown,
  deps: AppDeps = {},
): Promise<Response> {
  return call(
    user,
    draftPath(draftId, "/players"),
    { method: "POST", json },
    deps,
  );
}

function removePlayer(
  user: TestUser,
  draftId: string,
  userId: string,
  deps: AppDeps = {},
): Promise<Response> {
  return call(
    user,
    draftPath(draftId, `/players/${encodeURIComponent(userId)}`),
    { method: "DELETE" },
    deps,
  );
}

function join(
  user: TestUser,
  draftId: string,
  deps: AppDeps = {},
): Promise<Response> {
  return call(user, draftPath(draftId, "/join"), { method: "POST" }, deps);
}

function leave(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/join"), { method: "DELETE" });
}

async function playersText(draftId: string, user: TestUser): Promise<string> {
  const res = await call(user, draftPath(draftId, "/players"));
  expect(res.status, "GET players").toBe(200);
  return res.text();
}

type PlayerRow = { user_id: string; joined_at: number };

async function playerRows(draftId: string): Promise<PlayerRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT user_id, joined_at FROM draft_players WHERE draft_id = ? ORDER BY user_id",
  )
    .bind(draftId)
    .all<PlayerRow>();
  return results;
}

async function joinedIds(draftId: string): Promise<string[]> {
  return (await playerRows(draftId)).map((r) => r.user_id).sort();
}

function ids(...users: TestUser[]): string[] {
  return users.map((u) => u.userId).sort();
}

async function expectError(
  res: Response,
  status: number,
  error: string,
  label?: string,
): Promise<void> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(status);
  expect(JSON.parse(text), label).toEqual({ error });
}

// Answer 200 {players}, equal to GET /players right after.
async function expectPlayersAnswer(
  res: Response,
  draftId: string,
  reader: TestUser,
): Promise<{ players: { userId: string }[] }> {
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const body = JSON.parse(text) as { players: { userId: string }[] };
  expect(Object.keys(body)).toEqual(["players"]);
  expect(body).toEqual(JSON.parse(await playersText(draftId, reader)));
  return body;
}

function hookOf(t: Table): string {
  if (t.webhookId === null) {
    throw new Error(`${t.tag}: no channel`);
  }
  return t.webhookId;
}

async function countFor(t: Table): Promise<number> {
  return (await messagesFor(hookOf(t))).length;
}

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  return at(items, 0);
}

function answerFor(
  webhookId: string,
  answer: () => Promise<Response>,
): ExecuteWebhookAnswer {
  return (request) =>
    webhookIdOf({ method: request.method, url: request.url }) === webhookId
      ? answer()
      : undefined;
}

function expectMention(message: StoredMessage, user: TestUser): void {
  expect(message.allowed_mentions).toEqual({
    parse: [],
    users: [discordIdOf(user)],
  });
}

// ---- AC1 ----------------------------------------------------------------------

describe("M10-T38 POST /api/drafts/:id/players", () => {
  it("M10-T38-AC1: the admin adds a member of the group in the lobby; the answer is {players} as POST /join", async () => {
    const t = await seedTable("ac1add");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t, { joined: [t.admin] });

    const body = await expectPlayersAnswer(
      await addPlayer(t.admin, draftId, { userId: m0.userId }),
      draftId,
      t.admin,
    );

    expect(body.players.map((p) => p.userId).sort()).toEqual(ids(t.admin, m0));
    expect(await joinedIds(draftId)).toEqual(ids(t.admin, m0));

    // The same shape as the answer of POST /join.
    const joinBody = (await (await join(m1, draftId)).json()) as {
      players: Record<string, unknown>[];
    };
    const added = joinBody.players.find((p) => p.userId === m0.userId);
    const mine = joinBody.players.find((p) => p.userId === m1.userId);
    expect(Object.keys(added ?? {}).sort()).toEqual(
      Object.keys(mine ?? {}).sort(),
    );
  });

  it("M10-T38-AC1: a member who is not the admin gets 403 forbidden, a non-member and a missing draft 404 not_found; nothing changes", async () => {
    const t = await seedTable("ac1perm");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t, { joined: [m0] });

    await expectError(
      await addPlayer(m0, draftId, { userId: m1.userId }),
      403,
      "forbidden",
      "member",
    );
    await expectError(
      await addPlayer(t.outsider, draftId, { userId: m1.userId }),
      404,
      "not_found",
      "outsider",
    );
    await expectError(
      await addPlayer(t.admin, crypto.randomUUID(), { userId: m1.userId }),
      404,
      "not_found",
      "missing draft",
    );
    expect(await joinedIds(draftId)).toEqual(ids(m0));
  });

  it("M10-T38-AC1: after the start 409 draft_started, in setup 409 draft_not_open; nothing changes", async () => {
    const t = await seedTable("ac1status");
    const m2 = at(t.members, 2);
    for (const status of ["running", "done"] as const) {
      const draftId = await seedTableDraft(t, { status });
      const before = await joinedIds(draftId);
      await expectError(
        await addPlayer(t.admin, draftId, { userId: m2.userId }),
        409,
        "draft_started",
        status,
      );
      expect(await joinedIds(draftId)).toEqual(before);
    }
    const setup = await seedTableDraft(t, { status: "setup" });
    await expectError(
      await addPlayer(t.admin, setup, { userId: m2.userId }),
      409,
      "draft_not_open",
      "setup",
    );
    expect(await joinedIds(setup)).toEqual([]);
  });

  it("M10-T38-AC1: a userId that is not a member of the draft's group gives 400 invalid_request", async () => {
    const t = await seedTable("ac1notmember");
    const draftId = await seedTableDraft(t);

    for (const userId of [t.outsider.userId, crypto.randomUUID()]) {
      await expectError(
        await addPlayer(t.admin, draftId, { userId }),
        400,
        "invalid_request",
        userId,
      );
    }
    expect(await joinedIds(draftId)).toEqual([]);
  });

  it("M10-T38-AC1: with PLAYER_LIMITS.max joined the answer is 409 draft_full", async () => {
    const t = await seedTable("ac1full", { members: MAX_PLAYERS + 1 });
    const joined = t.members.slice(0, MAX_PLAYERS);
    const last = at(t.members, MAX_PLAYERS);
    const draftId = await seedTableDraft(t, { joined });

    await expectError(
      await addPlayer(t.admin, draftId, { userId: last.userId }),
      409,
      "draft_full",
    );
    expect(await joinedIds(draftId)).toEqual(ids(...joined));
    // The admin is a member too, and not joined: also full.
    await expectError(
      await addPlayer(t.admin, draftId, { userId: t.admin.userId }),
      409,
      "draft_full",
      "admin",
    );
  });

  it("M10-T38-AC1: adding a player who already joined answers 200 and changes nothing", async () => {
    const t = await seedTable("ac1repeat");
    const m0 = at(t.members, 0);
    const draftId = await seedTableDraft(t, { joined: [t.admin, m0] });
    const rowsBefore = await playerRows(draftId);
    const listBefore = await playersText(draftId, t.admin);

    const res = await addPlayer(t.admin, draftId, { userId: m0.userId });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(JSON.parse(listBefore));
    expect(await playerRows(draftId)).toEqual(rowsBefore);
  });

  it("M10-T38-AC1: the schema is strict: a bad body gives 400 invalid_request and nothing changes", async () => {
    const t = await seedTable("ac1schema");
    const m0 = at(t.members, 0);
    const draftId = await seedTableDraft(t);
    const bodies: unknown[] = [
      {},
      null,
      [],
      "x",
      { userId: 1 },
      { userId: null },
      { userId: "" },
      { userId: m0.userId, extra: true },
      { userId: m0.userId, seatNo: 1 },
    ];
    for (const json of bodies) {
      await expectError(
        await addPlayer(t.admin, draftId, json),
        400,
        "invalid_request",
        JSON.stringify(json),
      );
    }
    await expectError(
      await call(t.admin, draftPath(draftId, "/players"), {
        method: "POST",
        rawBody: "{not json",
      }),
      400,
      "invalid_request",
      "malformed JSON",
    );
    expect(await joinedIds(draftId)).toEqual([]);
  });
});

// ---- AC2 ----------------------------------------------------------------------

describe("M10-T38 DELETE /api/drafts/:id/players/:userId", () => {
  it("M10-T38-AC2: the admin removes a player in the lobby and in setup; the answer is {players}", async () => {
    const t = await seedTable("ac2remove");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    for (const status of ["lobby", "setup"] as const) {
      const draftId = await seedTableDraft(t, {
        status,
        joined: [t.admin, m0, m1],
      });

      const body = await expectPlayersAnswer(
        await removePlayer(t.admin, draftId, m0.userId),
        draftId,
        t.admin,
      );

      expect(body.players.map((p) => p.userId).sort(), status).toEqual(
        ids(t.admin, m1),
      );
      expect(await joinedIds(draftId), status).toEqual(ids(t.admin, m1));
    }
  });

  it("M10-T38-AC2: a member who is not the admin gets 403 forbidden, a non-member and a missing draft 404 not_found; nothing changes", async () => {
    const t = await seedTable("ac2perm");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t, { joined: [m0, m1] });

    await expectError(
      await removePlayer(m0, draftId, m1.userId),
      403,
      "forbidden",
      "member",
    );
    await expectError(
      await removePlayer(t.outsider, draftId, m1.userId),
      404,
      "not_found",
      "outsider",
    );
    await expectError(
      await removePlayer(t.admin, crypto.randomUUID(), m1.userId),
      404,
      "not_found",
      "missing draft",
    );
    expect(await joinedIds(draftId)).toEqual(ids(m0, m1));
  });

  it("M10-T38-AC2: after the start 409 draft_started and the player stays", async () => {
    const t = await seedTable("ac2started");
    const m0 = at(t.members, 0);
    for (const status of ["running", "done"] as const) {
      const draftId = await seedTableDraft(t, { status });
      const before = await joinedIds(draftId);
      expect(before).toContain(m0.userId);
      await expectError(
        await removePlayer(t.admin, draftId, m0.userId),
        409,
        "draft_started",
        status,
      );
      expect(await joinedIds(draftId)).toEqual(before);
    }
  });

  it("M10-T38-AC2: removing someone who has not joined answers 200 {players} and changes nothing", async () => {
    const t = await seedTable("ac2notjoined");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t, { joined: [m0] });
    const rowsBefore = await playerRows(draftId);

    for (const userId of [m1.userId, t.outsider.userId]) {
      await expectPlayersAnswer(
        await removePlayer(t.admin, draftId, userId),
        draftId,
        t.admin,
      );
    }
    expect(await playerRows(draftId)).toEqual(rowsBefore);
  });
});

// ---- AC3 ----------------------------------------------------------------------

describe("M10-T38 join messages", () => {
  it('M10-T38-AC3: POST /join sends «<@id> si è unito al draft "Nome"» mentioning only that user', async () => {
    const t = await seedTable("ac3join");
    const m0 = at(t.members, 0);
    const draftId = await seedTableDraft(t, { name: "Draft del venerdì" });
    const before = await countFor(t);

    expect((await join(m0, draftId)).status).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.content).toBe(
      `<@${discordIdOf(m0)}> si è unito al draft "Draft del venerdì"`,
    );
    expectMention(message, m0);
  });

  it('M10-T38-AC3: POST /players sends «<@id> è stato aggiunto al draft "Nome"» mentioning only the added user', async () => {
    const t = await seedTable("ac3add");
    const m0 = at(t.members, 0);
    const draftId = await seedTableDraft(t, { name: "Draft del venerdì" });
    const before = await countFor(t);

    expect(
      (await addPlayer(t.admin, draftId, { userId: m0.userId })).status,
    ).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.content).toBe(
      `<@${discordIdOf(m0)}> è stato aggiunto al draft "Draft del venerdì"`,
    );
    expectMention(message, m0);
  });

  it("M10-T38-AC3: without a draft name the cube name is used; without both there is no name and no quotes", async () => {
    const t = await seedTable("ac3names");
    const [m0, m1, m2] = [at(t.members, 0), at(t.members, 1), at(t.members, 2)];
    const cubeOnly = await seedTableDraft(t, {
      name: null,
      cubeName: "Cubo di Alex",
    });
    const noName = await seedTableDraft(t, { name: null, cubeName: null });
    const before = await countFor(t);

    expect((await join(m0, cubeOnly)).status).toBe(200);
    expect((await join(m1, noName)).status).toBe(200);
    expect(
      (await addPlayer(t.admin, noName, { userId: m2.userId })).status,
    ).toBe(200);

    const sent = await newMessagesSince(hookOf(t), before);
    expect(sent.map((m) => m.content)).toEqual([
      `<@${discordIdOf(m0)}> si è unito al draft "Cubo di Alex"`,
      `<@${discordIdOf(m1)}> si è unito al draft`,
      `<@${discordIdOf(m2)}> è stato aggiunto al draft`,
    ]);
  });

  it("M10-T38-AC3: a hostile draft name adds no mentions or links", async () => {
    const t = await seedTable("ac3hostile");
    const m0 = at(t.members, 0);
    const draftId = await seedTableDraft(t, {
      name: "@everyone <@123> [x](https://evil.invalid)",
    });
    const before = await countFor(t);

    expect((await join(m0, draftId)).status).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.content).toMatch(
      new RegExp(`^<@${discordIdOf(m0)}> si è unito al draft "`),
    );
    expect(message.content).not.toMatch(/@(everyone|here)/);
    expect(message.content).not.toContain("<@123>");
    expect(message.content).not.toContain("](");
    expectMention(message, m0);
  });

  it("M10-T38-AC3: a repeated join, a repeated add, a leave and a removal send nothing (A-081)", async () => {
    const t = await seedTable("ac3nothing");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t, { joined: [m0, m1] });
    const before = await countFor(t);

    expect((await join(m0, draftId)).status).toBe(200);
    expect(
      (await addPlayer(t.admin, draftId, { userId: m1.userId })).status,
    ).toBe(200);
    expect((await leave(m0, draftId)).status).toBe(200);
    expect((await removePlayer(t.admin, draftId, m1.userId)).status).toBe(200);
    // Errors send nothing either.
    expect(
      (await addPlayer(t.admin, draftId, { userId: t.outsider.userId })).status,
    ).toBe(400);

    expect(await newMessagesSince(hookOf(t), before)).toEqual([]);
  });

  it("M10-T38-AC3: silent at night (flags 4096) when it is night for the joined user, not silent by day (A-082)", async () => {
    const t = await seedTable("ac3night");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    await setTimeZone(t.admin, zoneWithLocalHour(DAY_HOUR));
    await setTimeZone(m0, zoneWithLocalHour(NIGHT_HOUR));
    await setTimeZone(m1, zoneWithLocalHour(DAY_HOUR));
    const night = await seedTableDraft(t);
    const day = await seedTableDraft(t);
    const before = await countFor(t);

    expect((await join(m0, night)).status).toBe(200);
    expect(
      (await addPlayer(t.admin, night, { userId: m1.userId })).status,
    ).toBe(200);
    expect((await addPlayer(t.admin, day, { userId: m0.userId })).status).toBe(
      200,
    );

    const sent = await newMessagesSince(hookOf(t), before);
    expect(sent).toHaveLength(3);
    const [joinedAtNight, addedByDay, addedAtNight] = sent as [
      StoredMessage,
      StoredMessage,
      StoredMessage,
    ];
    expect(joinedAtNight.content).toContain(discordIdOf(m0));
    expect(joinedAtNight.flags).toBe(SUPPRESS_NOTIFICATIONS);
    expect(addedByDay.content).toContain(discordIdOf(m1));
    expect(addedByDay.flags).toBe(0);
    expect(addedAtNight.content).toContain(discordIdOf(m0));
    expect(addedAtNight.flags).toBe(SUPPRESS_NOTIFICATIONS);
  });

  it("M10-T38-AC3: without a linked channel no message goes out and the join works", async () => {
    const t = await seedTable("ac3nochannel", { channel: false });
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t);
    const recorder = discordRecorder();

    expect((await join(m0, draftId, recorder.deps)).status).toBe(200);
    expect(
      (await addPlayer(t.admin, draftId, { userId: m1.userId }, recorder.deps))
        .status,
    ).toBe(200);

    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(await joinedIds(draftId)).toEqual(ids(m0, m1));
  });

  it("M10-T38-AC3: a webhook error does not undo the join or the add", async () => {
    const t = await seedTable("ac3error");
    const [m0, m1] = [at(t.members, 0), at(t.members, 1)];
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);
    const recorder = discordRecorder(
      answerFor(hookOf(t), () =>
        Promise.resolve(new Response("boom", { status: 500 })),
      ),
    );

    const joined = await join(m0, draftId, recorder.deps);
    const added = await addPlayer(
      t.admin,
      draftId,
      { userId: m1.userId },
      recorder.deps,
    );

    expect(joined.status).toBe(200);
    expect(added.status).toBe(200);
    expect(await joinedIds(draftId)).toEqual(ids(m0, m1));
    // Both messages were attempted, none was stored.
    expect(new Set(recorder.executeWebhookCalls().map(webhookIdOf))).toEqual(
      new Set([hookOf(t)]),
    );
    expect(recorder.executeWebhookCalls().length).toBeGreaterThanOrEqual(2);
    expect(await newMessagesSince(hookOf(t), before)).toEqual([]);
  });
});
