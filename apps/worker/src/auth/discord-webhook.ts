// Linking the group's channel with OAuth2 scope webhook.incoming (M2-T4;
// design: Collegare il canale del gruppo; D-044). The flow reuses
// /auth/discord/callback: its state starts with "wh." and lives in a
// separate cookie, `__Host-oauth_webhook=<state>|<groupId>|<userId>`
// (DEV-012). Only the group owner links the channel (D-055). The webhook
// token is encrypted before it reaches D1 and is never logged or returned.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import {
  DISCORD_ISSUER,
  readDiscordOAuthConfig,
  readWebhookKey,
} from "../config";
import { linkGroupChannel } from "../discord/link";
import { isValidWebhookCredentials } from "../discord/webhook-client";
import type { Sleep } from "../discord/webhook-client";
import type { ExternalFetch } from "../externals";
import { canManageChannel, findMemberGroup } from "../groups/store";
import {
  appendSetCookie,
  callbackQuerySchema,
  discordError,
  exchangeCode,
  loginNotConfigured,
  sameState,
  type AuthContext,
} from "./discord-oauth";
import { readSessionUser, unauthorized } from "./require-user";
import {
  clearOauthWebhookCookie,
  OAUTH_WEBHOOK_COOKIE_NAME,
  oauthWebhookCookie,
} from "./session";
import { randomToken } from "./tokens";

const WEBHOOK_STATE_PREFIX = "wh.";

// Lenient: Discord may add fields.
const webhookTokenResponseSchema = z.object({
  webhook: z.object({
    id: z.string(),
    token: z.string(),
    channel_id: z.string().regex(/^\d+$/),
    guild_id: z.string().regex(/^\d+$/).nullish(),
  }),
});

export function webhookNotConfigured(c: Context): Response {
  return c.json({ error: "webhook_not_configured" }, 500);
}

function notFound(c: Context): Response {
  return c.json({ error: "not_found" }, 404);
}

// True for the state of a channel link. A login state is base64url and has
// no ".", so it never matches.
export function isWebhookState(state: string | undefined): boolean {
  return state?.startsWith(WEBHOOK_STATE_PREFIX) === true;
}

function forbidden(c: Context): Response {
  return c.json({ error: "forbidden" }, 403);
}

type PendingLink = { state: string; groupId: string; userId: string };

// `<state>|<groupId>|<userId>` from the cookie (DEV-012), or undefined when
// malformed. A two-part cookie from before DEV-012 is malformed.
function readPendingLink(value: string | undefined): PendingLink | undefined {
  const parts = value?.split("|") ?? [];
  if (parts.length !== 3 || parts.some((part) => part === "")) {
    return undefined;
  }
  const [state = "", groupId = "", userId = ""] = parts;
  return { state, groupId, userId };
}

// GET /auth/discord/webhook?group=:id
export async function startWebhookLink(c: AuthContext): Promise<Response> {
  const user = await readSessionUser(c);
  if (user === undefined) {
    return unauthorized(c);
  }
  const group = await findMemberGroup(
    c.env.DB,
    c.req.query("group") ?? "",
    user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  // Before the configuration: no redirect and no cookie (M10-T5-AC1).
  if (!canManageChannel(group, user.id)) {
    return forbidden(c);
  }
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return loginNotConfigured(c);
  }
  if (readWebhookKey(c.env) === undefined) {
    return webhookNotConfigured(c);
  }
  const state = WEBHOOK_STATE_PREFIX + randomToken();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: oauth.clientId,
    scope: "webhook.incoming",
    state,
    redirect_uri: oauth.redirectUri,
  });
  appendSetCookie(c, oauthWebhookCookie(state, group.id, user.id));
  return c.redirect(`${oauth.authorizeUrl}?${query.toString()}`, 302);
}

// GET /auth/discord/callback with a "wh." state.
export async function webhookCallback(
  c: AuthContext,
  externalFetch: ExternalFetch,
  sleep?: Sleep,
): Promise<Response> {
  // The state is single use: always delete the cookie.
  appendSetCookie(c, clearOauthWebhookCookie());
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return loginNotConfigured(c);
  }
  const rawKey = readWebhookKey(c.env);
  if (rawKey === undefined) {
    return webhookNotConfigured(c);
  }
  if (c.req.query("error") !== undefined) {
    return c.json({ error: "link_denied" }, 400);
  }
  const query = callbackQuerySchema.safeParse(c.req.query());
  const pending = readPendingLink(getCookie(c, OAUTH_WEBHOOK_COOKIE_NAME));
  if (
    !query.success ||
    pending === undefined ||
    !sameState(query.data.state, pending.state)
  ) {
    return c.json({ error: "invalid_state" }, 400);
  }
  if (query.data.iss !== DISCORD_ISSUER) {
    return c.json({ error: "invalid_issuer" }, 400);
  }
  const user = await readSessionUser(c);
  if (user === undefined) {
    return unauthorized(c);
  }
  const group = await findMemberGroup(c.env.DB, pending.groupId, user.id);
  if (group === undefined) {
    return notFound(c);
  }
  // All the checks come before the code exchange and write nothing.
  if (!canManageChannel(group, user.id)) {
    return forbidden(c);
  }
  // The link is bound to the user who started it (DEV-012).
  if (pending.userId !== user.id) {
    return c.json({ error: "invalid_state" }, 400);
  }

  const answer = webhookTokenResponseSchema.safeParse(
    await exchangeCode(externalFetch, oauth, query.data.code),
  );
  if (!answer.success) {
    return discordError(c);
  }
  const { webhook } = answer.data;
  const credentials = { id: webhook.id, token: webhook.token };
  if (!isValidWebhookCredentials(credentials)) {
    return discordError(c);
  }
  await linkGroupChannel(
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
      guildId: webhook.guild_id ?? null,
      channelId: webhook.channel_id,
    },
  );
  return c.redirect(`/g/${group.id}`, 302);
}
