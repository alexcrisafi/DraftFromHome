import { fakeDiscordProfile } from "@mtg-draft/fakes";
import { discordAvatarUrl } from "@mtg-draft/shared";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { hashSessionToken } from "../src/auth/session";
import { createExternalFetch, type ExternalFetch } from "../src/externals";
import {
  isClearingCookie,
  redirectTarget,
  setCookiesNamed,
  singleSetCookie,
  type SetCookie,
} from "./helpers/http";

// Acceptance tests for M2-T1: login with Discord OAuth2, app sessions and
// logout (design: Integrazione Discord > Login con OAuth2; Permessi e
// sicurezza > Regole; D-031, DEV-004).
//
// The routes come from createApp(deps). Every test injects an externalFetch
// that wraps the real createExternalFetch(env) and records each outgoing
// request: in fake mode the Discord fake is served in process, so a spy on
// globalThis.fetch would not see the calls.
//
// The flow in fake mode: /auth/discord/login -> the Worker's own
// /__fakes/discord/oauth2/authorize?...&fake_user=<name> -> callback URL with
// code, state and iss -> /auth/discord/callback with the state cookie.
//
// The test env (vitest.config.ts) sets ENV=local, EXTERNALS=fake,
// DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET and APP_BASE_URL. D1 is isolated
// per file, not per test (D-019): every test uses its own fake user name.

const BASE = "http://localhost";
const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT_URI = `${BASE}/auth/discord/callback`;
const DISCORD_ISSUER = "https://discord.com";
const REAL_AUTHORIZE = "https://discord.com/oauth2/authorize";
const FAKE_AUTHORIZE_PATH = "/__fakes/discord/oauth2/authorize";
const TOKEN_URL = "https://discord.com/api/oauth2/token";
const STATE_COOKIE = "__Host-oauth_state";
const SESSION_COOKIE = "__Host-session";

type AppLike = {
  fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Response | Promise<Response>;
};

type RecordedCall = {
  url: string;
  method: string;
  headers: Headers;
  body: string;
  // Clone of the response, when the call did not throw.
  response?: Response;
};

type Harness = {
  calls: RecordedCall[];
  fetch(request: Request, testEnv?: Env): Promise<Response>;
};

type UserRow = {
  id: string;
  discord_id: string;
  username: string;
  display_name: string | null;
  avatar: string | null;
  timezone: string;
};

type SessionRow = { id: string; user_id: string; expires_at: number };

type PendingCallback = {
  // Value of the state cookie set by /auth/discord/login.
  state: string;
  // Callback URL produced by the fake authorize page.
  callback: URL;
};

// ---- App and recording ----------------------------------------------------

