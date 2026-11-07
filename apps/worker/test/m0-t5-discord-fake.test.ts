import { fakeDiscordProfile } from "@mtg-draft/fakes";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createExternalFetch } from "../src/externals";
import worker from "../src/index";
import { BlockedNetworkError, takeBlockedRequests } from "./network-guard";

// Acceptance tests for M0-T5-AC1: with EXTERNALS=fake the Discord fake answers
// authorize, token, /users/@me and Execute Webhook, stores the webhook
// messages and a local endpoint lists them (D-020).
//
// Worker code calls the real Discord URLs through `createExternalFetch(env)`;
// in fake mode the request is served in process, without network. The routes
// for the browser live under /__fakes/* and exist only with ENV=local and
// EXTERNALS=fake. The test env (vitest.config.ts) sets ENV=local and
// EXTERNALS=fake.
//
// The webhook message store is shared in the isolate: every assertion filters
// by this file's own webhook id and unique content markers.

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

type WorkerModule = {
  fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Response | Promise<Response>;
};

const REDIRECT_URI = "http://localhost:5173/auth/callback";
const CLIENT_ID = "fake-client-id";
const CLIENT_SECRET = "fake-client-secret";
const DISCORD_ISSUER = "https://discord.com";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function jsonObject(res: Response): Promise<Record<string, unknown>> {
  const body: unknown = await res.json();
  if (!isRecord(body)) {
    throw new Error(`expected a JSON object, got ${JSON.stringify(body)}`);
  }
  return body;
}

async function jsonArray(res: Response): Promise<unknown[]> {
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`expected a JSON array, got ${JSON.stringify(body)}`);
  }
  return body;
}

function stringField(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} is not a non-empty string: ${JSON.stringify(obj)}`);
  }
  return value;
}

function externalFetch(): FetchLike {
  return createExternalFetch(env);
}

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

// Calls the Worker module directly, so the test can choose the env.
async function fetchWorkerWithEnv(
  url: string,
  testEnv: Env,
  init?: RequestInit,
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await (worker as unknown as WorkerModule).fetch(
    new Request(url, init),
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

function authorizeQuery(params: {
  scope: string;
  state: string;
  fakeUser?: string;
}): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: params.scope,
    state: params.state,
  });
  if (params.fakeUser !== undefined) {
    query.set("fake_user", params.fakeUser);
  }
  return query.toString();
}

// Runs the authorize step and returns the code from the redirect.
async function authorize(
  doFetch: FetchLike,
  authorizeUrl: string,
  params: { scope: string; fakeUser?: string },
): Promise<string> {
  const state = crypto.randomUUID();
  const res = await doFetch(
    `${authorizeUrl}?${authorizeQuery({ ...params, state })}`,
    { redirect: "manual" },
  );
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "");
  expect(location.searchParams.get("state")).toBe(state);
  const code = location.searchParams.get("code");
  if (code === null || code === "") {
    throw new Error(`no code in ${location.href}`);
  }
  return code;
}

function tokenForm(code: string, redirectUri = REDIRECT_URI): URLSearchParams {
  return new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
  });
}

async function exchangeCode(
  doFetch: FetchLike,
  tokenUrl: string,
  form: URLSearchParams,
): Promise<Response> {
  return doFetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

async function getToken(
  scope: string,
  fakeUser?: string,
): Promise<Record<string, unknown>> {
  const doFetch = externalFetch();
  const code = await authorize(
    doFetch,
    "https://discord.com/oauth2/authorize",
    {
      scope,
      fakeUser,
    },
  );
  const res = await exchangeCode(
    doFetch,
    "https://discord.com/api/v10/oauth2/token",
    tokenForm(code),
  );
  expect(res.status).toBe(200);
  return jsonObject(res);
}

async function getWebhook(): Promise<{ id: string; token: string }> {
  const body = await getToken("webhook.incoming");
  const webhook = body.webhook;
  if (!isRecord(webhook)) {
    throw new Error(`no webhook in token response: ${JSON.stringify(body)}`);
  }
  return {
    id: stringField(webhook, "id"),
    token: stringField(webhook, "token"),
  };
}

async function executeWebhook(
  url: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  return externalFetch()(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function listMessages(
  webhookId: string,
): Promise<Record<string, unknown>[]> {
  const res = await exports.default.fetch(
    `http://localhost/__fakes/discord/messages?webhook_id=${encodeURIComponent(webhookId)}`,
  );
  expect(res.status).toBe(200);
  const items = await jsonArray(res);
  return items.filter(isRecord);
}

