// Login with Discord OAuth2 (M2-T1; design: Integrazione Discord > Login con
// OAuth2; D-031). The Discord tokens are used once to read the identity and
// are never stored, logged or sent to the browser.
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import {
  DISCORD_API_BASE,
  DISCORD_ISSUER,
  readDiscordOAuthConfig,
  type DiscordOAuthConfig,
} from "../config";
import type { ExternalFetch } from "../externals";
import {
  clearOauthStateCookie,
  createSession,
  OAUTH_STATE_COOKIE_NAME,
  oauthStateCookie,
  sessionCookie,
  upsertUser,
} from "./session";
import { randomToken } from "./tokens";

type AuthContext = Context<{ Bindings: Env }>;

const callbackQuerySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
  iss: z.string(),
});

// Lenient: Discord may add fields.
const tokenResponseSchema = z.object({ access_token: z.string().min(1) });

const discordUserSchema = z.object({
  id: z.string().regex(/^\d+$/),
  username: z.string().min(1),
  global_name: z.string().nullish(),
  avatar: z.string().nullish(),
});

function setCookie(c: AuthContext, value: string): void {
  c.header("Set-Cookie", value, { append: true });
}

function notConfigured(c: AuthContext): Response {
  return c.json({ error: "login_not_configured" }, 500);
}

function discordError(c: AuthContext): Response {
  return c.json({ error: "discord_error" }, 502);
}

// Constant-time comparison of the callback state with the cookie.
function sameState(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  return (
    left.byteLength === right.byteLength &&
    crypto.subtle.timingSafeEqual(left, right)
  );
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => undefined);
}

// GET /auth/discord/login
function login(c: AuthContext): Response {
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return notConfigured(c);
  }
  const state = randomToken();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: oauth.clientId,
    scope: "identify",
    state,
    redirect_uri: oauth.redirectUri,
  });
  setCookie(c, oauthStateCookie(state));
  return c.redirect(`${oauth.authorizeUrl}?${query.toString()}`, 302);
}

// Exchanges the code for an access token (design step 6): form-urlencoded
// POST, client credentials in HTTP Basic (D-031). Undefined on a Discord
// error. Network errors propagate to onError.
async function exchangeCode(
  externalFetch: ExternalFetch,
  oauth: DiscordOAuthConfig,
  code: string,
): Promise<string | undefined> {
  const res = await externalFetch(`${DISCORD_API_BASE}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${btoa(`${oauth.clientId}:${oauth.clientSecret}`)}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: oauth.redirectUri,
    }).toString(),
  });
  if (!res.ok) {
    return undefined;
  }
  return tokenResponseSchema.safeParse(await readJson(res)).data?.access_token;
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

// GET /auth/discord/callback
async function callback(
  c: AuthContext,
  externalFetch: ExternalFetch,
): Promise<Response> {
  // The state is single use: always delete the cookie.
  setCookie(c, clearOauthStateCookie());
  const oauth = readDiscordOAuthConfig(c.env);
  if (oauth === undefined) {
    return notConfigured(c);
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

  const accessToken = await exchangeCode(externalFetch, oauth, query.data.code);
  if (accessToken === undefined) {
    return discordError(c);
  }
  const profile = await fetchDiscordUser(externalFetch, accessToken);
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
  setCookie(c, sessionCookie(session));
  return c.redirect("/", 302);
}

// Routes under /auth/discord.
export function discordLoginRoutes(
  externalFetchFor: (env: Env) => ExternalFetch,
) {
  return new Hono<{ Bindings: Env }>()
    .get("/login", login)
    .get("/callback", (c) => callback(c, externalFetchFor(c.env)));
}
