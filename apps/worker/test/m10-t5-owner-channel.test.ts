import { FAKE_CHANNEL_ID, FAKE_GUILD_ID } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE_URL, loginAs, type TestUser } from "./helpers/auth";
import {
  discordRecorder,
  fakeWebhookToken,
  messagesFor,
  newWebhookId,
} from "./helpers/discord-channel";
import { insertGroup } from "./helpers/draft-seed";
import { redirectTarget, setCookiesNamed } from "./helpers/http";
import {
  WEBHOOK_COOKIE,
  callCallback,
  expectJsonError,
  groupRow,
  linkCall,
  pendingLink,
  startLink,
  type LinkCallOptions,
} from "./helpers/webhook-link";

// Acceptance tests for M10-T5: only the group owner links the channel
// (D-055; design: Integrazione Discord > Collegare il canale del gruppo, API
// dell'app, Chi vede cosa; D-035, D-044, DEV-012, A-045).
//
// Contract (M10-T5 plan):
// - canManageChannel(group, userId) is true only for the group owner.
// - GET /auth/discord/webhook?group=:id: 401 without a session, 404 for a
//   non-member or a missing group, 403 {error:"forbidden"} for a member who
//   is not the owner (no Location, no Set-Cookie __Host-oauth_webhook), then
//   the M2-T4 behaviour. The cookie is `<state>|<groupId>|<userId>` (DEV-012).
// - Callback with a "wh." state: state and iss checks, 401, 404 for a
//   non-member, 403 forbidden for a non-owner, then the user of the cookie
//   must be the session user, else 400 invalid_state. A two-part cookie
//   (`<state>|<groupId>`) is rejected with 400 invalid_state. All of this
//   before the code is exchanged (no POST /oauth2/token) and without writes.
// - PUT /api/groups/:id/webhook: 401, 404 for a non-member, 403 forbidden for
//   a member who is not the owner, before the key, the body or any Discord
//   call. The owner gets the M2-T4 result.
// - GroupView.channel = { linked, status, guildId, channelId }: the ids only
//   when linked, null when Discord gave none. Nothing named or valued like
//   the webhook id or token.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// users and groups. The Discord fake accepts only the webhook token
// `fake-webhook-token.<id>`.

type ChannelView = {
  linked: boolean;
  status: "ok" | "invalid" | null;
  guildId: string | null;
  channelId: string | null;
};

type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: unknown[];
  channel: ChannelView;
  drafts: unknown[];
};

const LINKED_FAKE_CHANNEL: ChannelView = {
  linked: true,
  status: "ok",
  guildId: FAKE_GUILD_ID,
  channelId: FAKE_CHANNEL_ID,
};

const NO_CHANNEL: ChannelView = {
  linked: false,
  status: null,
  guildId: null,
  channelId: null,
};

type OwnerGroup = {
  owner: TestUser;
  member: TestUser;
  stranger: TestUser;
  groupId: string;
};

// A group with an owner and one more member, plus a user outside it.
async function ownerGroup(tag: string): Promise<OwnerGroup> {
  const owner = await loginAs(`m10t5_${tag}_owner`);
  const member = await loginAs(`m10t5_${tag}_member`);
  const stranger = await loginAs(`m10t5_${tag}_stranger`);
  const groupId = await insertGroup(env.DB, `M10-T5 ${tag}`, owner.userId, [
    member.userId,
  ]);
  return { owner, member, stranger, groupId };
}

function webhookUrl(webhookId: string): string {
  return `https://discord.com/api/webhooks/${webhookId}/${fakeWebhookToken(webhookId)}`;
}

function putWebhook(
  user: TestUser | undefined,
  groupId: string,
  body: unknown,
  options: LinkCallOptions = {},
): Promise<Response> {
  return linkCall(
    `/api/groups/${encodeURIComponent(groupId)}/webhook`,
    {
      method: "PUT",
      ...(user === undefined ? {} : { cookie: user.cookie }),
      json: body,
    },
    options,
  );
}

function getGroup(user: TestUser, groupId: string): Promise<Response> {
  return linkCall(`/api/groups/${encodeURIComponent(groupId)}`, {
    cookie: user.cookie,
  });
}

async function channelOf(
  user: TestUser,
  groupId: string,
): Promise<ChannelView> {
  const res = await getGroup(user, groupId);
  expect(res.status).toBe(200);
  return ((await res.json()) as GroupView).channel;
}

// Copy of the test env with some bindings removed.
function envWithout(...keys: string[]): Env {
  const copy: Record<string, unknown> = { ...env };
  for (const key of keys) {
    delete copy[key];
  }
  return copy as unknown as Env;
}

