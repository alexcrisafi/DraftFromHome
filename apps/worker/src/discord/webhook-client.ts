// Discord webhook client (design: Integrazione Discord; D-044): Get Webhook
// with Token, Execute Webhook and the parser of a pasted webhook URL (plan
// B). The token is a secret: it only appears in the request URL, never in
// errors or logs. Execute Webhook retries a 429 (M5-T4, D-045).
import { z } from "zod";
import {
  DEFAULT_RATE_LIMIT_WAIT_MS,
  DISCORD_API_BASE,
  MAX_RATE_LIMIT_RETRIES,
  MAX_RATE_LIMIT_WAIT_MS,
} from "../config";
import type { ExternalFetch } from "../externals";
import type { WebhookMessage } from "../notify/messages";

export type WebhookCredentials = { id: string; token: string };

const WEBHOOK_ID_PATTERN = /^\d{1,20}$/;
const WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9._-]+$/;

// True when the id and token are safe to put in a Discord URL path.
export function isValidWebhookCredentials(
  credentials: WebhookCredentials,
): boolean {
  return (
    WEBHOOK_ID_PATTERN.test(credentials.id) &&
    WEBHOOK_TOKEN_PATTERN.test(credentials.token)
  );
}

// ---- Plan B: pasted URL ------------------------------------------------------

const WEBHOOK_HOSTS: ReadonlySet<string> = new Set([
  "discord.com",
  "discordapp.com",
  "ptb.discord.com",
  "canary.discord.com",
]);

const WEBHOOK_PATH_PATTERN =
  /^\/api(?:\/v\d+)?\/webhooks\/(\d{1,20})\/([A-Za-z0-9._-]+)\/?$/;

// The id and token of a Discord webhook URL, such as
// https://discord.com/api/webhooks/<id>/<token>; undefined for any other URL.
export function parseWebhookUrl(text: string): WebhookCredentials | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !WEBHOOK_HOSTS.has(url.hostname)
  ) {
    return undefined;
  }
  const match = WEBHOOK_PATH_PATTERN.exec(url.pathname);
  if (match?.[1] === undefined || match[2] === undefined) {
    return undefined;
  }
  return { id: match[1], token: match[2] };
}

// ---- API calls ---------------------------------------------------------------

function webhookUrl(credentials: WebhookCredentials): string {
  if (!isValidWebhookCredentials(credentials)) {
    throw new Error("Invalid webhook credentials");
  }
  return `${DISCORD_API_BASE}/v10/webhooks/${credentials.id}/${credentials.token}`;
}

// Lenient: Discord may add fields.
const webhookSchema = z.object({
  id: z.string().regex(WEBHOOK_ID_PATTERN),
  guild_id: z.string().regex(/^\d+$/).nullish(),
  channel_id: z.string().regex(/^\d+$/),
});

export type WebhookInfo = {
  id: string;
  guildId: string | null;
  channelId: string;
};

export type GetWebhookResult =
  | { ok: true; webhook: WebhookInfo }
  // `status` is Discord's HTTP status; 0 when the answer is not a webhook.
  | { ok: false; status: number };

// GET /webhooks/{id}/{token}: checks a webhook and reads its channel.
export async function getWebhook(
  fetch: ExternalFetch,
  credentials: WebhookCredentials,
): Promise<GetWebhookResult> {
  const res = await fetch(webhookUrl(credentials));
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  const parsed = webhookSchema.safeParse(
    await res.json().catch(() => undefined),
  );
  if (!parsed.success || parsed.data.id !== credentials.id) {
    return { ok: false, status: 0 };
  }
  return {
    ok: true,
    webhook: {
      id: parsed.data.id,
      guildId: parsed.data.guild_id ?? null,
      channelId: parsed.data.channel_id,
    },
  };
}

export type ExecuteWebhookResult = { ok: boolean; status: number };

// Waits `ms` milliseconds; injectable so tests do not wait (M5-T4).
export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const rateLimitBodySchema = z.object({
  retry_after: z.number().nonnegative(),
});

// The wait before retrying a 429, in ms: `retry_after` seconds from the JSON
// body, else the Retry-After header, else the default; at most
// MAX_RATE_LIMIT_WAIT_MS (D-045). Consumes the body.
export async function rateLimitWaitMs(res: Response): Promise<number> {
  const body = rateLimitBodySchema.safeParse(
    await res.json().catch(() => undefined),
  );
  const header = Number(res.headers.get("retry-after") ?? Number.NaN);
  const seconds = body.success
    ? body.data.retry_after
    : Number.isFinite(header) && header >= 0
      ? header
      : undefined;
  const waitMs =
    seconds === undefined
      ? DEFAULT_RATE_LIMIT_WAIT_MS
      : Math.round(seconds * 1000);
  return Math.min(waitMs, MAX_RATE_LIMIT_WAIT_MS);
}

// POST /webhooks/{id}/{token}?wait=true: sends a message to the channel. A
// 429 is retried after its wait, at most MAX_RATE_LIMIT_RETRIES times; any
// other status is returned at once (a 404 is handled by the caller).
export async function executeWebhook(
  fetch: ExternalFetch,
  credentials: WebhookCredentials,
  message: WebhookMessage,
  sleep: Sleep = realSleep,
): Promise<ExecuteWebhookResult> {
  const url = `${webhookUrl(credentials)}?wait=true`;
  const body = JSON.stringify(message);
  for (let retries = 0; ; retries += 1) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    if (res.status !== 429 || retries >= MAX_RATE_LIMIT_RETRIES) {
      // The body is not needed; release it.
      await res.body?.cancel();
      return { ok: res.ok, status: res.status };
    }
    await sleep(await rateLimitWaitMs(res));
  }
}
