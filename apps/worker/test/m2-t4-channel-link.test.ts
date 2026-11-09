import { FAKE_CHANNEL_ID, FAKE_GUILD_ID, discordFake } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { AppDeps } from "../src/app";
import { createExternalFetch } from "../src/externals";
import {
  BASE_URL,
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";
import {
  isClearingCookie,
  redirectTarget,
  setCookiesNamed,
  singleSetCookie,
} from "./helpers/http";

// Acceptance tests for M2-T4: linking the group's Discord channel (design:
// Integrazione Discord > Collegare il canale del gruppo, with the WARNING on
// the token; API dell'app; D-020, D-031, D-035, D-044, DEV-001, DEV-003).
//
// Contract (D-044):
// - GET /auth/discord/webhook?group=:id: session (401), member (else 404),
//   group owner (else 403, D-055, M10-T5), Discord config and
//   WEBHOOK_ENCRYPTION_KEY (else 500 login_not_configured or
//   webhook_not_configured). 302 to the authorize URL (fake:
//   /__fakes/discord/oauth2/authorize) with response_type=code, client_id,
//   scope=webhook.incoming, a state starting with "wh." and redirect_uri =
//   APP_BASE_URL + /auth/discord/callback. Cookie
//   __Host-oauth_webhook=<state>|<groupId>|<userId> (DEV-012; HttpOnly,
//   Secure, SameSite=Lax, Path=/, Max-Age=600).
// - /auth/discord/callback with a "wh." state: clears that cookie, checks
//   state (400), iss (400), session, membership, ownership and the user of
//   the cookie (M10-T5), exchanges the code (the
//   token answer has `webhook`), saves webhook_id, discord_guild_id,
//   discord_channel_id, the encrypted webhook_token and webhook_status='ok',
//   sends a test message through the webhook, 302 to /g/:id.
// - webhook_token is `v1.<b64url iv>.<b64url ct>`: AES-GCM 256, 12-byte IV,
//   additional data = UTF-8 of `${groupId}:${webhookId}`, key = 32 bytes in
//   base64 from env.WEBHOOK_ENCRYPTION_KEY.
// - PUT /api/groups/:id/webhook {url} (strict, url at most 500 chars): plan
//   B. The URL must be https, without userinfo or port, host discord.com,
//   discordapp.com, ptb.discord.com or canary.discord.com, path
//   /api(/vN)?/webhooks/<digits>/<token>/? (token: A-Za-z0-9._-). Bad body or
//   URL: 400 invalid_request. Get Webhook answers 401/404: 400
//   invalid_webhook, nothing saved. Another Discord error: 502 discord_error.
//   Success: 200 GroupView and a test message.
//
// The Discord fake gives webhook tokens of the form
// `fake-webhook-token.<id>`; Get Webhook and Execute Webhook accept only that
// token for the id. Messages are kept in memory and shared in the isolate:
// every check filters by its own webhook id. D1 is isolated per file, not per
// test (D-019): every test uses its own users and groups. Background sends
// (waitUntil) are finished when callApp returns.

const CLIENT_ID = "test-client-id";
const REDIRECT_URI = `${BASE_URL}/auth/discord/callback`;
const FAKE_AUTHORIZE_PATH = "/__fakes/discord/oauth2/authorize";
const REAL_AUTHORIZE = "https://discord.com/oauth2/authorize";
const DISCORD_ISSUER = "https://discord.com";
const WEBHOOK_COOKIE = "__Host-oauth_webhook";
const FAKE_TOKEN_PREFIX = "fake-webhook-token.";
const MAX_URL_LENGTH = 500;

type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: unknown[];
  channel: {
    linked: boolean;
    status: "ok" | "invalid" | null;
    guildId: string | null;
    channelId: string | null;
  };
  drafts: unknown[];
};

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

type StoredMessage = {
  webhook_id: string;
  content: string;
  allowed_mentions?: { parse?: unknown; users?: unknown };
};

// ---- Env ------------------------------------------------------------------

// Copy of the test env with some bindings changed or removed (undefined).
function envWith(overrides: Record<string, string | undefined>): Env {
  const copy: Record<string, unknown> = { ...env };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete copy[key];
    } else {
      copy[key] = value;
    }
  }
  return copy as unknown as Env;
}

