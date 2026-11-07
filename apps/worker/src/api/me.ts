// GET /api/me: the user of the session (DEV-004).
import type { Context } from "hono";
import type { UserEnv } from "../auth/require-user";

export function getMe(c: Context<UserEnv>): Response {
  const { id, username, displayName, avatar, timezone } = c.var.user;
  return c.json({ id, username, displayName, avatar, timezone });
}
