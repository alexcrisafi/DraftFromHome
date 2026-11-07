import { z } from "zod";

// Runtime switches read from the Worker env on every request (D-020).
// wrangler.jsonc defaults are ENV=production and EXTERNALS=real; `npm run dev`
// and the tests set ENV=local and EXTERNALS=fake.
export type RuntimeEnv = { ENV?: string; EXTERNALS?: string };

export type RuntimeConfig = {
  // Local development: enables /auth/dev-login.
  isLocal: boolean;
  // External services answered by the fakes, and /__fakes/* routes enabled.
  useFakes: boolean;
};

export function readRuntimeConfig(env: RuntimeEnv): RuntimeConfig {
  const isLocal = env.ENV === "local";
  return { isLocal, useFakes: isLocal && env.EXTERNALS === "fake" };
}

// ---- Discord OAuth2 (M2-T1, D-031) -----------------------------------------

// The Worker always calls the real Discord URLs; in fake mode
// createExternalFetch serves them in process (D-020).
export const DISCORD_API_BASE = "https://discord.com/api";
// Expected `iss` of the OAuth2 callback (design: Login con OAuth2, step 5).
export const DISCORD_ISSUER = "https://discord.com";
const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
// Same origin as the app: the browser follows it to the Discord fake.
const FAKE_DISCORD_AUTHORIZE_PATH = "/__fakes/discord/oauth2/authorize";

export const DISCORD_CALLBACK_PATH = "/auth/discord/callback";

export type DiscordOAuthEnv = RuntimeEnv & {
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  APP_BASE_URL?: string;
};

export type DiscordOAuthConfig = {
  clientId: string;
  clientSecret: string;
  // APP_BASE_URL + /auth/discord/callback.
  redirectUri: string;
  authorizeUrl: string;
};

const discordOAuthEnvSchema = z.object({
  DISCORD_CLIENT_ID: z.string().min(1),
  DISCORD_CLIENT_SECRET: z.string().min(1),
  APP_BASE_URL: z.url({ protocol: /^https?$/ }),
});

export function discordAuthorizeUrl(env: RuntimeEnv): string {
  return readRuntimeConfig(env).useFakes
    ? FAKE_DISCORD_AUTHORIZE_PATH
    : DISCORD_AUTHORIZE_URL;
}

// Undefined when a secret or APP_BASE_URL is missing or invalid.
export function readDiscordOAuthConfig(
  env: DiscordOAuthEnv,
): DiscordOAuthConfig | undefined {
  const parsed = discordOAuthEnvSchema.safeParse(env);
  if (!parsed.success) {
    return undefined;
  }
  const baseUrl = parsed.data.APP_BASE_URL.replace(/\/+$/, "");
  return {
    clientId: parsed.data.DISCORD_CLIENT_ID,
    clientSecret: parsed.data.DISCORD_CLIENT_SECRET,
    redirectUri: `${baseUrl}${DISCORD_CALLBACK_PATH}`,
    authorizeUrl: discordAuthorizeUrl(env),
  };
}
