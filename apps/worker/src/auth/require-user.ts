// Session check for the user API (M2-T1). Without a valid session cookie the
// request gets 401; otherwise the user is in c.var.user.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import {
  findSessionUser,
  SESSION_COOKIE_NAME,
  type SessionUser,
} from "./session";

export type UserEnv = {
  Bindings: Env;
  Variables: { user: SessionUser };
};

// The user of the request's session cookie, or undefined.
export async function readSessionUser<E extends { Bindings: Env }>(
  c: Context<E>,
): Promise<SessionUser | undefined> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  return token === undefined || token === ""
    ? undefined
    : findSessionUser(c.env.DB, token);
}

export function unauthorized(c: Context): Response {
  return c.json({ error: "unauthorized" }, 401);
}

export const requireUser = createMiddleware<UserEnv>(async (c, next) => {
  const user = await readSessionUser(c);
  if (user === undefined) {
    return unauthorized(c);
  }
  c.set("user", user);
  await next();
});
