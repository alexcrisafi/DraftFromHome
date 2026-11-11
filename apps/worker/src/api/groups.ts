// Groups, members and invites (M2-T3; design: API dell'app, Permessi e
// sicurezza; D-035, DEV-002, A-018). A missing group and a group of which the
// caller is not a member give the same 404.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { webhookNotConfigured } from "../auth/discord-webhook";
import type { UserEnv } from "../auth/require-user";
import { RANDOM_TOKEN_PATTERN } from "../auth/tokens";
import { readAppBaseUrl, readWebhookKey } from "../config";
import { linkGroupChannel } from "../discord/link";
import {
  getWebhook,
  parseWebhookUrl,
  type Sleep,
} from "../discord/webhook-client";
import type { ExternalFetch } from "../externals";
import {
  canManageChannel,
  canRenameGroup,
  createGroup,
  createInvite,
  findActiveInvite,
  findMemberGroup,
  isGroupMember,
  groupView,
  joinGroup,
  listMemberGroups,
  renameGroup,
  revokeInvite,
} from "../groups/store";
import { findDraftForMember } from "../drafts/store";
import { invalidRequest, parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

export const MAX_GROUP_NAME_LENGTH = 60;

const createGroupBody = z.object({
  name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
});

const patchGroupBody = z.strictObject({
  name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
});

export const MAX_WEBHOOK_URL_LENGTH = 500;

const putWebhookBody = z
  .object({ url: z.string().max(MAX_WEBHOOK_URL_LENGTH) })
  .strict();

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

// PATCH /groups/:id: the owner renames the group (D-068, DEV-018). No
// Discord call.
async function patchGroup(c: UserContext): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  if (!canRenameGroup(group, c.var.user.id)) {
    return c.json({ error: "forbidden" }, 403);
  }
  const body = await parseJsonBody(c, patchGroupBody);
  if (!body.ok) {
    return body.response;
  }
  const updated = await renameGroup(c.env.DB, group, body.data.name);
  return c.json(await groupView(c.env.DB, updated));
}

// PUT /groups/:id/webhook: plan B of the channel link, with a webhook URL
// pasted by the group owner (M2-T4, D-044, D-055). The URL is checked with
// Get Webhook before anything is saved; it is never logged or returned.
async function putWebhook(
  c: UserContext,
  externalFetch: ExternalFetch,
  sleep: Sleep | undefined,
): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  // Before the key, the body or any Discord call (M10-T5-AC4).
  if (!canManageChannel(group, c.var.user.id)) {
    return c.json({ error: "forbidden" }, 403);
  }
  const rawKey = readWebhookKey(c.env);
  if (rawKey === undefined) {
    return webhookNotConfigured(c);
  }
  const body = await parseJsonBody(c, putWebhookBody);
  if (!body.ok) {
    return body.response;
  }
  const credentials = parseWebhookUrl(body.data.url);
  if (credentials === undefined) {
    return invalidRequest(c);
  }
  const checked = await getWebhook(externalFetch, credentials);
  if (!checked.ok) {
    return checked.status === 401 || checked.status === 404
      ? c.json({ error: "invalid_webhook" }, 400)
      : c.json({ error: "discord_error" }, 502);
  }
  const updated = await linkGroupChannel(
    {
      db: c.env.DB,
      fetch: externalFetch,
      sleep,
      rawKey,
      waitUntil: (promise) => {
        c.executionCtx.waitUntil(promise);
      },
    },
    group,
    {
      credentials,
      guildId: checked.webhook.guildId,
      channelId: checked.webhook.channelId,
    },
  );
  return c.json(await groupView(c.env.DB, updated));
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

// POST /drafts/:id/invites (M10-T37): an invite that leads to the draft.
async function postDraftInvite(c: UserContext): Promise<Response> {
  const draft = await findDraftForMember(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (draft === undefined) {
    return notFound(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  const baseUrl = readAppBaseUrl(c.env);
  if (baseUrl === undefined) {
    throw new Error("APP_BASE_URL is missing or invalid");
  }
  const invite = await createInvite(
    c.env.DB,
    draft.groupId,
    c.var.user.id,
    Date.now(),
    draft.id,
  );
  return c.json(
    {
      token: invite.token,
      url: `${baseUrl}/invite/${invite.token}`,
      expiresAt: invite.expiresAt,
    },
    201,
  );
}

// GET /invites/:token: where the invite leads, no side effect.
async function getInvite(c: UserContext): Promise<Response> {
  const token = c.req.param("token") ?? "";
  if (!RANDOM_TOKEN_PATTERN.test(token)) {
    return notFound(c);
  }
  const invite = await findActiveInvite(c.env.DB, token);
  if (invite === undefined) {
    return notFound(c);
  }
  const member = await isGroupMember(c.env.DB, invite.groupId, c.var.user.id);
  return c.json({ groupId: invite.groupId, draftId: invite.draftId, member });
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
  return c.json({ groupId: invite.groupId, draftId: invite.draftId });
}

// Routes under /api; the session check is done by the parent router.
export function groupRoutes(
  externalFetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
) {
  return new Hono<UserEnv>()
    .get("/groups", getGroups)
    .post("/groups", postGroup)
    .get("/groups/:id", getGroup)
    .patch("/groups/:id", patchGroup)
    .put("/groups/:id/webhook", (c) =>
      putWebhook(c, externalFetchFor(c.env), sleep),
    )
    .post("/groups/:id/invites", postInvite)
    .delete("/groups/:id/invites/:token", deleteInvite)
    .post("/drafts/:id/invites", postDraftInvite)
    .get("/invites/:token", getInvite)
    .post("/invites/:token/join", postJoin);
}
