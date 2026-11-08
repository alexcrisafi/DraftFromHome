// Login with Discord OAuth2 (M2-T1; design: Integrazione Discord > Login con
// OAuth2; D-031). The Discord tokens are used once to read the identity and
// are never stored, logged or sent to the browser.
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import {
  DISCORD_API_BASE,
  DISCORD_ISSUER,
  readDiscordOAuthConfig,
} from "../config";
import type { Sleep } from "../discord/webhook-client";
import type { ExternalFetch } from "../externals";
import {
  appendSetCookie,
  callbackQuerySchema,
  discordError,
  exchangeCode,
  loginNotConfigured,
  readJson,
  sameState,
  type AuthContext,
} from "./discord-oauth";
import {
  isWebhookState,
  startWebhookLink,
  webhookCallback,
} from "./discord-webhook";
import {
  clearOauthStateCookie,
  createSession,
  OAUTH_STATE_COOKIE_NAME,
  oauthStateCookie,
  sessionCookie,
  upsertUser,
} from "./session";
import { randomToken } from "./tokens";

// Lenient: Discord may add fields.
const tokenResponseSchema = z.object({ access_token: z.string().min(1) });

const discordUserSchema = z.object({
  id: z.string().regex(/^\d+$/),
  username: z.string().min(1),
  global_name: z.string().nullish(),
  avatar: z.string().nullish(),
});

// GET /auth/discord/login
function login(c: AuthContext): Response {
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return loginNotConfigured(c);
  }
  const state = randomToken();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: oauth.clientId,
    scope: "identify",
    state,
    redirect_uri: oauth.redirectUri,
  });
  appendSetCookie(c, oauthStateCookie(state));
  return c.redirect(`${oauth.authorizeUrl}?${query.toString()}`, 302);
}

// GET /users/@me with the access token (design step 7).
async function fetchDiscordUser(
  externalFetch: ExternalFetch,
  accessToken: string,
) {
  const res = await externalFetch(`${DISCORD_API_BASE}/v10/users/@me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return undefined;
  }
  return discordUserSchema.safeParse(await readJson(res)).data;
}

// GET /auth/discord/callback for the login.
async function loginCallback(
  c: AuthContext,
  externalFetch: ExternalFetch,
): Promise<Response> {
  // The state is single use: always delete the cookie.
  appendSetCookie(c, clearOauthStateCookie());
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return loginNotConfigured(c);
  }
  if (c.req.query("error") !== undefined) {
    return c.json({ error: "login_denied" }, 400);
  }
  const query = callbackQuerySchema.safeParse(c.req.query());
  const expectedState = getCookie(c, OAUTH_STATE_COOKIE_NAME);
  if (
    !query.success ||
    expectedState === undefined ||
    !sameState(query.data.state, expectedState)
  ) {
    return c.json({ error: "invalid_state" }, 400);
  }
  if (query.data.iss !== DISCORD_ISSUER) {
    return c.json({ error: "invalid_issuer" }, 400);
  }

  const token = tokenResponseSchema.safeParse(
    await exchangeCode(externalFetch, oauth, query.data.code),
  );
  if (!token.success) {
    return discordError(c);
  }
  const profile = await fetchDiscordUser(
    externalFetch,
    token.data.access_token,
  );
  if (profile === undefined) {
    return discordError(c);
  }

  const userId = await upsertUser(c.env.DB, {
    id: profile.id,
    username: profile.username,
    global_name: profile.global_name ?? null,
    avatar: profile.avatar ?? null,
  });
  const session = await createSession(c.env.DB, userId);
  appendSetCookie(c, sessionCookie(session));
  return c.redirect("/", 302);
}

// Routes under /auth/discord. The callback serves both flows: a state that
// starts with "wh." belongs to the channel link (D-044).
export function discordLoginRoutes(
  externalFetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
) {
  return new Hono<{ Bindings: Env }>()
    .get("/login", login)
    .get("/webhook", startWebhookLink)
    .get("/callback", (c) =>
      isWebhookState(c.req.query("state"))
        ? webhookCallback(c, externalFetchFor(c.env), sleep)
        : loginCallback(c, externalFetchFor(c.env)),
    );
}
