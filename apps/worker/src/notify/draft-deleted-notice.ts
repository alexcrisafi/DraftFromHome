// The «draft eliminato» message (M10-T20, D-077, A-072; design: Integrazione
// Discord > Messaggi nel canale; A-042).
// Runs in the background (runInBackground) after the delete: nothing here
// changes a response and a webhook failure never undoes the delete. The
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
import { findGroupChannel } from "../groups/store";
import { buildDraftDeletedMessage, msgDraft, silentAtNight } from "./messages";

export type DraftDeletedNoticeDeps = {
  fetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep | undefined;
};

// `draft` is the row read before the delete; `timeZones` are the players'.
export async function notifyDraftDeleted(
  env: Env,
  deps: DraftDeletedNoticeDeps,
  draft: Draft,
  timeZones: readonly string[],
  now: number = Date.now(),
): Promise<void> {
  const channel = await findGroupChannel(env.DB, draft.groupId);
  if (channel === undefined || !hasWorkingChannel(channel)) {
    return;
  }
  const baseUrl = readAppBaseUrl(env);
  const rawKey = readWebhookKey(env);
  if (baseUrl === undefined || rawKey === undefined) {
    console.error("draft deleted notice skipped: Discord settings missing");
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
  const message = silentAtNight(
    buildDraftDeletedMessage(msgDraft(draft, baseUrl)),
    timeZones,
    now,
  );
  logSendFailure("draft deleted notice", await sender.send(message));
}