async function setOwner(groupId: string, userId: string): Promise<void> {
  await env.DB.prepare("UPDATE groups SET owner_user_id = ? WHERE id = ?")
    .bind(userId, groupId)
    .run();
}

function noLinkCookie(res: Response): void {
  expect(setCookiesNamed(res, WEBHOOK_COOKIE)).toEqual([]);
}

// ---- AC1: start of the OAuth flow -----------------------------------------

describe("M10-T5 GET /auth/discord/webhook", () => {
  it("M10-T5-AC1: a member who is not the owner gets 403 forbidden, no redirect and no link cookie", async () => {
    const { member, groupId } = await ownerGroup("ac1_member");

    const res = await startLink(member.cookie, groupId);

    expect(res.headers.get("location")).toBeNull();
    noLinkCookie(res);
    await expectJsonError(res, 403, "forbidden");

    // The ownership check comes before the server configuration.
    const noKey = await startLink(member.cookie, groupId, {
      testEnv: envWithout("WEBHOOK_ENCRYPTION_KEY"),
    });
    expect(noKey.headers.get("location")).toBeNull();
    noLinkCookie(noKey);
    await expectJsonError(noKey, 403, "forbidden");
  });

  it("M10-T5-AC1: a non-member still gets 404 and no session still gets 401", async () => {
    const { stranger, groupId } = await ownerGroup("ac1_others");

    const anonymous = await startLink(undefined, groupId);
    noLinkCookie(anonymous);
    await expectJsonError(anonymous, 401, "unauthorized");

    const notMember = await startLink(stranger.cookie, groupId);
    noLinkCookie(notMember);
    await expectJsonError(notMember, 404, "not_found");

    const missing = await startLink(stranger.cookie, crypto.randomUUID());
    noLinkCookie(missing);
    await expectJsonError(missing, 404, "not_found");
  });

  it("M10-T5-AC1: the owner is redirected to Discord with a cookie bound to the owner (DEV-012)", async () => {
    const { owner, groupId } = await ownerGroup("ac1_owner");

    const res = await startLink(owner.cookie, groupId);

    expect(res.status).toBe(302);
    const target = redirectTarget(res, BASE_URL);
    expect(target.searchParams.get("scope")).toBe("webhook.incoming");
    const state = target.searchParams.get("state") ?? "";
    expect(state.startsWith("wh.")).toBe(true);
    const cookies = setCookiesNamed(res, WEBHOOK_COOKIE);
    expect(cookies.map((cookie) => cookie.value)).toEqual([
      `${state}|${groupId}|${owner.userId}`,
    ]);
  });
});

// ---- AC2, AC3: callback -----------------------------------------------------

describe("M10-T5 webhook.incoming callback", () => {
  it("M10-T5-AC2: a member completing the owner's flow with their own session gets 403; the code is not exchanged and the group does not change", async () => {
    const { owner, member, groupId } = await ownerGroup("ac2_member");
    const before = await groupRow(groupId);
    const pending = await pendingLink(owner, groupId);
    const recorder = discordRecorder();

    const res = await callCallback(
      pending.callback,
      member,
      pending.cookieValue,
      { deps: recorder.deps },
    );

    expect(res.headers.get("location")).toBeNull();
    await expectJsonError(res, 403, "forbidden");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M10-T5-AC2: a member with a cookie rewritten to their own user id still gets 403", async () => {
    const { owner, member, groupId } = await ownerGroup("ac2_forged");
    const before = await groupRow(groupId);
    const pending = await pendingLink(owner, groupId);
    const recorder = discordRecorder();

    const res = await callCallback(
      pending.callback,
      member,
      `${pending.state}|${groupId}|${member.userId}`,
      { deps: recorder.deps },
    );

    await expectJsonError(res, 403, "forbidden");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M10-T5-AC3: a flow completed by another user, even one who became the owner meanwhile, is 400 invalid_state without exchange or writes", async () => {
    const { owner, member, groupId } = await ownerGroup("ac3_moved");
    const pending = await pendingLink(owner, groupId);
    // The member becomes the owner after the flow started.
    await setOwner(groupId, member.userId);
    const before = await groupRow(groupId);
    expect(before.owner_user_id).toBe(member.userId);
    const recorder = discordRecorder();

    const res = await callCallback(
      pending.callback,
      member,
      pending.cookieValue,
      { deps: recorder.deps },
    );

    expect(res.headers.get("location")).toBeNull();
    await expectJsonError(res, 400, "invalid_state");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M10-T5-AC3: a two-part cookie without the user is rejected with 400 invalid_state (DEV-012)", async () => {
    const { owner, groupId } = await ownerGroup("ac3_two_part");
    const before = await groupRow(groupId);
    const pending = await pendingLink(owner, groupId);
    const recorder = discordRecorder();

    const res = await callCallback(
      pending.callback,
      owner,
      `${pending.state}|${groupId}`,
      { deps: recorder.deps },
    );

    await expectJsonError(res, 400, "invalid_state");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M10-T5-AC3: the owner who started the flow completes it and the channel is linked", async () => {
    const { owner, groupId } = await ownerGroup("ac3_owner");
    const pending = await pendingLink(owner, groupId);
    expect(pending.cookieValue).toBe(
      `${pending.state}|${groupId}|${owner.userId}`,
    );
    const recorder = discordRecorder();

    const res = await callCallback(
      pending.callback,
      owner,
      pending.cookieValue,
      { deps: recorder.deps },
    );

    expect(res.status).toBe(302);
    expect(redirectTarget(res, BASE_URL).pathname).toBe(`/g/${groupId}`);
    const row = await groupRow(groupId);
    expect(row.webhook_id).toMatch(/^\d+$/);
    expect(row.discord_guild_id).toBe(FAKE_GUILD_ID);
    expect(row.discord_channel_id).toBe(FAKE_CHANNEL_ID);
    expect(
      recorder
        .discordCalls()
        .some(
          (call) =>
            call.method === "POST" &&
            new URL(call.url).pathname.endsWith("/oauth2/token"),
        ),
    ).toBe(true);
  });
});

