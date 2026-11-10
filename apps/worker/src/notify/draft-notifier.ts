// Sends the notices of a draft to the group's Discord channel (design:
// Integrazione Discord > Messaggi nel canale; D-044, D-051, A-001, A-036,
// A-042).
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
  buildAutopickMessage,
  buildDraftDoneMessage,
  buildDraftStartedMessage,
  buildPickDoneMessage,
  buildRoundStartedMessage,
  msgDraft,
  silentAtNight,
  type MsgDraft,
  type WebhookMessage,
} from "./messages";

// Receives the notices of a started draft or of a committed pick. Reads in
// order (M10-T4-AC11): the group's channel; the notices only when the channel
// works, so a group without one costs no read of the pick log; the players
// only when a notice goes out.
export type DraftEventsSink = (
  draft: Draft,
  loadNotices: () => Promise<readonly DraftNotice[]>,
) => Promise<void>;

export type DraftEventsFactory = (env: Env) => DraftEventsSink;

type NoticeDraft = MsgDraft & { totalRounds: number };

// The message of one notice. Start, pick and round mention every seated
// player; the end mentions nobody (D-051, A-036).
function buildNoticeMessage(
  draft: NoticeDraft,
  notice: DraftNotice,
  recipients: readonly SeatRecipient[],
): WebhookMessage {
  const discordIds = recipients.map((recipient) => recipient.discordId);
  switch (notice.type) {
    case "DRAFT_STARTED":
      return buildDraftStartedMessage(draft, discordIds);
    case "PICK_TIMED_OUT": {
      const player = recipients.find((r) => r.seatNo === notice.seatNo);
      return buildAutopickMessage(draft, player?.displayName ?? "");
    }
    case "PICK_DONE":
      return buildPickDoneMessage(draft, {
        round: notice.round,
        pickNo: notice.pickNo,
        totalRounds: draft.totalRounds,
        discordIds,
      });
    case "ROUND_STARTED":
      // Takes the place of the pick message (A-044).
      return buildRoundStartedMessage(draft, {
        round: notice.round,
        totalRounds: draft.totalRounds,
        discordIds,
      });
    case "DRAFT_DONE":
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
    const noticeDraft: NoticeDraft = {
      ...msgDraft(draft, baseUrl),
      totalRounds: draft.packsPerPlayer,
    };
    const timeZones = recipients.map((recipient) => recipient.timeZone);
    for (const notice of notices) {
      if (
        notice.type === "PICK_TIMED_OUT" &&
        !recipients.some((r) => r.seatNo === notice.seatNo)
      ) {
        continue;
      }
      // Silent for the whole table when it is night for a player (A-042).
      const message = silentAtNight(
        buildNoticeMessage(noticeDraft, notice, recipients),
        timeZones,
        Date.now(),
      );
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
