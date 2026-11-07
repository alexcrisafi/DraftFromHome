// Auth and request helpers for the integration tests of the user API.
//
// loginAs creates the user and a session directly in D1, with the same
// functions the Discord login uses, so a test does not need the full OAuth2
// flow. D1 is isolated per file, not per test (D-019): every test must use
// its own user names.
import { fakeDiscordProfile } from "@mtg-draft/fakes";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createApp, type AppDeps } from "../../src/app";
import {
  createSession,
  hashSessionToken,
  upsertUser,
} from "../../src/auth/session";

// APP_BASE_URL in vitest.config.ts.
export const BASE_URL = "http://localhost";
export const SESSION_COOKIE = "__Host-session";

export type TestUser = {
  userId: string;
  username: string;
  // Session cookie token (not stored in D1).
  token: string;
  // Value for the Cookie header: `__Host-session=<token>`.
  cookie: string;
};

export function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${token}`;
}

// Creates (or updates) the user of the fake Discord profile `username`, like
// a login does, and opens a new session for it.
export async function loginAs(username: string): Promise<TestUser> {
  const userId = await upsertUser(env.DB, fakeDiscordProfile(username));
  const session = await createSession(env.DB, userId);
  return {
    userId,
    username,
    token: session.token,
    cookie: sessionCookieHeader(session.token),
  };
}

// Cookie header of a session of `userId` that has already expired.
export async function expiredSessionCookie(userId: string): Promise<string> {
  const token = `expired-${crypto.randomUUID()}`;
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)",
  )
    .bind(await hashSessionToken(token), userId, Date.now() - 60_000)
    .run();
  return sessionCookieHeader(token);
}

export type ApiRequestOptions = {
  method?: string;
  // Full Cookie header value, for example TestUser.cookie.
  cookie?: string;
  // Sent as JSON (any value, also invalid shapes).
  json?: unknown;
  // Sent as is, with Content-Type application/json (for malformed JSON).
  rawBody?: string;
};

export function apiRequest(
  path: string,
  options: ApiRequestOptions = {},
): Request {
  const headers = new Headers();
  if (options.cookie !== undefined) {
    headers.set("cookie", options.cookie);
  }
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if ("json" in options) {
    body = JSON.stringify(options.json);
  }
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(new URL(path, BASE_URL), {
    method: options.method ?? "GET",
    headers,
    body,
    redirect: "manual",
  });
}

// Runs the request through a fresh createApp(deps) with the test env.
// `deps` injects the external fetch or the card catalog (D-031, D-037).
export async function callApp(
  request: Request,
  deps: AppDeps = {},
  testEnv: Env = env,
): Promise<Response> {
  const app = createApp(deps);
  const ctx = createExecutionContext();
  const res = await app.fetch(request, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

// apiRequest + callApp.
export function callApi(
  path: string,
  options: ApiRequestOptions = {},
): Promise<Response> {
  return callApp(apiRequest(path, options));
}

// SHA-256 of the text, base64url without padding: how sessions and invite
// tokens are stored in D1 (D-035).
export async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