// ---- AC4: plan B ----------------------------------------------------------------

describe("M10-T5 PUT /api/groups/:id/webhook", () => {
  it("M10-T5-AC4: a member who is not the owner gets 403 forbidden with a valid URL; no Discord call and the group does not change", async () => {
    const { member, groupId } = await ownerGroup("ac4_member");
    const before = await groupRow(groupId);
    const webhookId = newWebhookId();
    const recorder = discordRecorder();

    const res = await putWebhook(
      member,
      groupId,
      { url: webhookUrl(webhookId) },
      { deps: recorder.deps },
    );

    await expectJsonError(res, 403, "forbidden");
    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(webhookId)).toEqual([]);
  });

  it("M10-T5-AC4: the 403 comes before the body and the server key are read", async () => {
    const { member, groupId } = await ownerGroup("ac4_order");
    const before = await groupRow(groupId);
    const recorder = discordRecorder();

    const badBody = await putWebhook(
      member,
      groupId,
      { url: "not a url", extra: true },
      { deps: recorder.deps },
    );
    await expectJsonError(badBody, 403, "forbidden", "bad body");

    const noKey = await putWebhook(
      member,
      groupId,
      { url: webhookUrl(newWebhookId()) },
      { deps: recorder.deps, testEnv: envWithout("WEBHOOK_ENCRYPTION_KEY") },
    );
    await expectJsonError(noKey, 403, "forbidden", "no key");

    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M10-T5-AC4: a non-member gets 404 and no session gets 401", async () => {
    const { stranger, groupId } = await ownerGroup("ac4_others");
    const before = await groupRow(groupId);
    const webhookId = newWebhookId();
    const recorder = discordRecorder();
    const body = { url: webhookUrl(webhookId) };

    await expectJsonError(
      await putWebhook(stranger, groupId, body, { deps: recorder.deps }),
      404,
      "not_found",
    );
    await expectJsonError(
      await putWebhook(stranger, crypto.randomUUID(), body, {
        deps: recorder.deps,
      }),
      404,
      "not_found",
    );
    await expectJsonError(
      await putWebhook(undefined, groupId, body, { deps: recorder.deps }),
      401,
      "unauthorized",
    );

    expect(recorder.discordCalls()).toEqual([]);
    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(webhookId)).toEqual([]);
  });

  it("M10-T5-AC4: the owner links the channel as before", async () => {
    const { owner, groupId } = await ownerGroup("ac4_owner");
    const webhookId = newWebhookId();

    const res = await putWebhook(owner, groupId, {
      url: webhookUrl(webhookId),
    });

    expect(res.status).toBe(200);
    const view = (await res.json()) as GroupView;
    expect(view.id).toBe(groupId);
    expect(view.channel).toEqual(LINKED_FAKE_CHANNEL);
    const row = await groupRow(groupId);
    expect(row.webhook_id).toBe(webhookId);
    expect(row.webhook_status).toBe("ok");
    // The test message of the link (M2-T4-AC3).
    expect(await messagesFor(webhookId)).toHaveLength(1);
  });
});

// ---- AC5: the channel in the group view -------------------------------------

