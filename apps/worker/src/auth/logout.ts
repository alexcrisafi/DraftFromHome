// POST /auth/logout (M2-T1-AC7): deletes the session in D1 and clears the
// cookie. Always 204, also without a valid session.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  clearSessionCookie,
  deleteSession,
  SESSION_COOKIE_NAME,
} from "./session";

export async function logout(c: Context<{ Bindings: Env }>): Promise<Response> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token !== undefined && token !== "") {
    await deleteSession(c.env.DB, token);
  }
  c.header("Set-Cookie", clearSessionCookie());
  return c.body(null, 204);
}