async function callApp(
  app: AppLike,
  request: Request,
  testEnv: Env,
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await app.fetch(request, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function harnessWith(
  externalFetch: (appEnv: Env) => ExternalFetch,
  calls: RecordedCall[] = [],
): Harness {
  const app: AppLike = createApp({ externalFetch });
  return {
    calls,
    fetch: (request, testEnv = env) => callApp(app, request, testEnv),
  };
}

// App whose external calls go to the fakes and are recorded.
function recordingHarness(): Harness {
  const calls: RecordedCall[] = [];
  return harnessWith((appEnv) => {
    const inner = createExternalFetch(appEnv);
    return async (input, init) => {
      const request = new Request(input, init);
      const body = new TextDecoder().decode(
        await request.clone().arrayBuffer(),
      );
      const call: RecordedCall = {
        url: request.url,
        method: request.method,
        headers: new Headers(request.headers),
        body,
      };
      calls.push(call);
      const response = await inner(request);
      call.response = response.clone();
      return response;
    };
  }, calls);
}

// Copy of the test env with some bindings changed.
function envWith(overrides: Record<string, string>): Env {
  return { ...env, ...overrides } as unknown as Env;
}

function appRequest(
  path: string,
  options: { method?: string; cookies?: Record<string, string> } = {},
): Request {
  const headers = new Headers();
  if (options.cookies !== undefined) {
    headers.set(
      "cookie",
      Object.entries(options.cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    );
  }
  return new Request(new URL(path, BASE), {
    method: options.method ?? "GET",
    headers,
    redirect: "manual",
  });
}

function pathAndQuery(url: URL): string {
  return url.pathname + url.search;
}

function callbackRequest(callback: URL, stateCookie?: string): Request {
  return appRequest(
    pathAndQuery(callback),
    stateCookie === undefined
      ? {}
      : { cookies: { [STATE_COOKIE]: stateCookie } },
  );
}

// ---- Login flow -----------------------------------------------------------

// Starts the login, follows the fake authorize page as `user` and returns
// the state cookie and the callback URL, without calling the callback.
async function pendingCallback(
  h: Harness,
  user: string,
): Promise<PendingCallback> {
  const login = await h.fetch(appRequest("/auth/discord/login"));
  expect(login.status).toBe(302);
  const state = singleSetCookie(login, STATE_COOKIE).value;

  const authorize = redirectTarget(login, BASE);
  expect(authorize.origin).toBe(BASE);
  expect(authorize.pathname).toBe(FAKE_AUTHORIZE_PATH);
  authorize.searchParams.set("fake_user", user);

  const page = await h.fetch(appRequest(pathAndQuery(authorize)));
  expect(page.status).toBe(302);
  const callback = redirectTarget(page, BASE);
  expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
  return { state, callback };
}

// Full login as `user`; returns the session cookie value.
async function completeLogin(h: Harness, user: string): Promise<string> {
  const { state, callback } = await pendingCallback(h, user);
  const res = await h.fetch(callbackRequest(callback, state));
  expect(res.status).toBe(302);
  return singleSetCookie(res, SESSION_COOKIE).value;
}

function apiMe(h: Harness, sessionToken?: string): Promise<Response> {
  return h.fetch(
    appRequest(
      "/api/me",
      sessionToken === undefined
        ? {}
        : { cookies: { [SESSION_COOKIE]: sessionToken } },
    ),
  );
}

// ---- Assertions -----------------------------------------------------------

function expectSessionCookieAttributes(cookie: SetCookie): void {
  expect(cookie.value).not.toBe("");
  expect(cookie.attributes.has("httponly")).toBe(true);
  expect(cookie.attributes.has("secure")).toBe(true);
  expect(cookie.attributes.get("samesite")?.toLowerCase()).toBe("lax");
  expect(cookie.attributes.get("path")).toBe("/");
  expect(cookie.attributes.has("domain")).toBe(false);
  expect(cookie.attributes.get("max-age")).toMatch(/^\d+$/);
  expect(Number(cookie.attributes.get("max-age"))).toBeGreaterThan(0);
}

function expectAuthorizeQuery(target: URL): string {
  expect(target.searchParams.get("response_type")).toBe("code");
  expect(target.searchParams.get("scope")).toBe("identify");
  expect(target.searchParams.get("client_id")).toBe(CLIENT_ID);
  expect(target.searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
  const state = target.searchParams.get("state") ?? "";
  expect(state.length).toBeGreaterThanOrEqual(16);
  return state;
}

async function expectUnauthorized(res: Response): Promise<void> {
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
}

function tokenCalls(h: Harness): RecordedCall[] {
  return h.calls.filter((call) => call.url === TOKEN_URL);
}

function identityCalls(h: Harness): RecordedCall[] {
  return h.calls.filter((call) => {
    const url = new URL(call.url);
    return (
      url.hostname === "discord.com" &&
      /^\/api(\/v\d+)?\/users\/@me$/.test(url.pathname)
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(obj: unknown, key: string): string {
  const value = isRecord(obj) ? obj[key] : undefined;
  if (typeof value !== "string" || value === "") {
    throw new Error(`${key} is not a non-empty string: ${JSON.stringify(obj)}`);
  }
  return value;
}

// ---- D1 -------------------------------------------------------------------

async function usersByDiscordId(discordId: string): Promise<UserRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, discord_id, username, display_name, avatar, timezone FROM users WHERE discord_id = ?",
  )
    .bind(discordId)
    .all<UserRow>();
  return results;
}

async function sessionById(id: string): Promise<SessionRow | null> {
  return env.DB.prepare(
    "SELECT id, user_id, expires_at FROM sessions WHERE id = ?",
  )
    .bind(id)
    .first<SessionRow>();
}

async function rowCounts(): Promise<{ users: number; sessions: number }> {
  const users = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{
    n: number;
  }>();
  const sessions = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM sessions",
  ).first<{ n: number }>();
  return { users: users?.n ?? -1, sessions: sessions?.n ?? -1 };
}

async function insertUser(fields: {
  discordId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  timezone: string;
}): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, discord_id, username, display_name, avatar, timezone) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      fields.discordId,
      fields.username,
      fields.displayName,
      fields.avatar,
      fields.timezone,
    )
    .run();
  return id;
}

async function insertSession(
  token: string,
  userId: string,
  expiresAt: number,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)",
  )
    .bind(await hashSessionToken(token), userId, expiresAt)
    .run();
}