// The key of the test env (vitest.config.ts bindings).
function defaultKey(): string {
  const value = (env as unknown as Record<string, unknown>)
    .WEBHOOK_ENCRYPTION_KEY;
  if (typeof value !== "string" || value === "") {
    throw new Error("WEBHOOK_ENCRYPTION_KEY is not set in the test bindings");
  }
  return value;
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

// ---- Encoding and decryption ---------------------------------------------

function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  return base64ToBytes(padded + "=".repeat((4 - (padded.length % 4)) % 4));
}

const STORED_TOKEN_PATTERN = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

// Decrypts a stored webhook_token the way the design describes it. Rejects
// when the key or the additional data do not match.
async function decryptToken(
  stored: string,
  keyBase64: string,
  groupId: string,
  webhookId: string,
): Promise<string> {
  const match = STORED_TOKEN_PATTERN.exec(stored);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error(`stored token is not v1.<iv>.<ct>: ${stored.slice(0, 3)}`);
  }
  const iv = base64UrlToBytes(match[1]);
  expect(iv.byteLength).toBe(12);
  const rawKey = base64ToBytes(keyBase64);
  expect(rawKey.byteLength).toBe(32);
  const key = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(`${groupId}:${webhookId}`),
    },
    key,
    base64UrlToBytes(match[2]),
  );
  return new TextDecoder().decode(plain);
}

// ---- Ids ------------------------------------------------------------------

let idCounter = 0;

// A new snowflake-like webhook id for plan B URLs.
function newWebhookId(): string {
  idCounter += 1;
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  return `14${String(random % 1_000_000_000).padStart(9, "0")}${String(idCounter).padStart(8, "0")}`;
}

function fakeToken(webhookId: string): string {
  return FAKE_TOKEN_PREFIX + webhookId;
}

function webhookUrl(webhookId: string, host = "discord.com"): string {
  return `https://${host}/api/webhooks/${webhookId}/${fakeToken(webhookId)}`;
}

// ---- D1 -------------------------------------------------------------------

async function groupRow(groupId: string): Promise<GroupRow> {
  const row = await env.DB.prepare("SELECT * FROM groups WHERE id = ?")
    .bind(groupId)
    .first<GroupRow>();
  if (row === null) {
    throw new Error(`no group ${groupId}`);
  }
  return row;
}

async function setWebhookStatus(
  groupId: string,
  status: "ok" | "invalid",
): Promise<void> {
  await env.DB.prepare("UPDATE groups SET webhook_status = ? WHERE id = ?")
    .bind(status, groupId)
    .run();
}

// Every row of every application table, as JSON text.
async function dumpDatabase(): Promise<string> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name",
  ).all<{ name: string }>();
  const dump: Record<string, unknown[]> = {};
  for (const { name } of results) {
    const rows = await env.DB.prepare(
      `SELECT * FROM "${name.replaceAll('"', '""')}"`,
    ).all();
    dump[name] = rows.results;
  }
  expect(Object.keys(dump)).toContain("groups");
  return JSON.stringify(dump, (_key, value: unknown) =>
    value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
  );
}

// ---- Fake messages --------------------------------------------------------

async function messagesFor(webhookId: string): Promise<StoredMessage[]> {
  const res = await discordFake.fetch(
    new Request(`https://discord.com/messages?webhook_id=${webhookId}`),
  );
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`expected an array, got ${JSON.stringify(body)}`);
  }
  return body as StoredMessage[];
}

async function expectOneTestMessage(webhookId: string): Promise<void> {
  const messages = await messagesFor(webhookId);
  expect(messages).toHaveLength(1);
  const [message] = messages;
  expect(typeof message?.content).toBe("string");
  expect(message?.content).not.toBe("");
  expect(message?.allowed_mentions?.parse).toEqual([]);
}

// ---- App calls ------------------------------------------------------------

// Records the text and headers of every response, for the leak checks.
type Transcript = string[];

async function record(
  transcript: Transcript | undefined,
  res: Response,
): Promise<Response> {
  if (transcript !== undefined) {
    const text = await res.clone().text();
    const headers = [...res.headers.entries()].map(
      ([key, value]) => `${key}: ${value}`,
    );
    transcript.push([String(res.status), ...headers, text].join("\n"));
  }
  return res;
}

type CallOptions = {
  testEnv?: Env;
  deps?: AppDeps;
  transcript?: Transcript;
};