describe("M10-T5 GET /api/groups/:id channel", () => {
  it("M10-T5-AC5: every member gets linked, status, guildId and channelId; null ids without a channel", async () => {
    const { owner, member, groupId } = await ownerGroup("ac5_view");

    expect(await channelOf(owner, groupId)).toEqual(NO_CHANNEL);
    expect(await channelOf(member, groupId)).toEqual(NO_CHANNEL);

    const webhookId = newWebhookId();
    const put = await putWebhook(owner, groupId, {
      url: webhookUrl(webhookId),
    });
    expect(put.status).toBe(200);

    expect(await channelOf(owner, groupId)).toEqual(LINKED_FAKE_CHANNEL);
    expect(await channelOf(member, groupId)).toEqual(LINKED_FAKE_CHANNEL);
  });

  it("M10-T5-AC5: an id that Discord did not give is null", async () => {
    const { owner, member, groupId } = await ownerGroup("ac5_null");
    const put = await putWebhook(owner, groupId, {
      url: webhookUrl(newWebhookId()),
    });
    expect(put.status).toBe(200);

    await env.DB.prepare(
      "UPDATE groups SET discord_guild_id = NULL WHERE id = ?",
    )
      .bind(groupId)
      .run();
    expect(await channelOf(member, groupId)).toEqual({
      ...LINKED_FAKE_CHANNEL,
      guildId: null,
    });

    await env.DB.prepare(
      "UPDATE groups SET discord_channel_id = NULL WHERE id = ?",
    )
      .bind(groupId)
      .run();
    expect(await channelOf(owner, groupId)).toEqual({
      ...LINKED_FAKE_CHANNEL,
      guildId: null,
      channelId: null,
    });
  });

  it("M10-T5-AC5: the ids are null when the channel is not linked, even if old ids are stored", async () => {
    const { member, groupId } = await ownerGroup("ac5_unlinked");
    await env.DB.prepare(
      "UPDATE groups SET discord_guild_id = ?, discord_channel_id = ? WHERE id = ?",
    )
      .bind("333333333333333333", "444444444444444444", groupId)
      .run();

    expect(await channelOf(member, groupId)).toEqual(NO_CHANNEL);
  });

  it("M10-T5-AC5: an invalid channel keeps its ids", async () => {
    const { owner, member, groupId } = await ownerGroup("ac5_invalid");
    const put = await putWebhook(owner, groupId, {
      url: webhookUrl(newWebhookId()),
    });
    expect(put.status).toBe(200);
    await env.DB.prepare(
      "UPDATE groups SET webhook_status = 'invalid' WHERE id = ?",
    )
      .bind(groupId)
      .run();

    expect(await channelOf(member, groupId)).toEqual({
      ...LINKED_FAKE_CHANNEL,
      status: "invalid",
    });
  });

  it("M10-T5-AC5: no API answer contains the webhook id or token", async () => {
    const { owner, member, groupId } = await ownerGroup("ac5_secret");
    const webhookId = newWebhookId();
    const token = fakeWebhookToken(webhookId);

    const put = await putWebhook(owner, groupId, {
      url: webhookUrl(webhookId),
    });
    expect(put.status).toBe(200);
    const texts = [`PUT ${await put.text()}`];
    for (const user of [owner, member]) {
      for (const path of [
        `/api/groups/${encodeURIComponent(groupId)}`,
        "/api/groups",
        "/api/me",
        "/api/me/drafts",
      ]) {
        const res = await linkCall(path, { cookie: user.cookie });
        expect(res.status, path).toBe(200);
        texts.push(`${path} ${await res.text()}`);
      }
    }

    // Sentinels in D1: whatever the stored values, they never come back.
    const sentinelId = "SENTINEL-WEBHOOK-ID-m10t5";
    const sentinelToken = "SENTINEL-WEBHOOK-TOKEN-m10t5";
    await env.DB.prepare(
      "UPDATE groups SET webhook_id = ?, webhook_token = ? WHERE id = ?",
    )
      .bind(sentinelId, sentinelToken, groupId)
      .run();
    const sentinelView = await getGroup(member, groupId);
    expect(sentinelView.status).toBe(200);
    const sentinelText = await sentinelView.text();
    expect(JSON.parse(sentinelText)).toMatchObject({
      channel: LINKED_FAKE_CHANNEL,
    });
    texts.push(sentinelText);

    for (const text of texts) {
      expect(text).not.toContain(webhookId);
      expect(text).not.toContain(token);
      expect(text).not.toContain(sentinelId);
      expect(text).not.toContain(sentinelToken);
      expect(text).not.toContain("/api/webhooks/");
      expect(text.toLowerCase()).not.toContain("webhook");
    }
  });
});
