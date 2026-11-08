// Fake of the Discord endpoints the app uses (D-020): OAuth2 authorize and
// token, GET /users/@me, Get Webhook with Token, Execute Webhook and Delete
// Webhook with Token. Paths are the real Discord paths,
// so the same app answers `https://discord.com/...` in process and
// `/__fakes/discord/...` in the browser.
//
// OAuth is stateless: codes and access tokens carry the user and the scopes,
// so a token from one instance is valid on another. Webhook messages are kept
// in memory (at most MAX_MESSAGES) and listed by GET /messages. A deleted
// webhook answers 404 Unknown Webhook (10015) from then on, like Discord
// (M5-T4). Webhook tokens are never stored or logged.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { DEFAULT_FAKE_USER, fakeDiscordProfile } from "./users.ts";

export const DISCORD_ISSUER = "https://discord.com";
export const FAKE_GUILD_ID = "1100000000000000001";
export const FAKE_CHANNEL_ID = "1100000000000000002";
const TOKEN_LIFETIME_SECONDS = 604_800;
const MAX_MESSAGES = 500;
const MAX_CONTENT_LENGTH = 2000;
// SUPPRESS_EMBEDS, SUPPRESS_NOTIFICATIONS, IS_COMPONENTS_V2: the flags that
// Execute Webhook accepts.
const ALLOWED_FLAGS = 4 | 4096 | 32768;
const API_BASES = ["/api", "/api/v10"] as const;

const CODE_PREFIX = "fakecode.";
const ACCESS_PREFIX = "fakeaccess.";
const REFRESH_PREFIX = "fakerefresh.";
const WEBHOOK_TOKEN_PREFIX = "fake-webhook-token.";

export type StoredWebhookMessage = {
  id: string;
  type: 0;
  channel_id: string;
  webhook_id: string;
  content: string;
  embeds: unknown[];
  allowed_mentions: unknown;
  flags: number;
  timestamp: string;
};

const messages: StoredWebhookMessage[] = [];
// Ids of the webhooks deleted with Delete Webhook with Token.
const deletedWebhooks = new Set<string>();

// ---- Encoding -------------------------------------------------------------

