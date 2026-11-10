// Match reminders (M10-T36; D-094, A-077, DEV-022; design: Integrazione
// Discord > Messaggi nel canale; D-044, D-045).
//
// Tuesday and Saturday, 18:00-18:59 in Europe/Rome, on the hourly cron: one
// message per done draft with stored pending matches, in its group's working
// channel. Matches are only read, never created (no ensureMatches). A draft
// is claimed for the Rome date before the send (conditional UPDATE ...
// RETURNING on drafts.match_reminder_on), so a repeated or concurrent run
// sends once; a failed send gives the previous value back (D-045), so the
// draft is tried again at the next reminder day (the hourly cron fires once
// at hour 18). Drafts left out by the cap go first then: candidates are
// ordered by match_reminder_on, never reminded first.
//
// D1 budget: one read batch, then one claim per draft and one restore per
// failed send. Sends are capped by MAX_MATCH_REMINDER_MESSAGES_PER_RUN.
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { errorName } from "../background";
import {
  MAX_MATCH_REMINDER_MESSAGES_PER_RUN,
  readAppBaseUrl,
  readWebhookKey,
} from "../config";
import {
  logSendFailure,
  openGroupChannel,
  type ChannelSender,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import { draftPlayers, drafts, groups, matches, users } from "../db/schema";
import type { ExternalFetch } from "../externals";
import { pairKey, roundsOf } from "../matches/store";
import { isMatchReminderTime, romeDate } from "../time-zone";
import { buildMatchReminderMessage, msgDraft } from "./messages";

export type MatchReminderDeps = {
  externalFetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep;
};

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(key(row));
    if (list === undefined) {
      map.set(key(row), [row]);
    } else {
      list.push(row);
    }
  }
  return map;
}

// Every read in one D1 batch: the done drafts of groups with a working
// channel that have pending matches, those matches, and the seated players.
async function loadCandidates(db: D1Database) {
  const orm = drizzle(db);
  const pendingDraftIds = orm
    .select({ id: matches.draftId })
    .from(matches)
    .where(eq(matches.status, "pending"));
  const candidateIds = orm
    .select({ id: drafts.id })
    .from(drafts)
    .innerJoin(groups, eq(groups.id, drafts.groupId))
    .where(
      and(
        eq(drafts.status, "done"),
        isNotNull(groups.webhookId),
        isNotNull(groups.webhookToken),
        eq(groups.webhookStatus, "ok"),
        inArray(drafts.id, pendingDraftIds),
      ),
    );
  const [draftRows, matchRows, playerRows] = await orm.batch([
    orm
      .select({
        id: drafts.id,
        name: drafts.name,
        cubeName: drafts.cubeName,
        matchReminderOn: drafts.matchReminderOn,
        // drafts.group_id, not groups.id: batch rows are mapped by column
        // name, and two "id" columns would collide.
        channel: {
          id: drafts.groupId,
          webhookId: groups.webhookId,
          webhookToken: groups.webhookToken,
          webhookStatus: groups.webhookStatus,
        },
      })
      .from(drafts)
      .innerJoin(groups, eq(groups.id, drafts.groupId))
      .where(inArray(drafts.id, candidateIds))
      .orderBy(sql`${drafts.matchReminderOn} ASC NULLS FIRST`, asc(drafts.id)),
    orm
      .select({
        draftId: matches.draftId,
        homeUserId: matches.homeUserId,
        awayUserId: matches.awayUserId,
      })
      .from(matches)
      .where(
        and(
          eq(matches.status, "pending"),
          inArray(matches.draftId, candidateIds),
        ),
      ),
    orm
      .select({
        draftId: draftPlayers.draftId,
        userId: draftPlayers.userId,
        seatNo: draftPlayers.seatNo,
        discordId: users.discordId,
      })
      .from(draftPlayers)
      .innerJoin(users, eq(users.id, draftPlayers.userId))
      .where(inArray(draftPlayers.draftId, candidateIds)),
  ]);
  return { draftRows, matchRows, playerRows };
}

