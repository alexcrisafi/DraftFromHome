import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import {
  FAKE_TOKEN_PREFIX,
  captureLogs,
  discordIdOf,
  discordRecorder,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  setWebhookStatus,
  webhookIdOf,
} from "./helpers/discord-channel";
import { insertGroup, seedDraft, testCube } from "./helpers/draft-seed";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M4-T1-AC5: the «draft iniziato» message (design:
// Motore del draft > Avvio, step 5; Integrazione Discord > Messaggi nel
// canale; D-039, D-044).
//
// Contract:
// - After a successful POST /api/drafts/:id/start, the Worker sends ONE
//   message (buildDraftStartedMessage) to the group's webhook, in the
//   background (ExecutionContext.waitUntil). It mentions the Discord id of
//   every seated player (admin only when they play, A-020), and nobody else:
//   `allowed_mentions` = {parse: [], users: exactly those ids}.
// - The default createApp() sends it, through AppDeps.externalFetch (D-031):
//   in tests that is the Discord fake (EXTERNALS=fake).
// - No message, and no request to Discord at all, when the group has no
//   linked channel or its webhook_status is `invalid` (D-044, M5-T4).
// - The message is silent (flags 4096) when it is night for a player of
//   the draft (A-001, A-042, M10-T4-AC7): the test that checks flags 0 puts
//   every player in a zone where it is day right now.
// - A Discord error never changes the response: the start answers 200 and
//   the draft is running.
// - The webhook token is decrypted only in the Worker: it never appears in
//   the response or in the logs.
//
// The lobby is seeded with SQL (status lobby, imported cube, players joined
// with seat_no NULL); the start goes through the real API. callApp waits for
// the waitUntil work (createExecutionContext + waitOnExecutionContext from
// cloudflare:test). D1 and the fake's message list are shared by the whole
// file: every test uses its own users, group and webhook id.

/** 3 players, 2 packs of 5, pick 1: 30 cards, the cube has 35 found. */
const CONFIG: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

type Lobby = {
  admin: TestUser;
  players: TestUser[];
  // A group member who did not join the draft.
  bystander: TestUser;
  groupId: string;
  draftId: string;
};

// A lobby with CONFIG.players joined players. The admin does not play unless
// `adminPlays`; the group also has a member who did not join.
async function seedLobby(tag: string, adminPlays = false): Promise<Lobby> {
  const players: TestUser[] = [];
  for (let i = 0; i < CONFIG.players; i += 1) {
    players.push(await loginAs(`m4t1ac5_${tag}_p${String(i)}`));
  }
  const firstPlayer = players[0];
  if (firstPlayer === undefined) {
    throw new Error("no players");
  }
  const admin = adminPlays
    ? firstPlayer
    : await loginAs(`m4t1ac5_${tag}_admin`);
  const bystander = await loginAs(`m4t1ac5_${tag}_bystander`);
  const groupId = await insertGroup(
    env.DB,
    `M4-T1-AC5 ${tag}`,
    admin.userId,
    [...players.filter((p) => p !== admin), bystander].map((u) => u.userId),
  );
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status: "lobby",
    config: CONFIG,
    cards: testCube(`m4t1ac5${tag}`, 40, [2, 9, 17, 25, 33]),
    seats: players.map((p) => p.userId),
  });
  return { admin, players, bystander, groupId, draftId };
}

function start(lobby: Lobby, deps: AppDeps = {}): Promise<Response> {
  return callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(lobby.draftId)}/start`, {
      method: "POST",
      cookie: lobby.admin.cookie,
    }),
    deps,
  );
}

async function draftStatus(draftId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status;
}

describe("M4-T1-AC5 draft started message", () => {
  it("M4-T1-AC5: the start sends one «draft iniziato» message to the group webhook mentioning every player", async () => {
    const lobby = await seedLobby("ok");
    for (const player of lobby.players) {
      await setTimeZone(player, zoneWithLocalHour(DAY_HOUR));
    }
    const webhookId = await linkChannel(lobby.admin, lobby.groupId);
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    const { result: res, logs } = await captureLogs(() =>
      start(lobby, recorder.deps),
    );
    const responseText = await res.clone().text();

    expect(res.status).toBe(200);
    expect(await draftStatus(lobby.draftId)).toBe("running");

    const sent = await newMessagesSince(webhookId, before);
    expect(sent, "messages stored by the Discord fake").toHaveLength(1);
    const [message] = sent;
    if (message === undefined) {
      throw new Error("no message");
    }
    expect(message.content).toContain("è iniziato");
    // Every seated player, nobody else: not the admin who does not play,
    // not the member who did not join.
    expectChannelMessage(
      message,
      lobby.draftId,
      lobby.players.map(discordIdOf),
    );
    expect(message.content).not.toContain(discordIdOf(lobby.admin));
    expect(message.content).not.toContain(discordIdOf(lobby.bystander));
    expect(message.flags).toBe(0);

    // Sent through the app's external fetch, to this group's webhook only.
    const calls = recorder.executeWebhookCalls();
    expect(calls).toHaveLength(1);
    expect(calls.map(webhookIdOf)).toEqual([webhookId]);

    // The token is decrypted server side and never leaks.
    expect(responseText).not.toContain(FAKE_TOKEN_PREFIX);
    expect(logs.map((l) => l.text).join("\n")).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M4-T1-AC5: an admin who plays is mentioned like the other players", async () => {
    const lobby = await seedLobby("adminplays", true);
    const webhookId = await linkChannel(lobby.admin, lobby.groupId);
    const before = (await messagesFor(webhookId)).length;

    const res = await start(lobby);

    expect(res.status).toBe(200);
    const sent = await newMessagesSince(webhookId, before);
    expect(sent).toHaveLength(1);
    const [message] = sent;
    if (message === undefined) {
      throw new Error("no message");
    }
    expectChannelMessage(
      message,
      lobby.draftId,
      lobby.players.map(discordIdOf),
    );
    expect(lobby.players).toContain(lobby.admin);
  });

  it("M4-T1-AC5: without a linked channel the start sends nothing to Discord", async () => {
    const lobby = await seedLobby("nochannel");
    const recorder = discordRecorder();

    const res = await start(lobby, recorder.deps);

    expect(res.status).toBe(200);
    expect(await draftStatus(lobby.draftId)).toBe("running");
    expect(recorder.discordCalls()).toEqual([]);
  });

  it("M4-T1-AC5: a channel marked invalid gets no message", async () => {
    const lobby = await seedLobby("invalid");
    const webhookId = await linkChannel(lobby.admin, lobby.groupId);
    await setWebhookStatus(lobby.groupId, "invalid");
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    const res = await start(lobby, recorder.deps);

    expect(res.status).toBe(200);
    expect(await draftStatus(lobby.draftId)).toBe("running");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
  });

  it("M4-T1-AC5: a Discord error does not change the start response", async () => {
    const lobby = await seedLobby("discord500");
    const webhookId = await linkChannel(lobby.admin, lobby.groupId);
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder(() =>
      Promise.resolve(
        Response.json({ message: "Internal error", code: 0 }, { status: 500 }),
      ),
    );

    const { result: res } = await captureLogs(() =>
      start(lobby, recorder.deps),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("running");
    expect(await draftStatus(lobby.draftId)).toBe("running");
    // The message was attempted (and failed), nothing reached the fake.
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      webhookId,
    ]);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
  });
});