async function call(
  path: string,
  request: ApiRequestOptions,
  options: CallOptions = {},
): Promise<Response> {
  const res = await callApp(
    apiRequest(path, request),
    options.deps ?? {},
    options.testEnv ?? env,
  );
  return record(options.transcript, res);
}

async function createGroup(user: TestUser, name: string): Promise<string> {
  const res = await callApi("/api/groups", {
    method: "POST",
    cookie: user.cookie,
    json: { name },
  });
  expect(res.status).toBe(201);
  const group = (await res.json()) as GroupView;
  return group.id;
}

function startLink(
  cookie: string | undefined,
  groupId: string,
  options: CallOptions = {},
): Promise<Response> {
  return call(
    `/auth/discord/webhook?group=${encodeURIComponent(groupId)}`,
    cookie === undefined ? {} : { cookie },
    options,
  );
}

function pathAndQuery(url: URL): string {
  return url.pathname + url.search;
}

type PendingLink = {
  // Value of the __Host-oauth_webhook cookie.
  cookieValue: string;
  // The state sent to Discord.
  state: string;
  // Callback URL produced by the fake authorize page.
  callback: URL;
};

// Starts the link and follows the fake authorize page, without calling the
// callback.
async function pendingLink(
  user: TestUser,
  groupId: string,
  options: CallOptions = {},
): Promise<PendingLink> {
  const start = await startLink(user.cookie, groupId, options);
  expect(start.status).toBe(302);
  const cookieValue = singleSetCookie(start, WEBHOOK_COOKIE).value;
  const authorize = redirectTarget(start, BASE_URL);
  expect(authorize.origin).toBe(BASE_URL);
  expect(authorize.pathname).toBe(FAKE_AUTHORIZE_PATH);
  const state = authorize.searchParams.get("state") ?? "";

  const page = await call(pathAndQuery(authorize), {}, options);
  expect(page.status).toBe(302);
  const callback = redirectTarget(page, BASE_URL);
  expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
  expect(callback.searchParams.get("state")).toBe(state);
  return { cookieValue, state, callback };
}

function callbackCookie(
  user: TestUser | undefined,
  cookieValue: string | undefined,
): string | undefined {
  const parts = [
    ...(user === undefined ? [] : [user.cookie]),
    ...(cookieValue === undefined ? [] : [`${WEBHOOK_COOKIE}=${cookieValue}`]),
  ];
  return parts.length === 0 ? undefined : parts.join("; ");
}

function callCallback(
  callback: URL,
  user: TestUser | undefined,
  cookieValue: string | undefined,
  options: CallOptions = {},
): Promise<Response> {
  const cookie = callbackCookie(user, cookieValue);
  return call(
    pathAndQuery(callback),
    cookie === undefined ? {} : { cookie },
    options,
  );
}

// Full OAuth link; returns the callback response and the saved webhook id.
async function linkWithOAuth(
  user: TestUser,
  groupId: string,
  options: CallOptions = {},
): Promise<{ res: Response; webhookId: string }> {
  const { cookieValue, callback } = await pendingLink(user, groupId, options);
  const res = await callCallback(callback, user, cookieValue, options);
  expect(res.status).toBe(302);
  const webhookId = (await groupRow(groupId)).webhook_id;
  if (webhookId === null) {
    throw new Error("no webhook_id saved by the callback");
  }
  return { res, webhookId };
}

function putWebhook(
  user: TestUser,
  groupId: string,
  body: ApiRequestOptions,
  options: CallOptions = {},
): Promise<Response> {
  return call(
    `/api/groups/${groupId}/webhook`,
    { method: "PUT", cookie: user.cookie, ...body },
    options,
  );
}

// External fetch whose Get Webhook answers `status`; the rest goes to the
// fakes.
function getWebhookAnswers(status: number): AppDeps {
  return {
    externalFetch: (appEnv) => {
      const inner = createExternalFetch(appEnv);
      return (input, init) => {
        const request = new Request(input, init);
        if (
          request.method === "GET" &&
          /\/webhooks\/\d+\//.test(new URL(request.url).pathname)
        ) {
          return Promise.resolve(
            Response.json({ message: "error", code: 0 }, { status }),
          );
        }
        return inner(request);
      };
    },
  };
}

