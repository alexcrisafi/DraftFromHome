// Discord channel helpers for the notification tests (M4-T1-AC5, M5-T2;
// design: Integrazione Discord > Messaggi nel canale; D-044).
//
// - linkChannel links a group's channel through the real plan B API (PUT
//   /api/groups/:id/webhook), so the token is encrypted by the Worker exactly
//   as in production. The Discord fake accepts only the token
//   `fake-webhook-token.<id>`: a message stored under a webhook id proves the
//   Worker decrypted the right token.
// - messagesFor reads what the fake stored for one webhook id. The fake keeps
//   messages in memory for the whole file, so tests snapshot the count before
//   the action and read only the new ones (newMessagesSince).
// - discordRecorder wraps the external fetch of the app (AppDeps
//   .externalFetch, D-031) to record every request and optionally answer the
//   Execute Webhook calls itself.
import { discordFake, fakeDiscordProfile } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import type { AppDeps } from "../../src/app";
import { createExternalFetch } from "../../src/externals";
import { apiRequest, callApp, type TestUser } from "./auth";

export const FAKE_TOKEN_PREFIX = "fake-webhook-token.";

// What the Discord fake stores for every Execute Webhook call.
export type StoredMessage = {
  id: string;
  channel_id: string;
  webhook_id: string;
  content: string;
  allowed_mentions?: { parse?: unknown; users?: unknown };
  flags: number;
};

// ---- Ids --------------------------------------------------------------------

let idCounter = 0;

// A new snowflake-like webhook id, unique in the file.
export function newWebhookId(): string {
  idCounter += 1;
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  return `15${String(random % 1_000_000_000).padStart(9, "0")}${String(idCounter).padStart(8, "0")}`;
}

export function fakeWebhookToken(webhookId: string): string {
  return FAKE_TOKEN_PREFIX + webhookId;
}

// Discord id of a user created by loginAs(username).
export function discordIdOf(user: TestUser): string {
  return fakeDiscordProfile(user.username).id;
}

// ---- Channel link -------------------------------------------------------------

// Links the group's channel with a fresh webhook through PUT
// /api/groups/:id/webhook (plan B) and waits for the test message. Returns
// the webhook id.
export async function linkChannel(
  member: TestUser,
  groupId: string,
): Promise<string> {
  const webhookId = newWebhookId();
  const url = `https://discord.com/api/webhooks/${webhookId}/${fakeWebhookToken(webhookId)}`;
  const res = await callApp(
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}/webhook`, {
      method: "PUT",
      cookie: member.cookie,
      json: { url },
    }),
  );
  expect(res.status, "link the channel (plan B)").toBe(200);
  // The test message of the link (M2-T4-AC3) is already there.
  expect(await messagesFor(webhookId)).toHaveLength(1);
  return webhookId;
}

export async function setWebhookStatus(
  groupId: string,
  status: "ok" | "invalid",
): Promise<void> {
  await env.DB.prepare("UPDATE groups SET webhook_status = ? WHERE id = ?")
    .bind(status, groupId)
    .run();
}

// ---- Fake messages --------------------------------------------------------------

export async function messagesFor(webhookId: string): Promise<StoredMessage[]> {
  const res = await discordFake.fetch(
    new Request(
      `https://discord.com/messages?webhook_id=${encodeURIComponent(webhookId)}`,
    ),
  );
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`expected an array, got ${JSON.stringify(body)}`);
  }
  return body as StoredMessage[];
}

// Messages of the webhook stored after the first `count` ones.
export async function newMessagesSince(
  webhookId: string,
  count: number,
): Promise<StoredMessage[]> {
  return (await messagesFor(webhookId)).slice(count);
}

// Discord ids mentioned in the content (`<@id>` and `<@!id>`), sorted.
export function mentionedIds(content: string): string[] {
  return [...content.matchAll(/<@!?(\d+)>/g)]
    .map((match) => match[1] ?? "")
    .sort();
}

// `allowed_mentions.users` of a stored message, sorted.
export function allowedUsers(message: StoredMessage): string[] {
  const users = message.allowed_mentions?.users;
  if (!Array.isArray(users)) {
    throw new Error(
      `allowed_mentions.users is not a list: ${JSON.stringify(message.allowed_mentions)}`,
    );
  }
  return [...(users as string[])].sort();
}

