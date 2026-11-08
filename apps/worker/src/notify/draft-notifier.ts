// Sends the notices of a draft to the group's Discord channel (design:
// Integrazione Discord > Messaggi nel canale; D-034, D-044, A-001, A-026).
// Runs in the background (runInBackground): nothing here changes a
// response. The webhook token is never logged. Sends go through the shared
// channel sender: 429 retried, 404 marks the channel invalid and stops the
// remaining notices (M5-T4).
import { readAppBaseUrl, readWebhookKey } from "../config";
import {
  hasWorkingChannel,
  logSendFailure,
  openGroupChannel,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import { errorName } from "../background";
import type { ExternalFetch } from "../externals";
import {
  listSeatRecipients,
  type Draft,
  type SeatRecipient,
} from "../drafts/store";
import { findGroupChannel } from "../groups/store";
import type { DraftNotice } from "./draft-events";
import {
  buildDraftDoneMessage,
  buildDraftStartedMessage,
  buildRoundStartedMessage,
  buildYourTurnMessage,
  type MsgDraft,
  type WebhookMessage,
} from "./messages";

// Receives the notices of a started draft or of a committed pick. The
// notices are loaded only when there is somewhere to send them, so a group
// without a working channel costs no read of the pick log.
export type DraftEventsSink = (
  draft: Draft,
  loadNotices: () => Promise<readonly DraftNotice[]>,
) => Promise<void>;

export type DraftEventsFactory = (env: Env) => DraftEventsSink;

type NoticeDraft = MsgDraft & { totalRounds: number };

// The message of one notice; undefined when a mentioned seat is unknown.
function buildNoticeMessage(
  draft: NoticeDraft,
  notice: DraftNotice,
  recipients: readonly SeatRecipient[],
  now: number,
): WebhookMessage | undefined {
  const discordIdsOf = (seats: readonly number[]) =>
    recipients
      .filter((recipient) => seats.includes(recipient.seatNo))
      .map((recipient) => recipient.discordId);
  switch (notice.type) {
    case "DRAFT_STARTED":
      return buildDraftStartedMessage(
        draft,
        recipients.map((recipient) => recipient.discordId),
      );
    case "YOUR_TURN": {
      const recipient = recipients.find((r) => r.seatNo === notice.seatNo);
      return recipient === undefined
        ? undefined
        : buildYourTurnMessage(
            draft,
            {
              discordId: recipient.discordId,
              timeZone: recipient.timeZone,
              packsWaiting: notice.packsWaiting,
            },
            now,
          );
    }
    case "ROUND_STARTED":
      // One message for everyone, no separate «tocca a te» (D-034).
      return buildRoundStartedMessage(draft, {
        round: notice.round,
        totalRounds: draft.totalRounds,
        discordIds: discordIdsOf(notice.seats),
      });
    case "DRAFT_DONE":
      // No mentions (A-026).
      return buildDraftDoneMessage(draft);
  }
}

// The default sink: Execute Webhook on the group's channel, through the
// app's external fetch (D-031). Nothing is sent when the group has no
// channel or the channel is not `ok`.
export function discordDraftEvents(
  fetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
): DraftEventsFactory {
  return (env) => async (draft, loadNotices) => {
    const channel = await findGroupChannel(env.DB, draft.groupId);
    if (channel === undefined || !hasWorkingChannel(channel)) {
      return;
    }
    const notices = await loadNotices();
    if (notices.length === 0) {
      return;
    }
    const baseUrl = readAppBaseUrl(env);
    const rawKey = readWebhookKey(env);
    if (baseUrl === undefined || rawKey === undefined) {
      console.error("draft notices skipped: Discord settings missing");
      return;
    }
    const sender = await openGroupChannel(
      { db: env.DB, fetch: fetchFor(env), sleep },
      rawKey,
      channel,
    );
    if (sender === undefined) {
      return;
    }
    const recipients = await listSeatRecipients(env.DB, draft.id);
    const msgDraft: NoticeDraft = {
      id: draft.id,
      name: draft.cubeName,
      baseUrl,
      totalRounds: draft.packsPerPlayer,
    };
    for (const notice of notices) {
      const message = buildNoticeMessage(
        msgDraft,
        notice,
        recipients,
        Date.now(),
      );
      if (message === undefined) {
        continue;
      }
      // One failed message does not stop the others; a dead channel does.
      try {
        const sent = await sender.send(message);
        logSendFailure(`draft notice ${notice.type}`, sent);
        if (sent.outcome === "invalid") {
          return;
        }
      } catch (err) {
        console.error(`draft notice ${notice.type} failed: ${errorName(err)}`);
      }
    }
  };
}
