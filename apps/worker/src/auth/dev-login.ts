// GET /auth/dev-login?user=<name>: local-only login as a fake Discord user
// (M0-T5, D-020). Any ENV other than "local" answers 404.
import { fakeDiscordProfile } from "@mtg-draft/fakes";
import type { Context } from "hono";
import { z } from "zod";
import { readRuntimeConfig } from "../config";
import { createSession, sessionCookie, upsertUser } from "./session";

const devLoginQuery = z.object({
  user: z.string().regex(/^[a-z0-9_.]{2,32}$/),
});

export async function devLogin(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  if (!readRuntimeConfig(c.env).isLocal) {
    return c.notFound();
  }
  const query = devLoginQuery.safeParse(c.req.query());
  if (!query.success) {
    return c.json({ error: "invalid user name" }, 400);
  }
  const userId = await upsertUser(
    c.env.DB,
    fakeDiscordProfile(query.data.user),
  );
  const session = await createSession(c.env.DB, userId);
  c.header("Set-Cookie", sessionCookie(session));
  return c.redirect("/", 302);
}
