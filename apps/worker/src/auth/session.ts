// Users and app sessions (D-020). dev-login uses these now; the Discord login
// (M2-T1) reuses them.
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

// Creates the user or updates its Discord fields. Returns the app user id.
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

// sessions.id is the SHA-256 of the cookie token, never the token itself: a
// leaked database row cannot be used as a cookie. Session lookup (M2-T1)
// hashes the cookie value with this helper.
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
  const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = now + SESSION_LIFETIME_MS;
  await drizzle(db)
    .insert(sessions)
    .values({ id: await hashSessionToken(token), userId, expiresAt });
  return { token, userId, expiresAt };
}

// Set-Cookie value for a new session: HttpOnly, Secure, SameSite=Lax, with
// an expiry (design: Permessi e sicurezza > Regole).
export function sessionCookie(session: NewSession): string {
  return [
    `${SESSION_COOKIE_NAME}=${session.token}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${Math.floor(SESSION_LIFETIME_MS / 1000)}`,
  ].join("; ");
}
