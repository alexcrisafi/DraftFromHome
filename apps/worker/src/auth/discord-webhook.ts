// Linking the group's channel with OAuth2 scope webhook.incoming (M2-T4;
// design: Collegare il canale del gruppo; D-044). The flow reuses
// /auth/discord/callback: its state starts with "wh." and lives in a
// separate cookie, `__Host-oauth_webhook=<state>|<groupId>`. The webhook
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
import { findMemberGroup } from "../groups/store";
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

// `<state>|<groupId>` from the cookie, or undefined when malformed.
function readPendingLink(
  value: string | undefined,
): { state: string; groupId: string } | undefined {
  const sep = value?.indexOf("|") ?? -1;
  if (value === undefined || sep <= 0 || sep === value.length - 1) {
    return undefined;
  }
  return { state: value.slice(0, sep), groupId: value.slice(sep + 1) };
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
  appendSetCookie(c, oauthWebhookCookie(state, group.id));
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
