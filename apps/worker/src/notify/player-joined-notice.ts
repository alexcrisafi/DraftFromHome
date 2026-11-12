// The «si è unito» / «è stato aggiunto» message (M10-T38; D-096, A-081,
// A-082; design: Integrazione Discord > Messaggi nel canale).
// Runs in the background (runInBackground) after a request that really wrote
// a draft_players row: nothing here changes a response and a webhook failure
// never undoes the join. The webhook token is never logged; a 404 marks the
// channel invalid (M5-T4).
import { readWebhookKey } from "../config";
import {
  hasWorkingChannel,
  logSendFailure,
  openGroupChannel,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import type { Draft } from "../drafts/store";
import type { ExternalFetch } from "../externals";
import { findGroupChannel } from "../groups/store";
import {
  buildPlayerAddedMessage,
  buildPlayerJoinedMessage,
  msgDraft,
  silentAtNight,
} from "./messages";

export type PlayerJoinedNoticeDeps = {
  fetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep | undefined;
};

type JoinedUser = { discord_id: string; timezone: string };

// `by` tells who did it: the user themselves or the admin.
export async function notifyPlayerJoined(
  env: Env,
  deps: PlayerJoinedNoticeDeps,
  draft: Draft,
  userId: string,
  by: "self" | "admin",
  now: number = Date.now(),
): Promise<void> {
  const channel = await findGroupChannel(env.DB, draft.groupId);
  if (channel === undefined || !hasWorkingChannel(channel)) {
    return;
  }
  const rawKey = readWebhookKey(env);
  if (rawKey === undefined) {
    console.error("player joined notice skipped: Discord settings missing");
    return;
  }
  const user = await env.DB.prepare(
    "SELECT discord_id, timezone FROM users WHERE id = ?1",
  )
    .bind(userId)
    .first<JoinedUser>();
  if (user === null) {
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
  const build =
    by === "self" ? buildPlayerJoinedMessage : buildPlayerAddedMessage;
  // The message has no link, so no base URL is needed. Silent at night for
  // the joined user (A-082).
  const message = silentAtNight(
    build(msgDraft(draft, ""), user.discord_id),
    [user.timezone],
    now,
  );
  logSendFailure("player joined notice", await sender.send(message));
}
