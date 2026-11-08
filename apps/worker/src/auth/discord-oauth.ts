// Helpers shared by the Discord OAuth2 flows: login (M2-T1, D-031) and
// webhook.incoming (M2-T4, D-044). Discord tokens never reach logs or the
// browser.
import type { Context } from "hono";
import { z } from "zod";
import { DISCORD_API_BASE, type DiscordOAuthConfig } from "../config";
import type { ExternalFetch } from "../externals";

export type AuthContext = Context<{ Bindings: Env }>;

// Query of the redirect back from Discord (design step 4).
export const callbackQuerySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
  iss: z.string(),
});

export function appendSetCookie(c: Context, value: string): void {
  c.header("Set-Cookie", value, { append: true });
}

export function loginNotConfigured(c: Context): Response {
  return c.json({ error: "login_not_configured" }, 500);
}

export function discordError(c: Context): Response {
  return c.json({ error: "discord_error" }, 502);
}

// Constant-time comparison of the callback state with the cookie.
export function sameState(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  return (
    left.byteLength === right.byteLength &&
    crypto.subtle.timingSafeEqual(left, right)
  );
}

export async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => undefined);
}

// Exchanges the code at the token endpoint (design: Login con OAuth2, step
// 6): form-urlencoded POST, client credentials in HTTP Basic (D-031).
// Returns the JSON answer, or undefined on a Discord error. Network errors
// propagate to onError.
export async function exchangeCode(
  externalFetch: ExternalFetch,
  oauth: DiscordOAuthConfig,
  code: string,
): Promise<unknown> {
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
  return readJson(res);
}
