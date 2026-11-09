// The «iscrizioni aperte» message (M10-T8; D-058; design: Integrazione
// Discord > Messaggi nel canale, Promemoria e fascia notturna, Rate limit;
// A-042, A-049, A-050, A-051).
// Runs in the background (runInBackground) after the request that moved the
// draft from `setup` to `lobby`: nothing here changes a response. Reads the
// group's channel first and the members only when the channel works. The
// webhook token is never logged; a 404 marks the channel invalid (M5-T4).
import { readAppBaseUrl, readWebhookKey } from "../config";
import {
  hasWorkingChannel,
  logSendFailure,
  openGroupChannel,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import type { Draft } from "../drafts/store";
import type { ExternalFetch } from "../externals";
import { findGroupChannel, listOpenRecipients } from "../groups/store";
import {
  buildRegistrationsOpenMessage,
  MAX_REGISTRATION_MENTIONS,
  silentAtNight,
} from "./messages";

export type RegistrationsNoticeDeps = {
  fetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep;
};

export async function notifyRegistrationsOpen(
  env: Env,
  deps: RegistrationsNoticeDeps,
  draft: Draft,
  now: number = Date.now(),
): Promise<void> {
  const channel = await findGroupChannel(env.DB, draft.groupId);
  if (channel === undefined || !hasWorkingChannel(channel)) {
    return;
  }
  const baseUrl = readAppBaseUrl(env);
  const rawKey = readWebhookKey(env);
  if (baseUrl === undefined || rawKey === undefined) {
    console.error(
      "registrations open notice skipped: Discord settings missing",
    );
    return;
  }
  const sender = await openGroupChannel(
    { db: env.DB, fetch: deps.fetch, sleep: deps.sleep },
    rawKey,
    channel,
  );
  if (sender === undefined) {
    return;
  }
  // Every member but the admin, the first to join (A-049, A-050).
  const recipients = await listOpenRecipients(
    env.DB,
    draft.groupId,
    draft.adminUserId,
    MAX_REGISTRATION_MENTIONS,
  );
  // Silent when it is night for a mentioned member; the admin's zone does
  // not count (A-042, A-049).
  const message = silentAtNight(
    buildRegistrationsOpenMessage(
      { id: draft.id, name: draft.cubeName, baseUrl },
      recipients.map((recipient) => recipient.discordId),
    ),
    recipients.map((recipient) => recipient.timeZone),
    now,
  );
  logSendFailure("registrations open notice", await sender.send(message));
}
