// Sends to one group's Discord channel (M5-T4; design: Integrazione Discord >
// Rate limit; D-044, D-045). Every send of the Worker goes through it: the
// test message of the link, the draft notices and the reminders. A 429 is
// retried by executeWebhook; a 404 marks the group's channel invalid (only
// while the group still uses that webhook) and stops every later send of
// this sender, so the rest of a run sends nothing to the dead webhook.
import type { ExternalFetch } from "../externals";
import { markGroupWebhookInvalid, type GroupChannel } from "../groups/store";
import type { WebhookMessage } from "../notify/messages";
import {
  executeWebhook,
  realSleep,
  type Sleep,
  type WebhookCredentials,
} from "./webhook-client";
import { decryptWebhookToken } from "./webhook-crypto";

export type SendContext = {
  db: D1Database;
  fetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep | undefined;
};

export type SendOutcome =
  | { outcome: "sent" }
  // Discord answered 404 now or earlier: the channel is invalid.
  | { outcome: "invalid" }
  // Any other error status, including a 429 after the last retry.
  | { outcome: "failed"; status: number };

export type ChannelSender = {
  send(message: WebhookMessage): Promise<SendOutcome>;
};

const NOT_FOUND = 404;

export function channelSender(
  context: SendContext,
  groupId: string,
  credentials: WebhookCredentials,
): ChannelSender {
  let invalid = false;
  return {
    async send(message) {
      if (invalid) {
        return { outcome: "invalid" };
      }
      const result = await executeWebhook(
        context.fetch,
        credentials,
        message,
        context.sleep ?? realSleep,
      );
      if (result.ok) {
        return { outcome: "sent" };
      }
      if (result.status === NOT_FOUND) {
        invalid = true;
        await markGroupWebhookInvalid(context.db, groupId, credentials.id);
        return { outcome: "invalid" };
      }
      return { outcome: "failed", status: result.status };
    },
  };
}

// True when the group has a linked channel that is still `ok`.
export function hasWorkingChannel(
  channel: GroupChannel,
): channel is GroupChannel & { webhookId: string; webhookToken: string } {
  return (
    channel.webhookId !== null &&
    channel.webhookToken !== null &&
    channel.webhookStatus === "ok"
  );
}

// The sender of a group's saved channel, with the token decrypted here only;
// undefined when the group has no channel or the channel is not `ok`.
export async function openGroupChannel(
  context: SendContext,
  rawKey: Uint8Array,
  channel: GroupChannel,
): Promise<ChannelSender | undefined> {
  if (!hasWorkingChannel(channel)) {
    return undefined;
  }
  const token = await decryptWebhookToken(rawKey, channel.webhookToken, {
    groupId: channel.id,
    webhookId: channel.webhookId,
  });
  return channelSender(context, channel.id, { id: channel.webhookId, token });
}

// One log line for a send that did not reach the channel; never the URL.
export function logSendFailure(label: string, outcome: SendOutcome): void {
  if (outcome.outcome === "failed") {
    console.error(`${label} failed: Discord status ${String(outcome.status)}`);
  } else if (outcome.outcome === "invalid") {
    console.warn(`${label} skipped: channel invalid (Discord status 404)`);
  }
}