// ---- Assertions -----------------------------------------------------------

async function expectLinked(
  groupId: string,
  webhookId: string,
  keyBase64: string = defaultKey(),
): Promise<GroupRow> {
  const row = await groupRow(groupId);
  expect(row.webhook_id).toBe(webhookId);
  expect(row.discord_guild_id).toBe(FAKE_GUILD_ID);
  expect(row.discord_channel_id).toBe(FAKE_CHANNEL_ID);
  expect(row.webhook_status).toBe("ok");
  expect(row.webhook_token).toMatch(STORED_TOKEN_PATTERN);
  expect(
    await decryptToken(row.webhook_token ?? "", keyBase64, groupId, webhookId),
  ).toBe(fakeToken(webhookId));
  return row;
}

async function expectError(
  res: Response,
  status: number,
  error: string,
): Promise<void> {
  const text = await res.text();
  expect(`${String(res.status)} ${text}`).toBe(
    `${String(status)} ${JSON.stringify({ error })}`,
  );
}

// ---- Logs -----------------------------------------------------------------

function stringifyLogArg(arg: unknown): string {
  if (typeof arg === "string") {
    return arg;
  }
  try {
    return (
      JSON.stringify(arg, (_key, value: unknown) =>
        value instanceof Error
          ? { name: value.name, message: value.message, stack: value.stack }
          : value,
      ) ?? String(arg)
    );
  } catch {
    return String(arg);
  }
}

const CONSOLE_METHODS = ["error", "warn", "log", "info", "debug"] as const;

// Captures every console line written while `run` executes.
async function captureLogs(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(stringifyLogArg).join(" "));
    }),
  );
  try {
    await run();
    return lines.join("\n");
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}

// ---- Tests: start of the OAuth flow ---------------------------------------