function withContent(
  messages: Record<string, unknown>[],
  content: string,
): Record<string, unknown>[] {
  return messages.filter((message) => message.content === content);
}

describe("M0-T5 Discord fake", () => {
  it("M0-T5-AC1: authorize redirects to redirect_uri with code, state and iss", async () => {
    const sources: [string, FetchLike][] = [
      [
        "http://localhost/__fakes/discord/oauth2/authorize",
        (input, init) => exports.default.fetch(input, init),
      ],
      ["https://discord.com/oauth2/authorize", externalFetch()],
    ];

    for (const [authorizeUrl, doFetch] of sources) {
      const state = crypto.randomUUID();
      const res = await doFetch(
        `${authorizeUrl}?${authorizeQuery({ scope: "identify", state, fakeUser: "alice" })}`,
        { redirect: "manual" },
      );

      expect(res.status, authorizeUrl).toBe(302);
      const location = new URL(res.headers.get("location") ?? "");
      expect(`${location.origin}${location.pathname}`, authorizeUrl).toBe(
        REDIRECT_URI,
      );
      expect(location.searchParams.get("code"), authorizeUrl).toMatch(/.+/);
      expect(location.searchParams.get("state"), authorizeUrl).toBe(state);
      expect(location.searchParams.get("iss"), authorizeUrl).toBe(
        DISCORD_ISSUER,
      );
    }
  });

  it("M0-T5-AC1: token exchange accepts only form-urlencoded", async () => {
    const doFetch = externalFetch();
    const authorizeUrl = "https://discord.com/oauth2/authorize";

    for (const tokenUrl of [
      "https://discord.com/api/v10/oauth2/token",
      "https://discord.com/api/oauth2/token",
    ]) {
      // Form body: accepted.
      const code = await authorize(doFetch, authorizeUrl, {
        scope: "identify",
      });
      const res = await exchangeCode(doFetch, tokenUrl, tokenForm(code));
      expect(res.status, tokenUrl).toBe(200);
      const body = await jsonObject(res);
      expect(stringField(body, "access_token")).not.toBe("");
      expect(stringField(body, "refresh_token")).not.toBe("");
      expect(body.token_type).toBe("Bearer");
      expect(body.expires_in).toEqual(expect.any(Number));
      expect(body.expires_in as number).toBeGreaterThan(0);
      expect(body.scope).toBe("identify");
      expect(body).not.toHaveProperty("webhook");

      // Same fields as JSON: rejected.
      const jsonCode = await authorize(doFetch, authorizeUrl, {
        scope: "identify",
      });
      const jsonRes = await doFetch(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(tokenForm(jsonCode))),
      });
      expect(jsonRes.status, `${tokenUrl} with JSON`).toBeGreaterThanOrEqual(
        400,
      );
      expect(jsonRes.status, `${tokenUrl} with JSON`).toBeLessThan(500);
    }
  });

  it("M0-T5-AC1: token exchange checks grant_type and redirect_uri", async () => {
    const doFetch = externalFetch();
    const tokenUrl = "https://discord.com/api/v10/oauth2/token";
    const code = await authorize(
      doFetch,
      "https://discord.com/oauth2/authorize",
      { scope: "identify" },
    );

    const wrongRedirect = await exchangeCode(
      doFetch,
      tokenUrl,
      tokenForm(code, "http://localhost:5173/other"),
    );
    expect(wrongRedirect.status).toBeGreaterThanOrEqual(400);
    expect(wrongRedirect.status).toBeLessThan(500);

    const wrongGrant = tokenForm(code);
    wrongGrant.set("grant_type", "client_credentials");
    const wrongGrantRes = await exchangeCode(doFetch, tokenUrl, wrongGrant);
    expect(wrongGrantRes.status).toBeGreaterThanOrEqual(400);
    expect(wrongGrantRes.status).toBeLessThan(500);

    const badCode = await exchangeCode(
      doFetch,
      tokenUrl,
      tokenForm("not-a-code"),
    );
    expect(badCode.status).toBeGreaterThanOrEqual(400);
    expect(badCode.status).toBeLessThan(500);
  });

  it("M0-T5-AC1: users/@me returns id, username, global_name, avatar", async () => {
    const profile = fakeDiscordProfile("alice");
    // Deterministic: same name, same profile; other name, other id.
    expect(fakeDiscordProfile("alice")).toEqual(profile);
    expect(fakeDiscordProfile("bob").id).not.toBe(profile.id);
    expect(profile.id).toMatch(/^\d+$/);

    const token = await getToken("identify", "alice");
    const accessToken = stringField(token, "access_token");
    const doFetch = externalFetch();

    const res = await doFetch("https://discord.com/api/v10/users/@me", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    const me = await jsonObject(res);
    for (const key of ["id", "username", "global_name", "avatar"]) {
      expect(me).toHaveProperty(key);
    }
    expect(me).toMatchObject(profile);

    const noToken = await doFetch("https://discord.com/api/v10/users/@me");
    expect(noToken.status).toBe(401);

    const badToken = await doFetch("https://discord.com/api/v10/users/@me", {
      headers: { authorization: "Bearer not-a-token" },
    });
    expect(badToken.status).toBe(401);
  });

  it("M0-T5-AC1: webhook.incoming token has webhook.id, webhook.token, channel_id, guild_id", async () => {
    const body = await getToken("webhook.incoming");

    expect(String(body.scope).split(" ")).toContain("webhook.incoming");
    expect(stringField(body, "access_token")).not.toBe("");
    const webhook = body.webhook;
    if (!isRecord(webhook)) {
      throw new Error(`no webhook in token response: ${JSON.stringify(body)}`);
    }
    expect(stringField(webhook, "id")).toMatch(/^\d+$/);
    expect(stringField(webhook, "token")).not.toBe("");
    expect(stringField(webhook, "channel_id")).toMatch(/^\d+$/);
    expect(stringField(webhook, "guild_id")).toMatch(/^\d+$/);
  });

  it("M0-T5-AC1: Execute Webhook stores the message and the local endpoint lists it", async () => {
    const webhook = await getWebhook();
    const marker = crypto.randomUUID();
    const waitedContent = `<@123456789> it is your turn ${marker}`;
    const noWaitContent = `new round ${marker}`;
    const allowedMentions = { users: ["123456789"] };

    const waited = await executeWebhook(
      `https://discord.com/api/v10/webhooks/${webhook.id}/${webhook.token}?wait=true`,
      {
        content: waitedContent,
        allowed_mentions: allowedMentions,
        flags: 4096,
      },
    );
    expect(waited.status).toBe(200);
    const message = await jsonObject(waited);
    expect(message.content).toBe(waitedContent);
    expect(message.flags).toBe(4096);
    expect(message.webhook_id).toBe(webhook.id);

    // Unversioned path, no wait: 204 without body.
    const noWait = await executeWebhook(
      `https://discord.com/api/webhooks/${webhook.id}/${webhook.token}`,
      { content: noWaitContent, allowed_mentions: { users: [] } },
    );
    expect(noWait.status).toBe(204);
    expect(await noWait.text()).toBe("");

    const messages = await listMessages(webhook.id);
    for (const item of messages) {
      if ("webhook_id" in item) {
        expect(item.webhook_id).toBe(webhook.id);
      }
    }
    expect(withContent(messages, waitedContent)).toEqual([
      expect.objectContaining({
        content: waitedContent,
        allowed_mentions: allowedMentions,
        flags: 4096,
      }),
    ]);
    expect(withContent(messages, noWaitContent)).toEqual([
      expect.objectContaining({
        content: noWaitContent,
        allowed_mentions: { users: [] },
      }),
    ]);
  });

  it("M0-T5-AC1: wrong webhook token is 401 and content over 2000 chars is 400", async () => {
    const webhook = await getWebhook();
    const marker = crypto.randomUUID();
    const base = `https://discord.com/api/v10/webhooks/${webhook.id}`;

    const wrongContent = `wrong token ${marker}`;
    const wrongToken = await executeWebhook(
      `${base}/${webhook.token}-wrong?wait=true`,
      { content: wrongContent },
    );
    expect(wrongToken.status).toBe(401);

    const tooLong = `${marker} `.padEnd(2001, "x");
    expect(tooLong).toHaveLength(2001);
    const tooLongRes = await executeWebhook(
      `${base}/${webhook.token}?wait=true`,
      { content: tooLong },
    );
    expect(tooLongRes.status).toBe(400);

    const maxLength = `${marker} `.padEnd(2000, "y");
    expect(maxLength).toHaveLength(2000);
    const maxLengthRes = await executeWebhook(`${base}/${webhook.token}`, {
      content: maxLength,
    });
    expect(maxLengthRes.status).toBe(204);

    const messages = await listMessages(webhook.id);
    expect(withContent(messages, wrongContent)).toEqual([]);
    expect(withContent(messages, tooLong)).toEqual([]);
    expect(withContent(messages, maxLength)).toHaveLength(1);
  });

  it("M0-T5-AC1: fake routes are 404 unless ENV=local and EXTERNALS=fake", async () => {
    const paths = [
      "/__fakes/discord/messages?webhook_id=1",
      `/__fakes/discord/oauth2/authorize?${authorizeQuery({ scope: "identify", state: "s" })}`,
    ];
    const init: RequestInit = { redirect: "manual" };

    // Control: the same call path with the test env serves the fakes.
    const control = await fetchWorkerWithEnv(
      `http://localhost${paths[0]}`,
      envWith({}),
      init,
    );
    expect(control.status).toBe(200);

    const cases: [string, Env][] = [
      ["ENV=production", envWith({ ENV: "production" })],
      ["EXTERNALS=real", envWith({ EXTERNALS: "real" })],
      ["ENV missing", envWith({ ENV: undefined })],
      ["EXTERNALS missing", envWith({ EXTERNALS: undefined })],
      [
        "ENV=production, EXTERNALS=real",
        envWith({ ENV: "production", EXTERNALS: "real" }),
      ],
    ];
    for (const [label, testEnv] of cases) {
      for (const path of paths) {
        const res = await fetchWorkerWithEnv(
          `http://localhost${path}`,
          testEnv,
          init,
        );
        expect(res.status, `${label} ${path}`).toBe(404);
      }
    }
  });

  it("M0-T5-AC1: externalFetch serves discord.com in process without network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let networkCalls: number;
    try {
      const token = await getToken("identify", "carol");
      const doFetch = externalFetch();
      const me = await doFetch("https://discord.com/api/v10/users/@me", {
        headers: {
          authorization: `Bearer ${stringField(token, "access_token")}`,
        },
      });
      expect(me.status).toBe(200);
      expect(await jsonObject(me)).toMatchObject(fakeDiscordProfile("carol"));

      // discordapp.com is the same fake.
      const legacy = await doFetch(
        new URL("https://discordapp.com/api/v10/users/@me"),
      );
      expect(legacy.status).toBe(401);
    } finally {
      networkCalls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
    }

    expect(networkCalls).toBe(0);
    expect(takeBlockedRequests()).toEqual([]);
  });

  it("M0-T5-AC1: externalFetch uses the network unless ENV=local and EXTERNALS=fake", async () => {
    const url = "https://discord.com/api/v10/users/@me";

    for (const overrides of [
      { EXTERNALS: "real" },
      { ENV: "production" },
    ] as const) {
      const error: unknown = await createExternalFetch(envWith(overrides))(
        url,
      ).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      // The test network guard blocks the real host: no fake answered.
      expect(error, JSON.stringify(overrides)).toBeInstanceOf(
        BlockedNetworkError,
      );
      expect(takeBlockedRequests(), JSON.stringify(overrides)).toEqual([url]);
    }
  });
});
