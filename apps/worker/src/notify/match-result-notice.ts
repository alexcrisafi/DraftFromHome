// The «risultato e classifica» message (M10-T35, D-093; design: Integrazione
// Discord > Messaggi nel canale; A-042).
// Runs in the background (runInBackground) after a successful save: nothing
// here changes a response and a webhook failure never undoes the result. The
// webhook token is never logged; a 404 marks the channel invalid (M5-T4).
import { standings } from "@mtg-draft/engine";
import { readAppBaseUrl, readWebhookKey } from "../config";
import {
  hasWorkingChannel,
  logSendFailure,
  openGroupChannel,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import {
  listDraftPlayers,
  listSeatRecipients,
  type Draft,
} from "../drafts/store";
import type { ExternalFetch } from "../externals";
import { findGroupChannel } from "../groups/store";
import { listMatches, matchView, roundsOf } from "../matches/store";
import { buildResultMessage, silentAtNight } from "./messages";

export type MatchResultNoticeDeps = {
  fetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep | undefined;
};

export type MatchResultSave = {
  draft: Draft;
  matchId: string;
  kind: "reported" | "corrected";
  // The match was pending before the save: if now every match has a result,
  // this save ended the tournament.
  wasPending: boolean;
};

export async function notifyMatchResult(
  env: Env,
  deps: MatchResultNoticeDeps,
  save: MatchResultSave,
  now: number = Date.now(),
): Promise<void> {
  const { draft } = save;
  const channel = await findGroupChannel(env.DB, draft.groupId);
  if (channel === undefined || !hasWorkingChannel(channel)) {
    return;
  }
  const baseUrl = readAppBaseUrl(env);
  const rawKey = readWebhookKey(env);
  if (baseUrl === undefined || rawKey === undefined) {
    console.error("match result notice skipped: Discord settings missing");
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
  const [players, recipients, list] = await Promise.all([
    listDraftPlayers(env.DB, draft.id),
    listSeatRecipients(env.DB, draft.id),
    listMatches(env.DB, draft.id),
  ]);
  const match = list.find((m) => m.id === save.matchId);
  if (match === undefined || match.status === "pending") {
    return;
  }
  const seated = players.flatMap((p) =>
    p.seatNo === null ? [] : [{ userId: p.userId, seatNo: p.seatNo }],
  );
  const view = matchView(match, roundsOf(players));
  const names = new Map(
    players.map((p) => [p.userId, p.displayName ?? p.username]),
  );
  const done = save.wasPending && list.every((m) => m.status !== "pending");
  const message = silentAtNight(
    buildResultMessage({
      kind: save.kind,
      match: {
        round: view.round,
        homeUserId: match.homeUserId,
        awayUserId: match.awayUserId,
        status: match.status,
        gamesHome: match.gamesHome,
        gamesAway: match.gamesAway,
      },
      names,
      standings: standings(seated, list),
      done,
      link: `${baseUrl}/d/${draft.id}/matches`,
    }),
    recipients.map((r) => r.timeZone),
    now,
  );
  logSendFailure("match result notice", await sender.send(message));
}