describe("M2-T4 GET /auth/discord/webhook", () => {
  it("M2-T4-AC1: redirects to the authorize page with webhook.incoming and sets the webhook cookie", async () => {
    const user = await loginAs("t4_start_user");
    const groupId = await createGroup(user, "Start group");

    const res = await startLink(user.cookie, groupId);

    expect(res.status).toBe(302);
    const target = redirectTarget(res, BASE_URL);
    expect(target.origin).toBe(BASE_URL);
    expect(target.pathname).toBe(FAKE_AUTHORIZE_PATH);
    expect(target.searchParams.get("response_type")).toBe("code");
    expect(target.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(target.searchParams.get("scope")).toBe("webhook.incoming");
    expect(target.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    const state = target.searchParams.get("state") ?? "";
    expect(state.startsWith("wh.")).toBe(true);
    expect(state.length).toBeGreaterThanOrEqual(19);

    const cookie = singleSetCookie(res, WEBHOOK_COOKIE);
    // DEV-012: the cookie also binds the user who started the flow.
    expect(cookie.value).toBe(`${state}|${groupId}|${user.userId}`);
    expect(cookie.attributes.has("httponly")).toBe(true);
    expect(cookie.attributes.has("secure")).toBe(true);
    expect(cookie.attributes.get("samesite")?.toLowerCase()).toBe("lax");
    expect(cookie.attributes.get("path")).toBe("/");
    expect(cookie.attributes.has("domain")).toBe(false);
    expect(cookie.attributes.get("max-age")).toBe("600");

    // A new start gets a new random state.
    const again = await startLink(user.cookie, groupId);
    const secondState =
      redirectTarget(again, BASE_URL).searchParams.get("state") ?? "";
    expect(secondState.startsWith("wh.")).toBe(true);
    expect(secondState).not.toBe(state);

    // With EXTERNALS=real the authorize page is Discord's.
    const real = await startLink(user.cookie, groupId, {
      testEnv: envWith({ EXTERNALS: "real" }),
    });
    expect(real.status).toBe(302);
    const realTarget = redirectTarget(real, BASE_URL);
    expect(realTarget.origin + realTarget.pathname).toBe(REAL_AUTHORIZE);
    expect(realTarget.searchParams.get("scope")).toBe("webhook.incoming");
  });

  it("M2-T4-AC1: without a session is 401; for a non-member or a missing group is 404", async () => {
    const owner = await loginAs("t4_start_owner");
    const stranger = await loginAs("t4_start_stranger");
    const groupId = await createGroup(owner, "Private group");

    const anonymous = await startLink(undefined, groupId);
    await expectError(anonymous, 401, "unauthorized");
    expect(setCookiesNamed(anonymous, WEBHOOK_COOKIE)).toEqual([]);

    const notMember = await startLink(stranger.cookie, groupId);
    await expectError(notMember, 404, "not_found");
    expect(setCookiesNamed(notMember, WEBHOOK_COOKIE)).toEqual([]);

    const missing = await startLink(stranger.cookie, crypto.randomUUID());
    await expectError(missing, 404, "not_found");
  });

  it("M2-T4-AC1: without the Discord config or the encryption key is 500", async () => {
    const user = await loginAs("t4_start_config");
    const groupId = await createGroup(user, "Config group");

    const noClient = await startLink(user.cookie, groupId, {
      testEnv: envWith({ DISCORD_CLIENT_ID: undefined }),
    });
    await expectError(noClient, 500, "login_not_configured");
    expect(setCookiesNamed(noClient, WEBHOOK_COOKIE)).toEqual([]);

    const noKey = await startLink(user.cookie, groupId, {
      testEnv: envWith({ WEBHOOK_ENCRYPTION_KEY: undefined }),
    });
    await expectError(noKey, 500, "webhook_not_configured");
    expect(setCookiesNamed(noKey, WEBHOOK_COOKIE)).toEqual([]);
  });
});

// ---- Tests: callback ------------------------------------------------------

describe("M2-T4 webhook.incoming callback", () => {
  it("M2-T4-AC1: webhook.incoming flow stores ids and AES-GCM token", async () => {
    const user = await loginAs("t4_ac1_user");
    const groupId = await createGroup(user, "AC1 group");
    const before = await groupRow(groupId);
    expect(before.webhook_id).toBeNull();

    const { cookieValue, callback } = await pendingLink(user, groupId);
    expect(callback.searchParams.get("iss")).toBe(DISCORD_ISSUER);
    const res = await callCallback(callback, user, cookieValue);

    expect(res.status).toBe(302);
    const target = redirectTarget(res, BASE_URL);
    expect(target.origin).toBe(BASE_URL);
    expect(target.pathname).toBe(`/g/${groupId}`);
    const cleared = singleSetCookie(res, WEBHOOK_COOKIE);
    expect(isClearingCookie(cleared, Date.now())).toBe(true);
    expect(cleared.attributes.get("path")).toBe("/");

    const row = await groupRow(groupId);
    expect(row.webhook_id).toMatch(/^\d+$/);
    const webhookId = row.webhook_id ?? "";
    await expectLinked(groupId, webhookId);

    // The additional data binds the token to this group and webhook.
    const stored = row.webhook_token ?? "";
    await expect(
      decryptToken(stored, defaultKey(), crypto.randomUUID(), webhookId),
    ).rejects.toThrow();
    await expect(
      decryptToken(stored, defaultKey(), groupId, newWebhookId()),
    ).rejects.toThrow();

    // GroupView: linked, status ok.
    const view = await callApi(`/api/groups/${groupId}`, {
      cookie: user.cookie,
    });
    expect(view.status).toBe(200);
    expect(((await view.json()) as GroupView).channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
  });

  it("M2-T4-AC1: key comes from the secret", async () => {
    const user = await loginAs("t4_ac1_key_user");
    const groupId = await createGroup(user, "Key group");
    const otherKey = randomKey();
    expect(otherKey).not.toBe(defaultKey());
    const testEnv = envWith({ WEBHOOK_ENCRYPTION_KEY: otherKey });

    const { webhookId } = await linkWithOAuth(user, groupId, { testEnv });

    const row = await expectLinked(groupId, webhookId, otherKey);
    await expect(
      decryptToken(row.webhook_token ?? "", defaultKey(), groupId, webhookId),
    ).rejects.toThrow();
    // The test message went out with the token decrypted by the other key.
    await expectOneTestMessage(webhookId);
  });

  it("M2-T4-AC1: callback with a state different from the cookie is 400 and writes nothing", async () => {
    const user = await loginAs("t4_ac1_state_user");
    const groupId = await createGroup(user, "State group");
    const before = await groupRow(groupId);
    const { state, cookieValue, callback } = await pendingLink(user, groupId);

    const otherState = new URL(callback);
    otherState.searchParams.set("state", "wh.a-different-state-0123456789abcd");
    const cases: [string, URL, string | undefined][] = [
      [
        "different cookie state",
        callback,
        `wh.another-state-0123456789abcdef|${groupId}|${user.userId}`,
      ],
      ["different query state", otherState, cookieValue],
      ["missing cookie", callback, undefined],
      ["cookie without group", callback, state],
    ];
    for (const [label, url, cookie] of cases) {
      const res = await callCallback(url, user, cookie);
      expect(res.status, label).toBe(400);
      if (cookie !== undefined) {
        const cleared = singleSetCookie(res, WEBHOOK_COOKIE);
        expect(isClearingCookie(cleared, Date.now()), label).toBe(true);
      }
    }

    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M2-T4-AC1: callback with iss different from https://discord.com is 400 and writes nothing", async () => {
    const user = await loginAs("t4_ac1_iss_user");
    const groupId = await createGroup(user, "Iss group");
    const before = await groupRow(groupId);

    for (const iss of ["https://evil.example", "https://discord.com.evil"]) {
      const { cookieValue, callback } = await pendingLink(user, groupId);
      const url = new URL(callback);
      url.searchParams.set("iss", iss);
      const res = await callCallback(url, user, cookieValue);
      expect(res.status, iss).toBe(400);
    }
    const { cookieValue, callback } = await pendingLink(user, groupId);
    const noIss = new URL(callback);
    noIss.searchParams.delete("iss");
    expect((await callCallback(noIss, user, cookieValue)).status).toBe(400);

    expect(await groupRow(groupId)).toEqual(before);
  });

  it("M2-T4-AC1: callback without a session is 401 and for a non-member group is 404, without writes", async () => {
    const user = await loginAs("t4_ac1_member_user");
    const other = await loginAs("t4_ac1_member_other");
    const groupId = await createGroup(user, "Member group");
    const otherGroupId = await createGroup(other, "Other group");
    const before = await groupRow(groupId);
    const otherBefore = await groupRow(otherGroupId);

    const first = await pendingLink(user, groupId);
    const anonymous = await callCallback(
      first.callback,
      undefined,
      first.cookieValue,
    );
    expect(anonymous.status).toBe(401);

    // A cookie pointing at a group of which the caller is not a member.
    const second = await pendingLink(user, groupId);
    const forged = await callCallback(
      second.callback,
      user,
      `${second.state}|${otherGroupId}|${user.userId}`,
    );
    await expectError(forged, 404, "not_found");

    expect(await groupRow(groupId)).toEqual(before);
    expect(await groupRow(otherGroupId)).toEqual(otherBefore);
  });
});

// ---- Tests: secrecy, test message, plan B, replacement ---------------------

describe("M2-T4 channel link", () => {
  it("M2-T4-AC2: plaintext token never in D1, API responses or logs", async () => {
    const user = await loginAs("t4_ac2_user");
    const groupId = await createGroup(user, "AC2 group");
    const planBId = newWebhookId();
    const failingId = newWebhookId();
    const transcript: Transcript = [];
    let oauthId = "";

    const logs = await captureLogs(async () => {
      // OAuth flow.
      const pending = await pendingLink(user, groupId, { transcript });
      const callback = await callCallback(
        pending.callback,
        user,
        pending.cookieValue,
        { transcript },
      );
      expect(callback.status).toBe(302);
      oauthId = (await groupRow(groupId)).webhook_id ?? "";
      const view = await call(
        `/api/groups/${groupId}`,
        { cookie: user.cookie },
        { transcript },
      );
      expect(view.status).toBe(200);

      // Plan B, then a Discord error on another URL.
      const put = await putWebhook(
        user,
        groupId,
        { json: { url: webhookUrl(planBId) } },
        { transcript },
      );
      expect(put.status).toBe(200);
      const failing = await putWebhook(
        user,
        groupId,
        { json: { url: webhookUrl(failingId) } },
        { transcript, deps: getWebhookAnswers(500) },
      );
      expect(failing.status).toBe(502);
      const after = await call(
        `/api/groups/${groupId}`,
        { cookie: user.cookie },
        { transcript },
      );
      expect(after.status).toBe(200);
    });

    expect(oauthId).toMatch(/^\d+$/);
    const tokens = [
      fakeToken(oauthId),
      fakeToken(planBId),
      fakeToken(failingId),
    ];
    const database = await dumpDatabase();
    const responses = transcript.join("\n\n");
    expect(responses).toContain(`/g/${groupId}`);
    for (const token of tokens) {
      expect(database).not.toContain(token);
      expect(responses).not.toContain(token);
      expect(logs).not.toContain(token);
    }
    // No plaintext token of any webhook, from any test of this file.
    expect(database).not.toContain(FAKE_TOKEN_PREFIX);
    expect(responses).not.toContain(FAKE_TOKEN_PREFIX);
    expect(logs).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M2-T4-AC3: a test message reaches the channel", async () => {
    const user = await loginAs("t4_ac3_user");
    const groupId = await createGroup(user, "AC3 group");

    const { webhookId } = await linkWithOAuth(user, groupId);
    await expectOneTestMessage(webhookId);

    const planBId = newWebhookId();
    const put = await putWebhook(user, groupId, {
      json: { url: webhookUrl(planBId) },
    });
    expect(put.status).toBe(200);
    await expectOneTestMessage(planBId);
  });

  it("M2-T4-AC4: plan B URL gives the same result", async () => {
    const user = await loginAs("t4_ac4_user");
    const groupId = await createGroup(user, "AC4 group");

    const webhookId = newWebhookId();
    const res = await putWebhook(user, groupId, {
      json: { url: webhookUrl(webhookId) },
    });

    expect(res.status).toBe(200);
    const view = (await res.json()) as GroupView;
    expect(view.id).toBe(groupId);
    expect(view.name).toBe("AC4 group");
    expect(view.channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
    await expectLinked(groupId, webhookId);
    await expectOneTestMessage(webhookId);

    // The other accepted forms of a Discord webhook URL.
    const variants: [string, (id: string) => string][] = [
      ["discordapp.com", (id) => webhookUrl(id, "discordapp.com")],
      [
        "ptb with /api/v10",
        (id) =>
          `https://ptb.discord.com/api/v10/webhooks/${id}/${fakeToken(id)}`,
      ],
      [
        "canary with /api/v9 and a trailing slash",
        (id) =>
          `https://canary.discord.com/api/v9/webhooks/${id}/${fakeToken(id)}/`,
      ],
    ];
    for (const [label, url] of variants) {
      const id = newWebhookId();
      const variant = await putWebhook(user, groupId, {
        json: { url: url(id) },
      });
      expect(variant.status, label).toBe(200);
      await expectLinked(groupId, id);
      await expectOneTestMessage(id);
    }
  });

  it("M2-T4-AC4: non-Discord URL is 400", async () => {
    const user = await loginAs("t4_ac4_bad_user");
    const groupId = await createGroup(user, "AC4 bad group");
    const before = await groupRow(groupId);
    const id = newWebhookId();
    const token = fakeToken(id);
    const path = `/api/webhooks/${id}/${token}`;

    const badUrls = [
      `https://example.com${path}`,
      `http://discord.com${path}`,
      `https://discord.com.evil.example${path}`,
      `https://evil.example/https://discord.com${path}`,
      `https://cdn.discord.com${path}`,
      `https://user:pass@discord.com${path}`,
      `https://discord.com:8443${path}`,
      `https://discord.com/api/channels/${id}/messages`,
      `https://discord.com/webhooks/${id}/${token}`,
      `https://discord.com/api/vx/webhooks/${id}/${token}`,
      `https://discord.com/api/webhooks/${id}`,
      `https://discord.com/api/webhooks/abc/${token}`,
      `https://discord.com/api/webhooks/${id}/tok$en`,
      `https://discord.com${path}/extra`,
      "not a url",
      "",
    ];
    for (const url of badUrls) {
      const res = await putWebhook(user, groupId, { json: { url } });
      await expectError(res, 400, "invalid_request");
    }

    const badBodies: [string, ApiRequestOptions][] = [
      ["empty object", { json: {} }],
      ["url not a string", { json: { url: 123 } }],
      ["extra key", { json: { url: webhookUrl(id), name: "x" } }],
      [
        "url over 500 chars",
        {
          json: {
            url: `https://discord.com/api/webhooks/${id}/${"a".repeat(MAX_URL_LENGTH)}`,
          },
        },
      ],
      ["null", { json: null }],
      ["array", { json: [webhookUrl(id)] }],
      ["malformed JSON", { rawBody: "{" }],
    ];
    for (const [label, body] of badBodies) {
      const res = await putWebhook(user, groupId, body);
      expect(res.status, label).toBe(400);
      expect(await res.text(), label).toBe(
        JSON.stringify({ error: "invalid_request" }),
      );
    }

    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(id)).toEqual([]);
  });

  it("M2-T4-AC4: a URL that Discord refuses is 400 invalid_webhook and is not saved", async () => {
    const user = await loginAs("t4_ac4_refused_user");
    const groupId = await createGroup(user, "AC4 refused group");
    const before = await groupRow(groupId);

    // Wrong token: the fake's Get Webhook answers 401.
    const id = newWebhookId();
    const wrongToken = await putWebhook(user, groupId, {
      json: { url: `https://discord.com/api/webhooks/${id}/wrong-token` },
    });
    await expectError(wrongToken, 400, "invalid_webhook");

    // Unknown webhook: Get Webhook answers 404.
    const unknown = newWebhookId();
    const notFound = await putWebhook(
      user,
      groupId,
      { json: { url: webhookUrl(unknown) } },
      { deps: getWebhookAnswers(404) },
    );
    await expectError(notFound, 400, "invalid_webhook");

    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(id)).toEqual([]);
    expect(await messagesFor(unknown)).toEqual([]);
  });

  it("M2-T4-AC4: another Discord error is 502 discord_error and is not saved", async () => {
    const user = await loginAs("t4_ac4_502_user");
    const groupId = await createGroup(user, "AC4 502 group");
    const before = await groupRow(groupId);

    const id = newWebhookId();
    const res = await putWebhook(
      user,
      groupId,
      { json: { url: webhookUrl(id) } },
      { deps: getWebhookAnswers(500) },
    );
    await expectError(res, 502, "discord_error");

    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(id)).toEqual([]);
  });

  it("M2-T4-AC4: plan B needs a session, membership and the encryption key", async () => {
    const owner = await loginAs("t4_ac4_auth_owner");
    const stranger = await loginAs("t4_ac4_auth_stranger");
    const groupId = await createGroup(owner, "AC4 auth group");
    const before = await groupRow(groupId);
    const id = newWebhookId();
    const body = { json: { url: webhookUrl(id) } };

    const anonymous = await call(`/api/groups/${groupId}/webhook`, {
      method: "PUT",
      ...body,
    });
    await expectError(anonymous, 401, "unauthorized");

    await expectError(
      await putWebhook(stranger, groupId, body),
      404,
      "not_found",
    );
    await expectError(
      await putWebhook(stranger, crypto.randomUUID(), body),
      404,
      "not_found",
    );

    const noKey = await putWebhook(owner, groupId, body, {
      testEnv: envWith({ WEBHOOK_ENCRYPTION_KEY: undefined }),
    });
    await expectError(noKey, 500, "webhook_not_configured");

    expect(await groupRow(groupId)).toEqual(before);
    expect(await messagesFor(id)).toEqual([]);
  });

  it("M2-T4-AC5: a new link replaces the previous webhook", async () => {
    const user = await loginAs("t4_ac5_user");
    const groupId = await createGroup(user, "AC5 group");

    const first = await linkWithOAuth(user, groupId);
    await expectLinked(groupId, first.webhookId);

    // The channel was marked invalid (M5-T4): a new link makes it ok again.
    await setWebhookStatus(groupId, "invalid");
    const second = newWebhookId();
    const put = await putWebhook(user, groupId, {
      json: { url: webhookUrl(second) },
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as GroupView).channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
    const secondRow = await expectLinked(groupId, second);

    await setWebhookStatus(groupId, "invalid");
    const third = await linkWithOAuth(user, groupId);
    expect(third.webhookId).not.toBe(first.webhookId);
    expect(third.webhookId).not.toBe(second);
    const thirdRow = await expectLinked(groupId, third.webhookId);
    expect(thirdRow.webhook_token).not.toBe(secondRow.webhook_token);

    const view = await callApi(`/api/groups/${groupId}`, {
      cookie: user.cookie,
    });
    expect(((await view.json()) as GroupView).channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
    // One group row: replaced, not added.
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM groups WHERE id = ?",
    )
      .bind(groupId)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
  });
});
