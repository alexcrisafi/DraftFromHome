import { fakeDiscordProfile } from "@mtg-draft/fakes";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

// Acceptance tests for M0-T5-AC4: GET /auth/dev-login?user=<name> works only
// with ENV=local; with any other value it answers 404 (D-020). It creates or
// updates the user (discord_id from fakeDiscordProfile) and opens a session.
//
// The test env (vitest.config.ts) sets ENV=local. Other ENV values are tested
// by calling the Worker module with a changed copy of the env. D1 is isolated
// per file (D-019): every test uses its own user name.

type WorkerModule = {
  fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Response | Promise<Response>;
};

type UserRow = {
  id: string;
  discord_id: string;
  username: string;
  display_name: string | null;
  avatar: string | null;
};

type SessionRow = { id: string; user_id: string; expires_at: number };

type Cookie = {
  name: string;
  value: string;
  attributes: Map<string, string>;
};

function devLoginUrl(user?: string): string {
  return user === undefined
    ? "http://localhost/auth/dev-login"
    : `http://localhost/auth/dev-login?user=${encodeURIComponent(user)}`;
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

async function fetchWorkerWithEnv(
  url: string,
  testEnv: Env,
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await (worker as unknown as WorkerModule).fetch(
    new Request(url, { redirect: "manual" }),
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

function parseSetCookie(header: string): Cookie {
  const [pair = "", ...rest] = header.split(";").map((part) => part.trim());
  const eq = pair.indexOf("=");
  const attributes = new Map<string, string>();
  for (const attribute of rest) {
    const sep = attribute.indexOf("=");
    const key = (
      sep === -1 ? attribute : attribute.slice(0, sep)
    ).toLowerCase();
    attributes.set(key, sep === -1 ? "" : attribute.slice(sep + 1));
  }
  return {
    name: eq === -1 ? "" : pair.slice(0, eq),
    value: eq === -1 ? "" : pair.slice(eq + 1),
    attributes,
  };
}

function expectSessionCookie(res: Response): Cookie {
  const headers = res.headers.getSetCookie();
  expect(headers).toHaveLength(1);
  const cookie = parseSetCookie(headers[0] ?? "");
  expect(cookie.name).not.toBe("");
  expect(cookie.value).not.toBe("");
  expect(cookie.attributes.has("httponly")).toBe(true);
  expect(cookie.attributes.has("secure")).toBe(true);
  expect(cookie.attributes.get("samesite")?.toLowerCase()).toBe("lax");
  expect(cookie.attributes.get("path")).toBe("/");
  expect(cookie.attributes.get("max-age")).toMatch(/^\d+$/);
  expect(Number(cookie.attributes.get("max-age"))).toBeGreaterThan(0);
  return cookie;
}

function expectRedirectToHome(res: Response): void {
  expect(res.status).toBe(302);
  const location = res.headers.get("location");
  expect(location).not.toBeNull();
  const target = new URL(location ?? "", "http://localhost");
  expect(target.origin).toBe("http://localhost");
  expect(target.pathname).toBe("/");
}

async function usersByDiscordId(discordId: string): Promise<UserRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, discord_id, username, display_name, avatar FROM users WHERE discord_id = ?",
  )
    .bind(discordId)
    .all<UserRow>();
  return results;
}

async function sessionsOf(userId: string): Promise<SessionRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, user_id, expires_at FROM sessions WHERE user_id = ?",
  )
    .bind(userId)
    .all<SessionRow>();
  return results;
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

describe("M0-T5 dev-login", () => {
  it("M0-T5-AC4: dev-login with ENV=local creates the user and a session", async () => {
    const name = "alice";
    const profile = fakeDiscordProfile(name);
    expect(await usersByDiscordId(profile.id)).toEqual([]);

    const res = await exports.default.fetch(devLoginUrl(name), {
      redirect: "manual",
    });

    expectRedirectToHome(res);
    expectSessionCookie(res);

    const users = await usersByDiscordId(profile.id);
    expect(users).toHaveLength(1);
    const user = users[0];
    expect(user).toMatchObject({
      discord_id: profile.id,
      username: profile.username,
      display_name: profile.global_name,
      avatar: profile.avatar,
    });

    const sessions = await sessionsOf(user?.id ?? "");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.expires_at).toBeGreaterThan(Date.now());
  });

  it("M0-T5-AC4: dev-login does not duplicate the user on a second call", async () => {
    const name = "bob.second";
    const profile = fakeDiscordProfile(name);
    const testEnv = envWith({});

    const first = await fetchWorkerWithEnv(devLoginUrl(name), testEnv);
    expectRedirectToHome(first);
    expectSessionCookie(first);

    const second = await fetchWorkerWithEnv(devLoginUrl(name), testEnv);
    expectRedirectToHome(second);
    expectSessionCookie(second);

    const users = await usersByDiscordId(profile.id);
    expect(users).toHaveLength(1);
    const sessions = await sessionsOf(users[0]?.id ?? "");
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    for (const session of sessions) {
      expect(session.expires_at).toBeGreaterThan(Date.now());
    }
  });

  it.each([
    ["production", "production"],
    ["undefined", undefined],
    ["LOCAL", "LOCAL"],
  ])(
    "M0-T5-AC4: dev-login returns 404 when ENV is not local (%s)",
    async (label, value) => {
      const name = `not_local_${label.toLowerCase()}`;
      const before = await rowCounts();

      const res = await fetchWorkerWithEnv(
        devLoginUrl(name),
        envWith({ ENV: value }),
      );

      expect(res.status).toBe(404);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(await usersByDiscordId(fakeDiscordProfile(name).id)).toEqual([]);
      expect(await rowCounts()).toEqual(before);
    },
  );

  it("M0-T5-AC4: dev-login rejects an invalid user name with 400", async () => {
    const before = await rowCounts();
    const invalid = [
      undefined,
      "",
      "a",
      "x".repeat(33),
      "Alice",
      "bad name",
      "../x",
      "alice@example",
      "alice-dash",
    ];

    for (const name of invalid) {
      const res = await exports.default.fetch(devLoginUrl(name), {
        redirect: "manual",
      });
      expect(res.status, JSON.stringify(name)).toBe(400);
      expect(res.headers.getSetCookie(), JSON.stringify(name)).toEqual([]);
    }
    expect(await rowCounts()).toEqual(before);

    // Boundaries of ^[a-z0-9_.]{2,32}$ are accepted.
    for (const name of ["ab", "z".repeat(32), "a_b.9"]) {
      const res = await exports.default.fetch(devLoginUrl(name), {
        redirect: "manual",
      });
      expect(res.status, name).toBe(302);
    }
  });
});