// Takes the draft for `today`; false when another run already did.
async function claim(
  db: D1Database,
  draftId: string,
  today: string,
): Promise<boolean> {
  const orm = drizzle(db);
  const rows = await orm
    .update(drafts)
    .set({ matchReminderOn: today })
    .where(
      and(
        eq(drafts.id, draftId),
        or(isNull(drafts.matchReminderOn), ne(drafts.matchReminderOn, today)),
      ),
    )
    .returning({ id: drafts.id });
  return rows.length > 0;
}

async function release(
  db: D1Database,
  draftId: string,
  today: string,
  previous: string | null,
): Promise<void> {
  await drizzle(db)
    .update(drafts)
    .set({ matchReminderOn: previous })
    .where(and(eq(drafts.id, draftId), eq(drafts.matchReminderOn, today)));
}

// Runs the match reminders at `now` (epoch ms, the cron's scheduledTime).
// Errors of one draft are logged and do not stop the others.
export async function runMatchReminders(
  env: Env,
  deps: MatchReminderDeps,
  now: number,
): Promise<void> {
  if (!isMatchReminderTime(now)) {
    return;
  }
  const baseUrl = readAppBaseUrl(env);
  const rawKey = readWebhookKey(env);
  if (baseUrl === undefined || rawKey === undefined) {
    console.error("match reminders skipped: Discord settings missing");
    return;
  }
  const today = romeDate(now);
  const { draftRows, matchRows, playerRows } = await loadCandidates(env.DB);
  const matchesOf = groupBy(matchRows, (row) => row.draftId);
  const playersOf = groupBy(playerRows, (row) => row.draftId);
  const context = { db: env.DB, fetch: deps.externalFetch, sleep: deps.sleep };
  // One sender per group: after a 404 the other drafts of the group send
  // nothing in this run.
  const senders = new Map<string, ChannelSender | undefined>();
  const todo = draftRows.filter((draft) => draft.matchReminderOn !== today);
  for (const draft of todo.slice(0, MAX_MATCH_REMINDER_MESSAGES_PER_RUN)) {
    let claimed = false;
    try {
      const players = playersOf.get(draft.id) ?? [];
      const discordOf = new Map(players.map((p) => [p.userId, p.discordId]));
      const rounds = roundsOf(players);
      const lines = (matchesOf.get(draft.id) ?? []).flatMap((m) => {
        const position = rounds.get(pairKey(m.homeUserId, m.awayUserId));
        const home = discordOf.get(m.homeUserId);
        const away = discordOf.get(m.awayUserId);
        return position === undefined ||
          home === undefined ||
          away === undefined
          ? []
          : [{ ...position, homeDiscordId: home, awayDiscordId: away }];
      });
      if (lines.length === 0) {
        continue;
      }
      lines.sort((a, b) => a.order - b.order);
      const groupId = draft.channel.id;
      if (!senders.has(groupId)) {
        senders.set(
          groupId,
          await openGroupChannel(context, rawKey, draft.channel),
        );
      }
      const sender = senders.get(groupId);
      if (sender === undefined) {
        continue;
      }
      if (!(await claim(env.DB, draft.id, today))) {
        continue;
      }
      claimed = true;
      const sent = await sender.send(
        buildMatchReminderMessage(
          msgDraft(draft, baseUrl),
          lines.map((l) => ({
            round: l.round,
            homeDiscordId: l.homeDiscordId,
            awayDiscordId: l.awayDiscordId,
          })),
        ),
      );
      if (sent.outcome !== "sent") {
        logSendFailure("match reminder", sent);
        await release(env.DB, draft.id, today, draft.matchReminderOn);
      }
    } catch (err) {
      console.error(`match reminder failed: ${errorName(err)}`);
      if (claimed) {
        await release(env.DB, draft.id, today, draft.matchReminderOn).catch(
          () => undefined,
        );
      }
    }
  }
  if (todo.length > MAX_MATCH_REMINDER_MESSAGES_PER_RUN) {
    console.warn(
      `match reminders: ${String(todo.length - MAX_MATCH_REMINDER_MESSAGES_PER_RUN)} drafts left for the next reminder day`,
    );
  }
}
