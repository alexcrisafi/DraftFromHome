// Users, app sessions and auth cookies (D-020, D-031). dev-login and the
// Discord login (M2-T1) share these.
import { discordAvatarUrl } from "@mtg-draft/shared";
import { and, eq, gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sessions, users } from "../db/schema";
import { hashToken, randomToken } from "./tokens";

export type UserProfile = {
  // Discord user id.
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

export const SESSION_COOKIE_NAME = "__Host-session";
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
// OAuth2 state cookie (D-031): 10 minutes to complete the Discord login.
export const OAUTH_STATE_COOKIE_NAME = "__Host-oauth_state";
export const OAUTH_STATE_LIFETIME_SECONDS = 600;
// webhook.incoming flow (D-044): `<state>|<groupId>`, same lifetime.
export const OAUTH_WEBHOOK_COOKIE_NAME = "__Host-oauth_webhook";

// Creates the user or updates its Discord fields. Returns the app user id.
// App settings (timezone) are not touched on update.
export async function upsertUser(
  db: D1Database,
  profile: UserProfile,
): Promise<string> {
  const fields = {
    username: profile.username,
    displayName: profile.global_name,
    avatar: profile.avatar,
  };
  const [row] = await drizzle(db)
    .insert(users)
    .values({ id: crypto.randomUUID(), discordId: profile.id, ...fields })
    .onConflictDoUpdate({ target: users.discordId, set: fields })
    .returning({ id: users.id });
  if (row === undefined) {
    throw new Error("upsertUser: no row returned");
  }
  return row.id;
}

// sessions.id is the SHA-256 of the cookie token, never the token itself.
export function hashSessionToken(token: string): Promise<string> {
  return hashToken(token);
}

export type NewSession = {
  // Random token for the cookie. Not stored.
  token: string;
  userId: string;
  expiresAt: number;
};

export async function createSession(
  db: D1Database,
  userId: string,
  now: number = Date.now(),
): Promise<NewSession> {
  const token = randomToken();
  const expiresAt = now + SESSION_LIFETIME_MS;
  await drizzle(db)
    .insert(sessions)
    .values({ id: await hashSessionToken(token), userId, expiresAt });
  return { token, userId, expiresAt };
}

export type SessionUser = {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  // Built from discord_id and avatar; the Discord id itself never leaves.
  avatarUrl: string | null;
  timezone: string;
};

// The user of a session cookie token, or undefined when the session does not
// exist or has expired.
export async function findSessionUser(
  db: D1Database,
  token: string,
  now: number = Date.now(),
): Promise<SessionUser | undefined> {
  const [row] = await drizzle(db)
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      discordId: users.discordId,
      timezone: users.timezone,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, await hashSessionToken(token)),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  const { discordId, ...user } = row;
  return { ...user, avatarUrl: discordAvatarUrl(discordId, row.avatar) };
}

export async function deleteSession(
  db: D1Database,
  token: string,
): Promise<void> {
  await drizzle(db)
    .delete(sessions)
    .where(eq(sessions.id, await hashSessionToken(token)));
}

// `__Host-` cookies: Secure, Path=/ and no Domain. HttpOnly and SameSite=Lax
// (design: Permessi e sicurezza > Regole).
function authCookie(name: string, value: string, maxAgeSeconds: number) {
  return [
    `${name}=${value}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${String(maxAgeSeconds)}`,
  ].join("; ");
}

// Set-Cookie value for a new session, with an expiry.
export function sessionCookie(session: NewSession): string {
  return authCookie(
    SESSION_COOKIE_NAME,
    session.token,
    Math.floor(SESSION_LIFETIME_MS / 1000),
  );
}

export function clearSessionCookie(): string {
  return authCookie(SESSION_COOKIE_NAME, "", 0);
}

export function oauthStateCookie(state: string): string {
  return authCookie(
    OAUTH_STATE_COOKIE_NAME,
    state,
    OAUTH_STATE_LIFETIME_SECONDS,
  );
}

export function clearOauthStateCookie(): string {
  return authCookie(OAUTH_STATE_COOKIE_NAME, "", 0);
}

// `<state>|<groupId>|<userId>`: the link is bound to the user who started
// it (DEV-012).
export function oauthWebhookCookie(
  state: string,
  groupId: string,
  userId: string,
): string {
  return authCookie(
    OAUTH_WEBHOOK_COOKIE_NAME,
    `${state}|${groupId}|${userId}`,
    OAUTH_STATE_LIFETIME_SECONDS,
  );
}

export function clearOauthWebhookCookie(): string {
  return authCookie(OAUTH_WEBHOOK_COOKIE_NAME, "", 0);
}
