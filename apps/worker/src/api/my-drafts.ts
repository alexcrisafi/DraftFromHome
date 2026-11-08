// GET /api/me/drafts: the drafts of the caller's home (M10-T1; D-052,
// DEV-011, A-038, A-039; design: Permessi e sicurezza). Only the caller's
// own drafts; no cards, card indices or other seats' data, except the name
// of the holder of the pack the caller waits for.
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { HOME_DONE_WINDOW_MS } from "../config";
import { listHomeDrafts } from "../drafts/home-store";

async function getMyDrafts(c: Context<UserEnv>): Promise<Response> {
  const since = Date.now() - HOME_DONE_WINDOW_MS;
  return c.json(await listHomeDrafts(c.env.DB, c.var.user.id, since));
}

// Routes under /api; the session check is done by the parent router.
export function myDraftsRoutes() {
  return new Hono<UserEnv>().get("/me/drafts", getMyDrafts);
}