function base64UrlEncode(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(encoded: string): string {
  const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder().decode(
    Uint8Array.from(binary, (char) => char.charCodeAt(0)),
  );
}

function encodeToken(prefix: string, payload: object): string {
  return prefix + base64UrlEncode(JSON.stringify(payload));
}

function decodeToken<T>(
  prefix: string,
  token: string,
  schema: z.ZodType<T>,
): T | undefined {
  if (!token.startsWith(prefix)) {
    return undefined;
  }
  try {
    const parsed = schema.safeParse(
      JSON.parse(base64UrlDecode(token.slice(prefix.length))),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const codeSchema = z.object({
  u: z.string(),
  scopes: z.array(z.string()),
  redirect_uri: z.string(),
  client_id: z.string(),
});

const accessSchema = z.object({ u: z.string(), scopes: z.array(z.string()) });

const DISCORD_EPOCH = 1_420_070_400_000n;

// A new snowflake-like id: timestamp in the high bits, random low bits.
function randomSnowflake(): string {
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  const time = BigInt(Date.now()) - DISCORD_EPOCH;
  return String((time << 22n) | BigInt(random & 0x3fffff));
}

// ---- OAuth2 ---------------------------------------------------------------

function oauthError(c: Context, error: string) {
  return c.json({ error }, 400);
}

function parseHttpUrl(value: string | undefined): URL | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

function readBearer(c: Context) {
  const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
  return match?.[1] === undefined
    ? undefined
    : decodeToken(ACCESS_PREFIX, match[1], accessSchema);
}

// ---- Execute Webhook ------------------------------------------------------

const webhookPayloadSchema = z.object({
  content: z.string().max(MAX_CONTENT_LENGTH).optional(),
  embeds: z.array(z.record(z.string(), z.unknown())).max(10).optional(),
  allowed_mentions: z
    .object({
      parse: z.array(z.enum(["roles", "users", "everyone"])).optional(),
      users: z.array(z.string()).max(100).optional(),
      roles: z.array(z.string()).max(100).optional(),
      replied_user: z.boolean().optional(),
    })
    .optional(),
  flags: z
    .number()
    .int()
    .refine((flags) => (flags & ~ALLOWED_FLAGS) === 0)
    .optional(),
  username: z.string().min(1).max(80).optional(),
  avatar_url: z.string().optional(),
});

// Discord: `parse` is mutually exclusive with a non-empty `users` (or
// `roles`) list; together they are a validation error (50035).
function conflictingMentions(
  mentions: z.infer<typeof webhookPayloadSchema>["allowed_mentions"],
): boolean {
  const parse = mentions?.parse ?? [];
  return (
    (parse.includes("users") && (mentions?.users?.length ?? 0) > 0) ||
    (parse.includes("roles") && (mentions?.roles?.length ?? 0) > 0)
  );
}

function invalidWebhookToken(c: Context) {
  return c.json({ message: "Invalid Webhook Token", code: 50027 }, 401);
}

function unknownWebhook(c: Context) {
  return c.json({ message: "Unknown Webhook", code: 10015 }, 404);
}

function storeMessage(message: StoredWebhookMessage): void {
  messages.push(message);
  if (messages.length > MAX_MESSAGES) {
    messages.shift();
  }
}

// ---- App ------------------------------------------------------------------

export const discordFake = new Hono();

discordFake.get("/oauth2/authorize", (c) => {
  const query = c.req.query();
  const redirectUri = parseHttpUrl(query.redirect_uri);
  const scopes = (query.scope ?? "").split(" ").filter((s) => s !== "");
  if (
    query.response_type !== "code" ||
    !query.client_id ||
    redirectUri === undefined ||
    scopes.length === 0
  ) {
    return oauthError(c, "invalid_request");
  }
  const target = new URL(redirectUri);
  target.searchParams.set(
    "code",
    encodeToken(CODE_PREFIX, {
      u: query.fake_user || DEFAULT_FAKE_USER,
      scopes,
      redirect_uri: redirectUri.href,
      client_id: query.client_id,
    }),
  );
  if (query.state !== undefined) {
    target.searchParams.set("state", query.state);
  }
  target.searchParams.set("iss", DISCORD_ISSUER);
  return c.redirect(target.href, 302);
});

for (const base of API_BASES) {
  discordFake.post(`${base}/oauth2/token`, async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.startsWith("application/x-www-form-urlencoded")) {
      return oauthError(c, "invalid_request");
    }
    // Decoded by hand: workerd warns on .text() for a form body.
    const form = new URLSearchParams(
      new TextDecoder().decode(await c.req.arrayBuffer()),
    );
    if (form.get("grant_type") !== "authorization_code") {
      return oauthError(c, "unsupported_grant_type");
    }
    const code = decodeToken(CODE_PREFIX, form.get("code") ?? "", codeSchema);
    const redirectUri = parseHttpUrl(form.get("redirect_uri") ?? undefined);
    if (code === undefined || redirectUri?.href !== code.redirect_uri) {
      return oauthError(c, "invalid_grant");
    }

    const grant = { u: code.u, scopes: code.scopes };
    const body: Record<string, unknown> = {
      access_token: encodeToken(ACCESS_PREFIX, grant),
      token_type: "Bearer",
      expires_in: TOKEN_LIFETIME_SECONDS,
      refresh_token: encodeToken(REFRESH_PREFIX, grant),
      scope: code.scopes.join(" "),
    };
    if (code.scopes.includes("webhook.incoming")) {
      const id = randomSnowflake();
      const token = WEBHOOK_TOKEN_PREFIX + id;
      body.webhook = {
        id,
        token,
        type: 1,
        name: "Fake webhook",
        avatar: null,
        channel_id: FAKE_CHANNEL_ID,
        guild_id: FAKE_GUILD_ID,
        application_id: code.client_id,
        url: `${DISCORD_ISSUER}/api/webhooks/${id}/${token}`,
      };
    }
    return c.json(body);
  });

  discordFake.get(`${base}/users/@me`, (c) => {
    const grant = readBearer(c);
    if (grant === undefined || !grant.scopes.includes("identify")) {
      return c.json({ message: "401: Unauthorized", code: 0 }, 401);
    }
    return c.json(fakeDiscordProfile(grant.u));
  });

  // Get Webhook with Token: no user in the answer. Every webhook of the fake
  // lives in the fake guild and channel.
  discordFake.get(`${base}/webhooks/:id/:token`, (c) => {
    const webhookId = c.req.param("id");
    const token = c.req.param("token");
    if (deletedWebhooks.has(webhookId)) {
      return unknownWebhook(c);
    }
    if (token !== WEBHOOK_TOKEN_PREFIX + webhookId) {
      return invalidWebhookToken(c);
    }
    return c.json({
      id: webhookId,
      type: 1,
      guild_id: FAKE_GUILD_ID,
      channel_id: FAKE_CHANNEL_ID,
      name: "Fake webhook",
      avatar: null,
      application_id: null,
      token,
    });
  });

  // Delete Webhook with Token: 204, then the webhook is gone for good.
  discordFake.delete(`${base}/webhooks/:id/:token`, (c) => {
    const webhookId = c.req.param("id");
    if (deletedWebhooks.has(webhookId)) {
      return unknownWebhook(c);
    }
    if (c.req.param("token") !== WEBHOOK_TOKEN_PREFIX + webhookId) {
      return invalidWebhookToken(c);
    }
    deletedWebhooks.add(webhookId);
    return c.body(null, 204);
  });

  discordFake.post(`${base}/webhooks/:id/:token`, async (c) => {
    const webhookId = c.req.param("id");
    if (deletedWebhooks.has(webhookId)) {
      return unknownWebhook(c);
    }
    if (c.req.param("token") !== WEBHOOK_TOKEN_PREFIX + webhookId) {
      return invalidWebhookToken(c);
    }
    const isJson = (c.req.header("content-type") ?? "").startsWith(
      "application/json",
    );
    const raw: unknown = isJson ? await c.req.json().catch(() => null) : null;
    const parsed = webhookPayloadSchema.safeParse(raw);
    const payload = parsed.data;
    const embeds = payload?.embeds ?? [];
    if (
      payload === undefined ||
      (!payload.content && embeds.length === 0) ||
      conflictingMentions(payload.allowed_mentions)
    ) {
      // Discord answers 50035 Invalid Form Body (or 50006 when empty).
      return c.json({ message: "Invalid Form Body", code: 50035 }, 400);
    }

    const message = {
      id: randomSnowflake(),
      type: 0 as const,
      channel_id: FAKE_CHANNEL_ID,
      webhook_id: webhookId,
      content: payload.content ?? "",
      embeds,
      flags: payload.flags ?? 0,
      timestamp: new Date().toISOString(),
    };
    // Raw allowed_mentions: the list shows exactly what the app sent.
    const rawMentions = (raw as { allowed_mentions?: unknown })
      .allowed_mentions;
    storeMessage({ ...message, allowed_mentions: rawMentions });
    if (c.req.query("wait") !== "true") {
      return c.body(null, 204);
    }
    return c.json({
      ...message,
      author: {
        id: webhookId,
        username: payload.username ?? "Fake webhook",
        avatar: null,
        bot: true,
      },
    });
  });
}

// Local endpoints, not part of the Discord API.
discordFake.get("/messages", (c) => {
  const webhookId = c.req.query("webhook_id");
  return c.json(
    webhookId === undefined
      ? messages
      : messages.filter((message) => message.webhook_id === webhookId),
  );
});
