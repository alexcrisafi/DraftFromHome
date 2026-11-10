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

// ---- App URL (D-031, D-035) -------------------------------------------------

export type AppBaseUrlEnv = { APP_BASE_URL?: string };

const appBaseUrlSchema = z.url({ protocol: /^https?$/ });

// APP_BASE_URL without the trailing slash, or undefined when it is missing or
// not an http(s) URL.
export function readAppBaseUrl(env: AppBaseUrlEnv): string | undefined {
  const parsed = appBaseUrlSchema.safeParse(env.APP_BASE_URL);
  return parsed.success ? parsed.data.replace(/\/+$/, "") : undefined;
}

// ---- Group invites (M2-T3, A-018) ------------------------------------------

// A-018 (provisional): an invite link is valid 7 days and usable by several
// people until it expires or is revoked.
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

// ---- Home (M10-T1, D-052) --------------------------------------------------

// A-038 (provisional): the home shows a done draft without the caller's deck
// for 14 days after it finished.
export const HOME_DONE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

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
} & AppBaseUrlEnv;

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
  const baseUrl = readAppBaseUrl(env);
  if (!parsed.success || baseUrl === undefined) {
    return undefined;
  }
  return {
    clientId: parsed.data.DISCORD_CLIENT_ID,
    clientSecret: parsed.data.DISCORD_CLIENT_SECRET,
    redirectUri: `${baseUrl}${DISCORD_CALLBACK_PATH}`,
    authorizeUrl: discordAuthorizeUrl(env),
  };
}

// ---- Discord webhooks (M2-T4, M5, D-044) -----------------------------------

const WEBHOOK_KEY_BYTES = 32;

const webhookKeyEnvSchema = z.object({
  WEBHOOK_ENCRYPTION_KEY: z.base64().min(1),
});

// The raw AES-256 key of the webhook tokens, or undefined when the secret is
// missing or is not 32 bytes in base64.
export function readWebhookKey(env: object): Uint8Array | undefined {
  const parsed = webhookKeyEnvSchema.safeParse(env);
  if (!parsed.success) {
    return undefined;
  }
  const binary = atob(parsed.data.WEBHOOK_ENCRYPTION_KEY);
  if (binary.length !== WEBHOOK_KEY_BYTES) {
    return undefined;
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// Errors of Execute Webhook (design: Rate limit; D-044, D-045). A 429 is
// retried at most MAX_RATE_LIMIT_RETRIES times, after `retry_after` seconds
// from the JSON body (else the Retry-After header, else the default), capped
// at MAX_RATE_LIMIT_WAIT_MS.
export const MAX_RATE_LIMIT_RETRIES = 3;
export const MAX_RATE_LIMIT_WAIT_MS = 10_000;
export const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;

// ---- Reminders (M5-T3; design: Promemoria e fascia notturna) ---------------

// A seat is reminded after this much waiting since the later of its head
// pack's arrival and its last reminder (A-027: the design rule for now).
export const REMINDER_AFTER_MS = 4 * 60 * 60 * 1000;
// Cap of reminder messages per cron run. Free plan: 50 subrequests and 50 D1
// queries per invocation. Each message is at most 1 + MAX_RATE_LIMIT_RETRIES
// calls and one D1 update; the reads are one D1 batch (one query). Drafts
// left over are still due at the next run, oldest wait first.
//
// Tuesday and Saturday at 18:00 Rome the pick reminders and the match
// reminders (M10-T36) run in the same hourly invocation, so the two caps
// share the free plan's budget. Worst case per message: 1 + 3 retries = 4
// fetches; D1: 1 update (pick reminders), 3 (match reminders: claim, restore,
// mark channel invalid). With 6 + 6 messages: 12 x 4 = 48 of 50 fetches;
// D1 (1 + 6 x 2) + (1 + 6 x 3) = 32 of 50 queries (an update and a 404 mark per message).
export const MAX_REMINDER_MESSAGES_PER_RUN = 6;
// Cap of match reminder messages per run (see the budget above).
export const MAX_MATCH_REMINDER_MESSAGES_PER_RUN = 6;

// Cap of autopicks per run of the 5-minute cron (M10-T9-AC19, DEV-015): each
// one is a replay plus a commit and a message; the oldest timers go first.
// Budget per run on the free plan: the selection plus about 10-11 D1 queries
// per autopick, 4 x 11 + 1 = 45 of 50; at most 12 fetches per autopick
// (3 messages x 4 tries), against the 50 subrequests (the Discord ones
// only happen with a channel).
export const MAX_AUTOPICKS_PER_RUN = 4;

// A-001, A-042 (provisional): the draft messages (start, pick, round, done)
// mention the whole table, so they are silent for everyone or for nobody.
// They go out with SUPPRESS_NOTIFICATIONS when it is night (local
// 00:00–07:59, see time-zone.ts) for "any" player of the draft, or only when
// it is night for "all" of them.
export const SILENT_AT_NIGHT = true;
export type NightSilenceRule = "any" | "all";
export const NIGHT_SILENCE_RULE: NightSilenceRule = "any";

// ---- Scryfall card catalog (M3-T3, D-025, D-037) ----------------------------

// The Worker always calls the real Scryfall URL; in fake mode
// createExternalFetch serves it in process (D-020).
export const SCRYFALL_API_BASE = "https://api.scryfall.com";
// Scryfall may refuse requests without these headers (design: Scryfall).
export const SCRYFALL_USER_AGENT = "MtgDraftApp/0.1";
// Card images are accepted only from this origin (D-024, D-037).
export const SCRYFALL_IMAGE_ORIGIN = "https://cards.scryfall.io/";
