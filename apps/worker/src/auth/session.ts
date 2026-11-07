// Users, app sessions and auth cookies (D-020, D-031). dev-login and the
// Discord login (M2-T1) share these.
import { and, eq, gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sessions, users } from "../db/schema";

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

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

// 32 random bytes, base64url: session tokens and OAuth2 state.
export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

// sessions.id is the SHA-256 of the cookie token, never the token itself: a
// leaked database row cannot be used as a cookie.
export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return base64Url(new Uint8Array(digest));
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
  return row;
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
