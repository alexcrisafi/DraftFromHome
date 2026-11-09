// Helpers for the channel link tests (M2-T4, M10-T5; design: Collegare il
// canale del gruppo; D-044, D-055, DEV-012): the start of the
// webhook.incoming OAuth flow, the fake authorize page, the callback, the
// group row in D1 and the JSON error answers.
//
// Every helper takes an optional AppDeps, so a test can pass the external
// fetch of discordRecorder (helpers/discord-channel.ts) and check which
// Discord calls the Worker made.
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import type { AppDeps } from "../../src/app";
import {
  BASE_URL,
  apiRequest,
  callApp,
  type ApiRequestOptions,
  type TestUser,
} from "./auth";
import { redirectTarget, singleSetCookie } from "./http";

export const WEBHOOK_COOKIE = "__Host-oauth_webhook";
export const REDIRECT_URI = `${BASE_URL}/auth/discord/callback`;
export const FAKE_AUTHORIZE_PATH = "/__fakes/discord/oauth2/authorize";

export type GroupRow = {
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

export type LinkCallOptions = {
  deps?: AppDeps;
  testEnv?: Env;
};

export function linkCall(
  path: string,
  request: ApiRequestOptions,
  options: LinkCallOptions = {},
): Promise<Response> {
  return callApp(
    apiRequest(path, request),
    options.deps ?? {},
    options.testEnv ?? env,
  );
}

export async function groupRow(groupId: string): Promise<GroupRow> {
  const row = await env.DB.prepare("SELECT * FROM groups WHERE id = ?")
    .bind(groupId)
    .first<GroupRow>();
  if (row === null) {
    throw new Error(`no group ${groupId}`);
  }
  return row;
}

// Checks status and body together, so a failure shows both.
export async function expectJsonError(
  res: Response,
  status: number,
  error: string,
  label?: string,
): Promise<void> {
  const text = await res.text();
  expect(`${String(res.status)} ${text}`, label).toBe(
    `${String(status)} ${JSON.stringify({ error })}`,
  );
}

function pathAndQuery(url: URL): string {
  return url.pathname + url.search;
}

// GET /auth/discord/webhook?group=:id, with or without a session.
export function startLink(
  cookie: string | undefined,
  groupId: string,
  options: LinkCallOptions = {},
): Promise<Response> {
  return linkCall(
    `/auth/discord/webhook?group=${encodeURIComponent(groupId)}`,
    cookie === undefined ? {} : { cookie },
    options,
  );
}

export type PendingLink = {
  // Value of the __Host-oauth_webhook cookie.
  cookieValue: string;
  // The state sent to Discord.
  state: string;
  // Callback URL produced by the fake authorize page.
  callback: URL;
};

// Starts the link as `user` and follows the fake authorize page, without
// calling the callback.
export async function pendingLink(
  user: TestUser,
  groupId: string,
  options: LinkCallOptions = {},
): Promise<PendingLink> {
  const start = await startLink(user.cookie, groupId, options);
  expect(start.status, "start of the link").toBe(302);
  const cookieValue = singleSetCookie(start, WEBHOOK_COOKIE).value;
  const authorize = redirectTarget(start, BASE_URL);
  expect(authorize.origin).toBe(BASE_URL);
  expect(authorize.pathname).toBe(FAKE_AUTHORIZE_PATH);
  const state = authorize.searchParams.get("state") ?? "";

  const page = await linkCall(pathAndQuery(authorize), {}, options);
  expect(page.status).toBe(302);
  const callback = redirectTarget(page, BASE_URL);
  expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
  expect(callback.searchParams.get("state")).toBe(state);
  return { cookieValue, state, callback };
}

// Calls the callback URL with the session of `user` (if any) and the given
// value of the link cookie (if any).
export function callCallback(
  callback: URL,
  user: TestUser | undefined,
  cookieValue: string | undefined,
  options: LinkCallOptions = {},
): Promise<Response> {
  const parts = [
    ...(user === undefined ? [] : [user.cookie]),
    ...(cookieValue === undefined ? [] : [`${WEBHOOK_COOKIE}=${cookieValue}`]),
  ];
  return linkCall(
    pathAndQuery(callback),
    parts.length === 0 ? {} : { cookie: parts.join("; ") },
    options,
  );
}
