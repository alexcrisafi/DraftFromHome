import { fakeDiscordProfile } from "@mtg-draft/fakes";
import { discordAvatarUrl } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { upsertUser } from "../src/auth/session";
import {
  callApi,
  expiredSessionCookie,
  loginAs,
  sessionCookieHeader,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";

// Acceptance tests for M2-T2: profile and time zone (design: Modello dati >
// users.timezone; API dell'app > PUT /api/me; D-035).
//
// PUT /api/me {timezone} answers 200 with the same profile as GET /api/me.
// A valid zone is an IANA name accepted by Intl, never an offset such as
// +01:00. Errors are JSON: 400 invalid_request, 401 unauthorized.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names.

const DEFAULT_TIME_ZONE = "Europe/Rome";

type Profile = {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  timezone: string;
};

function expectedProfile(user: TestUser, timezone: string): Profile {
  const discord = fakeDiscordProfile(user.username);
  return {
    id: user.userId,
    username: discord.username,
    displayName: discord.global_name,
    avatar: discord.avatar,
    avatarUrl: discordAvatarUrl(discord.id, discord.avatar),
    timezone,
  };
}

function putMe(options: Omit<ApiRequestOptions, "method">): Promise<Response> {
  return callApi("/api/me", { ...options, method: "PUT" });
}

async function getMe(user: TestUser): Promise<Response> {
  return callApi("/api/me", { cookie: user.cookie });
}

async function timezoneInDb(userId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT timezone FROM users WHERE id = ?")
    .bind(userId)
    .first<{ timezone: string }>();
  return row?.timezone;
}

async function setTimezoneInDb(userId: string, timezone: string) {
  await env.DB.prepare("UPDATE users SET timezone = ? WHERE id = ?")
    .bind(timezone, userId)
    .run();
}

async function expectJsonError(
  res: Response,
  status: number,
  error: string,
  label: string,
): Promise<void> {
  expect(res.status, label).toBe(status);
  expect(await res.json(), label).toEqual({ error });
}

describe("M2-T2 profile and time zone", () => {
  it("M2-T2-AC1: PUT /api/me with a valid IANA zone saves it", async () => {
    const user = await loginAs("t2_ac1_saver");

    for (const zone of ["America/New_York", "Asia/Tokyo", "UTC"]) {
      const res = await putMe({
        cookie: user.cookie,
        json: { timezone: zone },
      });
      expect(res.status, zone).toBe(200);
      expect(await res.json()).toEqual(expectedProfile(user, zone));
      expect(await timezoneInDb(user.userId)).toBe(zone);

      const me = await getMe(user);
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual(expectedProfile(user, zone));
    }
  });

  it("M2-T2-AC1: a new login does not reset the saved zone", async () => {
    const user = await loginAs("t2_ac1_relogin");
    const res = await putMe({
      cookie: user.cookie,
      json: { timezone: "Asia/Tokyo" },
    });
    expect(res.status).toBe(200);

    // The Discord login calls upsertUser again for the same profile.
    const sameId = await upsertUser(
      env.DB,
      fakeDiscordProfile("t2_ac1_relogin"),
    );
    expect(sameId).toBe(user.userId);
    expect(await timezoneInDb(user.userId)).toBe("Asia/Tokyo");

    const again = await loginAs("t2_ac1_relogin");
    const me = await getMe(again);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual(expectedProfile(again, "Asia/Tokyo"));
  });

  it("M2-T2-AC2: invalid time zone is 400", async () => {
    const user = await loginAs("t2_ac2_invalid");
    // A non-default value, to see that nothing overwrites it.
    await setTimezoneInDb(user.userId, "Asia/Tokyo");

    const cases: [string, ApiRequestOptions][] = [
      ["unknown zone", { json: { timezone: "Mars/Base" } }],
      ["empty string", { json: { timezone: "" } }],
      ["UTC offset", { json: { timezone: "+01:00" } }],
      ["65 characters", { json: { timezone: `Europe/${"x".repeat(58)}` } }],
      ["number", { json: { timezone: 1 } }],
      ["null", { json: { timezone: null } }],
      ["missing field", { json: {} }],
      ["not an object", { json: ["Europe/Rome"] }],
      ["malformed JSON", { rawBody: '{"timezone": "Europe/Rome"' }],
    ];

    for (const [label, options] of cases) {
      const res = await putMe({ ...options, cookie: user.cookie });
      await expectJsonError(res, 400, "invalid_request", label);
      expect(await timezoneInDb(user.userId), label).toBe("Asia/Tokyo");
    }

    const me = await getMe(user);
    expect(await me.json()).toEqual(expectedProfile(user, "Asia/Tokyo"));
  });

  it("M2-T2-AC3: a new user has Europe/Rome", async () => {
    const user = await loginAs("t2_ac3_newcomer");

    expect(await timezoneInDb(user.userId)).toBe(DEFAULT_TIME_ZONE);
    const me = await getMe(user);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual(expectedProfile(user, DEFAULT_TIME_ZONE));

    // The default is a valid zone for PUT /api/me too.
    const res = await putMe({
      cookie: user.cookie,
      json: { timezone: DEFAULT_TIME_ZONE },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(expectedProfile(user, DEFAULT_TIME_ZONE));
  });

  it("M2-T2-AC4: PUT /api/me without session is 401", async () => {
    const user = await loginAs("t2_ac4_victim");
    const body = { timezone: "Asia/Tokyo" };

    const cases: [string, string | undefined][] = [
      ["no cookie", undefined],
      ["empty cookie", sessionCookieHeader("")],
      ["unknown token", sessionCookieHeader(crypto.randomUUID())],
      ["expired session", await expiredSessionCookie(user.userId)],
    ];

    for (const [label, cookie] of cases) {
      const res = await putMe(
        cookie === undefined ? { json: body } : { cookie, json: body },
      );
      await expectJsonError(res, 401, "unauthorized", label);
      expect(await timezoneInDb(user.userId), label).toBe(DEFAULT_TIME_ZONE);
    }
  });
});
