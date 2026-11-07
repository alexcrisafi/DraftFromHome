// Session check for the user API (M2-T1). Without a valid session cookie the
// request gets 401; otherwise the user is in c.var.user.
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

export const requireUser = createMiddleware<UserEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  const user =
    token === undefined || token === ""
      ? undefined
      : await findSessionUser(c.env.DB, token);
  if (user === undefined) {
    return c.json({ error: "unauthorized" }, 401);
  }
  c.set("user", user);
  await next();
});