// Every row of every application table, as JSON text.
async function dumpDatabase(): Promise<{ tables: string[]; json: string }> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name",
  ).all<{ name: string }>();
  const tables = results.map((row) => row.name);
  const dump: Record<string, unknown[]> = {};
  for (const table of tables) {
    const rows = await env.DB.prepare(
      `SELECT * FROM "${table.replaceAll('"', '""')}"`,
    ).all();
    dump[table] = rows.results;
  }
  const json = JSON.stringify(dump, (_key, value: unknown) =>
    value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
  );
  return { tables, json };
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
async function captureLogs<T>(
  run: () => Promise<T>,
): Promise<{ result: T; logs: string }> {
  const lines: string[] = [];
  const spies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(stringifyLogArg).join(" "));
    }),
  );
  try {
    const result = await run();
    return { result, logs: lines.join("\n") };
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}

// ---- Tests ----------------------------------------------------------------

describe("M2-T1 login with Discord", () => {
  it("M2-T1-AC1: login redirects to the fake authorize with code, identify and state, and sets the state cookie", async () => {
    const h = recordingHarness();

    const first = await h.fetch(appRequest("/auth/discord/login"));
    expect(first.status).toBe(302);
    const target = redirectTarget(first, BASE);
    expect(target.origin).toBe(BASE);
    expect(target.pathname).toBe(FAKE_AUTHORIZE_PATH);
    const state = expectAuthorizeQuery(target);

    const cookie = singleSetCookie(first, STATE_COOKIE);
    expect(cookie.value).toBe(state);
    expect(cookie.attributes.has("httponly")).toBe(true);
    expect(cookie.attributes.has("secure")).toBe(true);
    expect(cookie.attributes.get("samesite")?.toLowerCase()).toBe("lax");
    expect(cookie.attributes.get("path")).toBe("/");
    expect(cookie.attributes.has("domain")).toBe(false);
    expect(cookie.attributes.get("max-age")).toBe("600");
    expect(setCookiesNamed(first, SESSION_COOKIE)).toEqual([]);

    // A new login gets a new random state.
    const second = await h.fetch(appRequest("/auth/discord/login"));
    expect(second.status).toBe(302);
    const secondState = expectAuthorizeQuery(redirectTarget(second, BASE));
    expect(singleSetCookie(second, STATE_COOKIE).value).toBe(secondState);
    expect(secondState).not.toBe(state);

    // The login itself calls no external service.
    expect(h.calls).toEqual([]);
  });

  it("M2-T1-AC1: with EXTERNALS=real the authorize URL is https://discord.com/oauth2/authorize", async () => {
    const h = recordingHarness();

    const res = await h.fetch(
      appRequest("/auth/discord/login"),
      envWith({ EXTERNALS: "real" }),
    );

    expect(res.status).toBe(302);
    const target = redirectTarget(res, BASE);
    expect(target.origin + target.pathname).toBe(REAL_AUTHORIZE);
    const state = expectAuthorizeQuery(target);
    expect(singleSetCookie(res, STATE_COOKIE).value).toBe(state);
    expect(h.calls).toEqual([]);
  });

  it("M2-T1-AC2: callback with state different from the cookie is 400 and creates no session", async () => {
    const name = "ac2_state_user";
    const h = recordingHarness();
    const { state, callback } = await pendingCallback(h, name);
    const before = await rowCounts();

    const withoutState = new URL(callback);
    withoutState.searchParams.delete("state");
    const emptyState = new URL(callback);
    emptyState.searchParams.set("state", "");

    const cases: [string, Request][] = [
      [
        "different state",
        callbackRequest(callback, "a-different-state-value-0123456789"),
      ],
      ["missing cookie", callbackRequest(callback)],
      ["missing state", callbackRequest(withoutState, state)],
      ["empty state and empty cookie", callbackRequest(emptyState, "")],
    ];

    for (const [label, request] of cases) {
      const res = await h.fetch(request);
      expect(res.status, label).toBe(400);
      expect(setCookiesNamed(res, SESSION_COOKIE), label).toEqual([]);
    }

    expect(await rowCounts()).toEqual(before);
    expect(await usersByDiscordId(fakeDiscordProfile(name).id)).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("M2-T1-AC3: callback with iss different from https://discord.com is 400", async () => {
    const name = "ac3_iss_user";
    const h = recordingHarness();
    const { state, callback } = await pendingCallback(h, name);
    expect(callback.searchParams.get("iss")).toBe(DISCORD_ISSUER);
    const before = await rowCounts();

    const variants: [string, string | undefined][] = [
      ["other host", "https://evil.example"],
      ["suffix", "https://discord.com.evil"],
      ["missing", undefined],
    ];

    for (const [label, iss] of variants) {
      const url = new URL(callback);
      if (iss === undefined) {
        url.searchParams.delete("iss");
      } else {
        url.searchParams.set("iss", iss);
      }
      const res = await h.fetch(callbackRequest(url, state));
      expect(res.status, label).toBe(400);
      expect(setCookiesNamed(res, SESSION_COOKIE), label).toEqual([]);
    }

    expect(await rowCounts()).toEqual(before);
    expect(await usersByDiscordId(fakeDiscordProfile(name).id)).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("M2-T1-AC4: valid callback creates the user and sets the session cookie", async () => {
    const name = "ac4_new_user";
    const profile = fakeDiscordProfile(name);
    expect(await usersByDiscordId(profile.id)).toEqual([]);
    const h = recordingHarness();
    const { state, callback } = await pendingCallback(h, name);

    const res = await h.fetch(callbackRequest(callback, state));

    expect(res.status).toBe(302);
    const home = redirectTarget(res, BASE);
    expect(home.origin).toBe(BASE);
    expect(home.pathname).toBe("/");

    const users = await usersByDiscordId(profile.id);
    expect(users).toHaveLength(1);
    const user = users[0];
    expect(user).toMatchObject({
      discord_id: profile.id,
      username: profile.username,
      display_name: profile.global_name,
      avatar: profile.avatar,
    });

    const session = singleSetCookie(res, SESSION_COOKIE);
    expectSessionCookieAttributes(session);
    const row = await sessionById(await hashSessionToken(session.value));
    expect(row).not.toBeNull();
    expect(row?.user_id).toBe(user?.id);
    expect(row?.expires_at).toBeGreaterThan(Date.now());

    const stateCookie = singleSetCookie(res, STATE_COOKIE);
    expect(isClearingCookie(stateCookie, Date.now())).toBe(true);
    expect(stateCookie.attributes.get("path")).toBe("/");

    const me = await apiMe(h, session.value);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: user?.id,
      username: profile.username,
      displayName: profile.global_name,
      avatar: profile.avatar,
      avatarUrl: discordAvatarUrl(profile.id, profile.avatar),
      timezone: "Europe/Rome",
    });
  });

  it("M2-T1-AC4: valid callback updates an existing user without duplicating it", async () => {
    const name = "ac4_existing_user";
    const profile = fakeDiscordProfile(name);
    const existingId = await insertUser({
      discordId: profile.id,
      username: "stale_name",
      displayName: "Stale Name",
      avatar: "stale-avatar-hash",
      timezone: "Asia/Tokyo",
    });
    const h = recordingHarness();

    const sessionToken = await completeLogin(h, name);

    const users = await usersByDiscordId(profile.id);
    expect(users).toEqual([
      {
        id: existingId,
        discord_id: profile.id,
        username: profile.username,
        display_name: profile.global_name,
        avatar: profile.avatar,
        // The app setting is not reset by the login.
        timezone: "Asia/Tokyo",
      },
    ]);
    const row = await sessionById(await hashSessionToken(sessionToken));
    expect(row?.user_id).toBe(existingId);

    // A second login keeps a single user row.
    await completeLogin(h, name);
    expect(await usersByDiscordId(profile.id)).toHaveLength(1);

    const me = await apiMe(h, sessionToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: existingId,
      username: profile.username,
      displayName: profile.global_name,
      avatar: profile.avatar,
      avatarUrl: discordAvatarUrl(profile.id, profile.avatar),
      timezone: "Asia/Tokyo",
    });
  });

  it("M2-T1-AC5: code exchange is a form-urlencoded POST with client credentials", async () => {
    const h = recordingHarness();
    const { state, callback } = await pendingCallback(h, "ac5_form_user");

    const res = await h.fetch(callbackRequest(callback, state));
    expect(res.status).toBe(302);

    const calls = tokenCalls(h);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) {
      throw new Error("no token call");
    }
    expect(call.method).toBe("POST");
    expect(call.headers.get("content-type") ?? "").toMatch(
      /^application\/x-www-form-urlencoded(;|$)/,
    );
    expect(() => {
      JSON.parse(call.body);
    }).toThrow();

    const form = new URLSearchParams(call.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe(callback.searchParams.get("code"));
    expect(form.get("redirect_uri")).toBe(REDIRECT_URI);

    // Client credentials: HTTP Basic (D-031), or client_id and client_secret
    // in the form body.
    const viaBasic =
      call.headers.get("authorization") ===
      `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`;
    const viaBody =
      form.get("client_id") === CLIENT_ID &&
      form.get("client_secret") === CLIENT_SECRET;
    expect(
      viaBasic || viaBody,
      `authorization=${String(call.headers.get("authorization"))} body=${call.body}`,
    ).toBe(true);
  });

  it("M2-T1-AC6: the Discord token is not stored in D1", async () => {
    const name = "ac6_token_user";
    const profile = fakeDiscordProfile(name);
    const h = recordingHarness();
    const { state, callback } = await pendingCallback(h, name);
    const code = callback.searchParams.get("code") ?? "";
    expect(code).not.toBe("");

    const res = await h.fetch(callbackRequest(callback, state));
    expect(res.status).toBe(302);

    const [tokenCall] = tokenCalls(h);
    if (tokenCall?.response === undefined) {
      throw new Error("no token call with a response");
    }
    const tokenBody: unknown = await tokenCall.response.json();
    const accessToken = stringField(tokenBody, "access_token");
    const refreshToken = stringField(tokenBody, "refresh_token");

    // The access token was used to read the identity.
    const identity = identityCalls(h);
    expect(identity).toHaveLength(1);
    expect(identity[0]?.method).toBe("GET");
    expect(identity[0]?.headers.get("authorization")).toBe(
      `Bearer ${accessToken}`,
    );

    const { tables, json } = await dumpDatabase();
    expect(tables).toContain("users");
    expect(tables).toContain("sessions");
    expect(json).toContain(profile.id);
    expect(json).not.toContain(accessToken);
    expect(json).not.toContain(refreshToken);
    expect(json).not.toContain(code);

    // Not echoed to the browser either.
    const echoed = [
      await res.text(),
      ...[...res.headers.entries()].map(([key, value]) => `${key}: ${value}`),
    ].join("\n");
    expect(echoed).not.toContain(accessToken);
    expect(echoed).not.toContain(refreshToken);
    expect(echoed).not.toContain(code);
  });

  it("M2-T1-AC7: logout deletes the session and clears the cookie; then /api/me is 401", async () => {
    const h = recordingHarness();
    const alice = await completeLogin(h, "ac7_logout_alice");
    const bob = await completeLogin(h, "ac7_logout_bob");
    const aliceSessionId = await hashSessionToken(alice);

    expect((await apiMe(h, alice)).status).toBe(200);
    expect(await sessionById(aliceSessionId)).not.toBeNull();

    const logout = () =>
      h.fetch(
        appRequest("/auth/logout", {
          method: "POST",
          cookies: { [SESSION_COOKIE]: alice },
        }),
      );

    const res = await logout();
    expect(res.status).toBe(204);
    const cleared = singleSetCookie(res, SESSION_COOKIE);
    expect(cleared.value).toBe("");
    expect(isClearingCookie(cleared, Date.now())).toBe(true);
    expect(cleared.attributes.get("path")).toBe("/");
    expect(cleared.attributes.has("secure")).toBe(true);

    expect(await sessionById(aliceSessionId)).toBeNull();
    await expectUnauthorized(await apiMe(h, alice));

    // Other sessions stay valid.
    const bobMe = await apiMe(h, bob);
    expect(bobMe.status).toBe(200);
    expect(await bobMe.json()).toMatchObject({ username: "ac7_logout_bob" });

    // Idempotent.
    const again = await logout();
    expect(again.status).toBe(204);
    await expectUnauthorized(await apiMe(h, alice));
  });

  it("M2-T1-AC7: /api/me without cookie, with unknown or expired session is 401", async () => {
    const h = recordingHarness();
    const userId = await insertUser({
      discordId: "190000000000000007",
      username: "ac7_direct_user",
      displayName: null,
      avatar: null,
      timezone: "Europe/Rome",
    });
    const expiredToken = "ac7-expired-session-token-0123456789abcdef";
    const validToken = "ac7-valid-session-token-0123456789abcdef";
    await insertSession(expiredToken, userId, Date.now() - 1000);
    await insertSession(validToken, userId, Date.now() + 60 * 60 * 1000);

    await expectUnauthorized(await apiMe(h));
    await expectUnauthorized(
      await apiMe(h, "unknown-session-token-0123456789abcdef"),
    );
    await expectUnauthorized(await apiMe(h, expiredToken));
    // The stored id (the hash) is not a valid cookie.
    await expectUnauthorized(
      await apiMe(h, await hashSessionToken(validToken)),
    );

    // Control: a valid row with the same user is accepted.
    const ok = await apiMe(h, validToken);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      id: userId,
      username: "ac7_direct_user",
      displayName: null,
      avatar: null,
      avatarUrl: null,
      timezone: "Europe/Rome",
    });
  });

  it("onError answers 500 JSON and logs no query string or token", async () => {
    class ExplodingFetchError extends Error {
      override readonly name = "ExplodingFetchError";
    }
    const leakedToken = "leaked-discord-token-0123456789";
    const h = harnessWith(() => () => {
      return Promise.reject(
        new ExplodingFetchError(
          `request to ${TOKEN_URL}?code=leaked-code-0123&access_token=${leakedToken} failed`,
        ),
      );
    });
    const { state, callback } = await pendingCallback(h, "onerror_user");
    const code = callback.searchParams.get("code") ?? "";

    const { result: res, logs } = await captureLogs(() =>
      h.fetch(callbackRequest(callback, state)),
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
    expect(setCookiesNamed(res, SESSION_COOKIE)).toEqual([]);

    // D-031: method, path and error name only.
    expect(logs).toContain("ExplodingFetchError");
    expect(logs).toContain("/auth/discord/callback");
    expect(logs).not.toContain("code=");
    expect(logs).not.toContain("state=");
    expect(logs).not.toContain("access_token");
    expect(logs).not.toContain(leakedToken);
    expect(logs).not.toContain(code);
    expect(logs).not.toContain(state);
  });
});
