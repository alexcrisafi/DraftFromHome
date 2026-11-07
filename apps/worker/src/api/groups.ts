// Groups, members and invites (M2-T3; design: API dell'app, Permessi e
// sicurezza; D-035, DEV-002, A-018). A missing group and a group of which the
// caller is not a member give the same 404.
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { RANDOM_TOKEN_PATTERN } from "../auth/tokens";
import { readAppBaseUrl } from "../config";
import {
  createGroup,
  createInvite,
  findActiveInvite,
  findMemberGroup,
  groupView,
  joinGroup,
  listMemberGroups,
  revokeInvite,
} from "../groups/store";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

export const MAX_GROUP_NAME_LENGTH = 60;

const createGroupBody = z.object({
  name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
});

function notFound(c: UserContext): Response {
  return c.json({ error: "not_found" }, 404);
}

// GET /groups: the caller's groups (DEV-006).
async function getGroups(c: UserContext): Promise<Response> {
  return c.json(await listMemberGroups(c.env.DB, c.var.user.id));
}

// POST /groups
async function postGroup(c: UserContext): Promise<Response> {
  const body = await parseJsonBody(c, createGroupBody);
  if (!body.ok) {
    return body.response;
  }
  const group = await createGroup(c.env.DB, c.var.user.id, body.data.name);
  return c.json(await groupView(c.env.DB, group), 201);
}

// GET /groups/:id
async function getGroup(c: UserContext): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  return c.json(await groupView(c.env.DB, group));
}

// POST /groups/:id/invites
async function postInvite(c: UserContext): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  const baseUrl = readAppBaseUrl(c.env);
  if (baseUrl === undefined) {
    throw new Error("APP_BASE_URL is missing or invalid");
  }
  const invite = await createInvite(c.env.DB, group.id, c.var.user.id);
  return c.json(
    {
      token: invite.token,
      url: `${baseUrl}/invite/${invite.token}`,
      expiresAt: invite.expiresAt,
    },
    201,
  );
}

// DELETE /groups/:id/invites/:token
async function deleteInvite(c: UserContext): Promise<Response> {
  const token = c.req.param("token") ?? "";
  if (!RANDOM_TOKEN_PATTERN.test(token)) {
    return notFound(c);
  }
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  const result = await revokeInvite(c.env.DB, group, token, c.var.user.id);
  if (result === "not_found") {
    return notFound(c);
  }
  if (result === "forbidden") {
    return c.json({ error: "forbidden" }, 403);
  }
  return c.body(null, 204);
}

// POST /invites/:token/join
async function postJoin(c: UserContext): Promise<Response> {
  const token = c.req.param("token") ?? "";
  if (!RANDOM_TOKEN_PATTERN.test(token)) {
    return notFound(c);
  }
  const invite = await findActiveInvite(c.env.DB, token);
  if (invite === undefined) {
    return notFound(c);
  }
  await joinGroup(c.env.DB, invite.groupId, c.var.user.id);
  return c.json({ groupId: invite.groupId });
}

// Routes under /api; the session check is done by the parent router.
export function groupRoutes() {
  return new Hono<UserEnv>()
    .get("/groups", getGroups)
    .post("/groups", postGroup)
    .get("/groups/:id", getGroup)
    .post("/groups/:id/invites", postInvite)
    .delete("/groups/:id/invites/:token", deleteInvite)
    .post("/invites/:token/join", postJoin);
}
