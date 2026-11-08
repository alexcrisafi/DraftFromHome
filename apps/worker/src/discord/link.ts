// Linking a group's Discord channel (M2-T4; design: Collegare il canale del
// gruppo; D-044), shared by the webhook.incoming OAuth flow and the pasted
// URL (plan B). The token is encrypted before it reaches D1 and is never
// logged or returned.
import type { ExternalFetch } from "../externals";
import { saveGroupWebhook, type Group } from "../groups/store";
import { buildChannelLinkedMessage } from "../notify/messages";
import { channelSender, logSendFailure } from "./channel-sender";
import type { Sleep, WebhookCredentials } from "./webhook-client";
import { encryptWebhookToken } from "./webhook-crypto";

export type ChannelLink = {
  credentials: WebhookCredentials;
  guildId: string | null;
  channelId: string;
};

export type LinkContext = {
  db: D1Database;
  fetch: ExternalFetch;
  // The wait before a 429 retry (M5-T4); default realSleep.
  sleep?: Sleep | undefined;
  // From readWebhookKey (config.ts).
  rawKey: Uint8Array;
  // Background work after the response (ExecutionContext.waitUntil).
  waitUntil: (promise: Promise<unknown>) => void;
};

// Sends the test message through the shared channel sender (429 retried, 404
// marks the new channel invalid); failures are logged without details and
// never change the response (D-044).
async function sendTestMessage(
  context: LinkContext,
  groupId: string,
  credentials: WebhookCredentials,
  groupName: string,
): Promise<void> {
  try {
    const sender = channelSender(context, groupId, credentials);
    logSendFailure(
      "channel test message",
      await sender.send(buildChannelLinkedMessage({ groupName })),
    );
  } catch (err) {
    const name = err instanceof Error ? err.name : "UnknownError";
    console.error(`channel test message failed: ${name}`);
  }
}

// Saves the webhook on the group, replacing the previous one, and sends the
// test message in the background. Returns the updated group.
export async function linkGroupChannel(
  context: LinkContext,
  group: Group,
  link: ChannelLink,
): Promise<Group> {
  const { id: webhookId, token } = link.credentials;
  const encryptedToken = await encryptWebhookToken(context.rawKey, token, {
    groupId: group.id,
    webhookId,
  });
  const updated = await saveGroupWebhook(context.db, group, {
    webhookId,
    encryptedToken,
    guildId: link.guildId,
    channelId: link.channelId,
  });
  context.waitUntil(
    sendTestMessage(context, group.id, link.credentials, group.name),
  );
  return updated;
}
