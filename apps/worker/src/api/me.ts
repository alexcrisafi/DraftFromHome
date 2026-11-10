// GET and PUT /api/me: the user of the session (DEV-004, M2-T2, D-035).
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import type { SessionUser } from "../auth/session";
import { users } from "../db/schema";
import { canonicalTimeZone } from "../time-zone";
import { parseJsonBody } from "./json-body";

function profile(c: Context<UserEnv>, user: SessionUser): Response {
  const { id, username, displayName, avatar, avatarUrl, timezone } = user;
  return c.json({ id, username, displayName, avatar, avatarUrl, timezone });
}

export function getMe(c: Context<UserEnv>): Response {
  return profile(c, c.var.user);
}

const putMeBody = z.object({
  // Saved with its canonical spelling: "europe/rome" -> "Europe/Rome".
  timezone: z.string().transform((name, ctx) => {
    const canonical = canonicalTimeZone(name);
    if (canonical === null) {
      ctx.addIssue({ code: "custom", message: "not an IANA time zone" });
      return z.NEVER;
    }
    return canonical;
  }),
});

// Saves the time zone the browser sends after the login. Answers like GET.
export async function putMe(c: Context<UserEnv>): Promise<Response> {
  const body = await parseJsonBody(c, putMeBody);
  if (!body.ok) {
    return body.response;
  }
  const user = c.var.user;
  const { timezone } = body.data;
  await drizzle(c.env.DB)
    .update(users)
    .set({ timezone })
    .where(eq(users.id, user.id));
  return profile(c, { ...user, timezone });
}
