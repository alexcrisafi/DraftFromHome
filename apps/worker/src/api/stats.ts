// Group statistics (M8-T1; design: Statistiche, API dell'app, Permessi e
// sicurezza; D-046). Members only: a missing group and a group of which the
// caller is not a member give the same 404.
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { findMemberGroup } from "../groups/store";
import { groupStats } from "../stats/store";

type UserContext = Context<UserEnv>;

// GET /groups/:id/stats: the totals over the done drafts of the group.
async function getStats(c: UserContext): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return c.json({ error: "not_found" }, 404);
  }
  // DEV-017: the group name, for the back link.
  return c.json({
    ...(await groupStats(c.env.DB, group.id)),
    groupName: group.name,
  });
}

// Routes under /api; the session check is done by the parent router.
export function statsRoutes() {
  return new Hono<UserEnv>().get("/groups/:id/stats", getStats);
}