// Checks the parts every channel message must have (design: Messaggi nel
// canale; D-044): explicit allowed_mentions with parse [] and exactly the
// users mentioned in the content, and the link to the draft.
export function expectChannelMessage(
  message: StoredMessage,
  draftId: string,
  mentioned: readonly string[],
): void {
  const expected = [...mentioned].sort();
  expect(message.allowed_mentions?.parse).toEqual([]);
  expect(allowedUsers(message)).toEqual(expected);
  expect(mentionedIds(message.content)).toEqual(expected);
  expect(message.content).toContain(`${appBaseUrl()}/d/${draftId}`);
  expect(message.content.length).toBeLessThanOrEqual(2000);
}

// APP_BASE_URL of the test env (vitest.config.ts).
export function appBaseUrl(): string {
  const value = (env as unknown as Record<string, unknown>).APP_BASE_URL;
  if (typeof value !== "string" || value === "") {
    throw new Error("APP_BASE_URL is not set in the test bindings");
  }
  return value.replace(/\/$/, "");
}

// ---- Recording external fetch ---------------------------------------------------

export type RecordedRequest = { method: string; url: string };

export type DiscordRecorder = {
  deps: AppDeps;
  requests: RecordedRequest[];
  // POST /webhooks/{id}/{token} calls (Execute Webhook), in call order.
  executeWebhookCalls(): RecordedRequest[];
  // Every request to a Discord host.
  discordCalls(): RecordedRequest[];
};

const DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "ptb.discord.com",
  "canary.discord.com",
]);

export function isDiscordUrl(url: string): boolean {
  return DISCORD_HOSTS.has(new URL(url).hostname);
}

export function isExecuteWebhook(request: RecordedRequest): boolean {
  return (
    request.method === "POST" &&
    isDiscordUrl(request.url) &&
    /\/webhooks\/\d+\/[^/]+\/?$/.test(new URL(request.url).pathname)
  );
}

// `answer` may serve an Execute Webhook call itself (a Response, or a
// rejection for a network error); undefined passes it to the fakes.
export type ExecuteWebhookAnswer = (
  request: Request,
) => Promise<Response> | undefined;

export function discordRecorder(
  answer?: ExecuteWebhookAnswer,
): DiscordRecorder {
  const requests: RecordedRequest[] = [];
  const deps: AppDeps = {
    externalFetch: (appEnv) => {
      const inner = createExternalFetch(appEnv);
      return (input, init) => {
        const request = new Request(input, init);
        const recorded = { method: request.method, url: request.url };
        requests.push(recorded);
        if (answer !== undefined && isExecuteWebhook(recorded)) {
          const answered = answer(request);
          if (answered !== undefined) {
            return answered;
          }
        }
        return inner(request);
      };
    },
  };
  return {
    deps,
    requests,
    executeWebhookCalls: () => requests.filter(isExecuteWebhook),
    discordCalls: () => requests.filter((r) => isDiscordUrl(r.url)),
  };
}

// Webhook id in the path of an Execute Webhook URL.
export function webhookIdOf(request: RecordedRequest): string | undefined {
  return /\/webhooks\/(\d+)\//.exec(new URL(request.url).pathname)?.[1];
}

// ---- Logs ---------------------------------------------------------------------

function stringifyLogArg(arg: unknown): string {
  if (typeof arg === "string") {
    return arg;
  }
  try {
    return (
      JSON.stringify(arg, (_key, value: unknown) =>
        value instanceof Error
          ? { name: value.name, message: value.message, stack: value.stack }
          : value,
      ) ?? String(arg)
    );
  } catch {
    return String(arg);
  }
}

const CONSOLE_METHODS = ["error", "warn", "log", "info", "debug"] as const;

export type CapturedLog = {
  method: (typeof CONSOLE_METHODS)[number];
  text: string;
};

// Runs `run` and returns its result with every console line written meanwhile.
export async function captureLogs<T>(
  run: () => Promise<T>,
): Promise<{ result: T; logs: CapturedLog[] }> {
  const logs: CapturedLog[] = [];
  const spies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push({ method, text: args.map(stringifyLogArg).join(" ") });
    }),
  );
  try {
    return { result: await run(), logs };
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}
