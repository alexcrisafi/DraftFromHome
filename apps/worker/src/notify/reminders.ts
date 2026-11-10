// Reminders from the hourly cron (M5-T3; design: Integrazione Discord >
// Promemoria e fascia notturna; D-044, D-045, A-027).
//
// For every running draft whose group has a working channel: replay the log;
// a seat with a pack in hand is due when it has waited REMINDER_AFTER_MS since
// the latest of its head pack's arrival, its last reminder and its own last
// pick in this draft (A-027), and it is not night (00:00–07:59) in the
// player's time zone. One message per draft with
// every due seat; last_reminder_at is written only after a successful send,
// so a failed send is tried again at the next run (D-045).
//
// D1 work is bounded for the free plan (50 queries per invocation): every
// read is in one batch, which counts as one query (the last pick of each
// seat comes from the pick log the replay already loads); then one update per sent
// message and one per 404. Sends are capped by MAX_REMINDER_MESSAGES_PER_RUN
// (also bounded by the 50 subrequests). The replays use CPU (10 ms per cron
// on the free plan): fine for a few drafts of friends; many concurrent
// drafts would need a paid plan or a cap on drafts per run.
import { replay, type DraftState, type PickRecord } from "@mtg-draft/engine";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { errorName } from "../background";
import {
  MAX_REMINDER_MESSAGES_PER_RUN,
  readAppBaseUrl,
  readWebhookKey,
  REMINDER_AFTER_MS,
} from "../config";
import {
  logSendFailure,
  openGroupChannel,
  type ChannelSender,
} from "../discord/channel-sender";
import type { Sleep } from "../discord/webhook-client";
import {
  cubeCards,
  draftPlayers,
  drafts,
  groups,
  picks,
  users,
} from "../db/schema";
import type { ExternalFetch } from "../externals";
import type { GroupChannel } from "../groups/store";
import { isNightHour } from "../time-zone";
import { buildReminderMessage, msgDraft } from "./messages";

export type ReminderDeps = {
  externalFetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep;
};

// A seat of a running draft, with what the reminder needs.
export type ReminderSeat = {
  seatNo: number;
  discordId: string;
  timeZone: string;
  lastReminderAt: number | null;
  // The pack the seat opened and when (D-059); null when none is open.
  openPickNo: number | null;
  openedAt: number | null;
  // When the seat last picked in this draft; null if it never picked.
  lastPickAt: number | null;
};

// When a seat's wait starts: the latest of its head pack's arrival, its last
// reminder and its own last pick (A-027). Pure.
export function waitStartOf(headArrivedAt: number, seat: ReminderSeat) {
  return Math.max(
    headArrivedAt,
    seat.lastReminderAt ?? 0,
    seat.lastPickAt ?? 0,
  );
}

// The due seats of a draft at `now`, in seat order, with the start of their
// wait. Pure.
export function dueSeats(
  state: DraftState,
  seats: readonly ReminderSeat[],
  now: number,
): { seat: ReminderSeat; waitStart: number }[] {
  return seats.flatMap((seat) => {
    const head = state.seats[seat.seatNo]?.queue[0];
    if (head === undefined) {
      return [];
    }
    // An open head pack has its own timer and the autopick cron (D-059,
    // A-060): no reminder, even if the timer already ran out.
    const seatPickNo = (state.seats[seat.seatNo]?.decisions ?? 0) + 1;
    if (seat.openedAt !== null && seat.openPickNo === seatPickNo) {
      return [];
    }
    const waitStart = waitStartOf(head.arrivedAt, seat);
    if (
      now - waitStart < REMINDER_AFTER_MS ||
      isNightHour(seat.timeZone, now)
    ) {
      return [];
    }
    return [{ seat, waitStart }];
  });
}

type RunningDraft = {
  id: string;
  cubeName: string | null;
  name: string | null;
  players: number;
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
  seed: string | null;
  startedAt: number | null;
  channel: GroupChannel;
};

type DueDraft = {
  draft: RunningDraft;
  seats: ReminderSeat[];
  // The oldest wait start of its due seats (same effective wait as
  // dueSeats, A-027): the longest waiting drafts go first.
  oldestWait: number;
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

// Every read of the run in one D1 batch: the running drafts of groups with a
// working channel, their seats, found cards and pick logs.
async function loadRunningDrafts(db: D1Database) {
  const orm = drizzle(db);
  const remindable = and(
    eq(drafts.status, "running"),
    isNotNull(groups.webhookId),
    isNotNull(groups.webhookToken),
    eq(groups.webhookStatus, "ok"),
  );
  const remindableIds = orm
    .select({ id: drafts.id })
    .from(drafts)
    .innerJoin(groups, eq(groups.id, drafts.groupId))
    .where(remindable);
  const [draftRows, seatRows, cardRows, pickRows] = await orm.batch([
    orm
      .select({
        id: drafts.id,
        cubeName: drafts.cubeName,
        name: drafts.name,
        players: drafts.players,
        packsPerPlayer: drafts.packsPerPlayer,
        packSize: drafts.packSize,
        picksPerPass: drafts.picksPerPass,
        seed: drafts.seed,
        startedAt: drafts.startedAt,
        // drafts.group_id, not groups.id: in a D1 batch the rows are
        // mapped by column name, and two "id" columns would collide.
        channel: {
          id: drafts.groupId,
          webhookId: groups.webhookId,
          webhookToken: groups.webhookToken,
          webhookStatus: groups.webhookStatus,
        },
      })
      .from(drafts)
      .innerJoin(groups, eq(groups.id, drafts.groupId))
      .where(remindable)
      .orderBy(asc(drafts.startedAt), asc(drafts.id)),
    orm
      .select({
        draftId: draftPlayers.draftId,
        seatNo: draftPlayers.seatNo,
        discordId: users.discordId,
        timeZone: users.timezone,
        lastReminderAt: draftPlayers.lastReminderAt,
        openPickNo: draftPlayers.openPickNo,
        openedAt: draftPlayers.openedAt,
      })
      .from(draftPlayers)
      .innerJoin(users, eq(users.id, draftPlayers.userId))
      .where(
        and(
          inArray(draftPlayers.draftId, remindableIds),
          isNotNull(draftPlayers.seatNo),
        ),
      )
      .orderBy(asc(draftPlayers.seatNo)),
    orm
      .select({ draftId: cubeCards.draftId, cardIdx: cubeCards.cardIdx })
      .from(cubeCards)
      .where(
        and(
          inArray(cubeCards.draftId, remindableIds),
          isNotNull(cubeCards.imageUrl),
        ),
      )
      .orderBy(asc(cubeCards.cardIdx)),
    orm
      .select({
        draftId: picks.draftId,
        seatNo: picks.seatNo,
        seatPickNo: picks.seatPickNo,
        slot: picks.slot,
        round: picks.round,
        packOriginSeat: picks.packOriginSeat,
        pickNo: picks.pickNo,
        cardIdx: picks.cardIdx,
        createdAt: picks.createdAt,
      })
      .from(picks)
      .where(inArray(picks.draftId, remindableIds))
      .orderBy(asc(picks.id)),
  ]);
  return { draftRows, seatRows, cardRows, pickRows };
}

// The running drafts with at least one due seat, longest wait first.
async function findDueDrafts(db: D1Database, now: number) {
  const { draftRows, seatRows, cardRows, pickRows } =
    await loadRunningDrafts(db);
  const seatsOf = groupBy(seatRows, (row) => row.draftId);
  const cardsOf = groupBy(cardRows, (row) => row.draftId);
  const picksOf = groupBy(pickRows, (row) => row.draftId);
  const due: DueDraft[] = [];
  for (const draft of draftRows) {
    if (draft.seed === null || draft.startedAt === null) {
      console.error("reminders: running draft without seed or start time");
      continue;
    }
    const log: PickRecord[] = (picksOf.get(draft.id) ?? []).map((row) => ({
      seatNo: row.seatNo,
      seatPickNo: row.seatPickNo,
      slot: row.slot,
      round: row.round,
      packOriginSeat: row.packOriginSeat,
      pickNo: row.pickNo,
      cardIdx: row.cardIdx,
      createdAt: row.createdAt,
    }));
    const state = replay({
      config: {
        players: draft.players,
        packsPerPlayer: draft.packsPerPlayer,
        packSize: draft.packSize,
        picksPerPass: draft.picksPerPass,
      },
      cardIdxs: (cardsOf.get(draft.id) ?? []).map((row) => row.cardIdx),
      seed: draft.seed,
      startedAt: draft.startedAt,
      picks: log,
    });
    if (!state.ok) {
      console.error(`reminders: engine error ${state.error.code}`);
      continue;
    }
    // Each seat's own last pick; the log is in id order, but max is safer.
    const lastPickOf = new Map<number, number>();
    for (const pick of log) {
      const previous = lastPickOf.get(pick.seatNo);
      if (previous === undefined || pick.createdAt > previous) {
        lastPickOf.set(pick.seatNo, pick.createdAt);
      }
    }
    const seats = (seatsOf.get(draft.id) ?? []).flatMap((row) =>
      row.seatNo === null
        ? []
        : [
            {
              ...row,
              seatNo: row.seatNo,
              lastPickAt: lastPickOf.get(row.seatNo) ?? null,
            },
          ],
    );
    const chosen = dueSeats(state.value, seats, now);
    if (chosen.length > 0) {
      due.push({
        draft,
        seats: chosen.map((c) => c.seat),
        oldestWait: Math.min(...chosen.map((c) => c.waitStart)),
      });
    }
  }
  return due.sort((a, b) => a.oldestWait - b.oldestWait);
}

// Runs the reminders at `now` (epoch ms, the cron's scheduledTime). Errors of
// one draft are logged and do not stop the others.
export async function runReminders(
  env: Env,
  deps: ReminderDeps,
  now: number,
): Promise<void> {
  const baseUrl = readAppBaseUrl(env);
  const rawKey = readWebhookKey(env);
  if (baseUrl === undefined || rawKey === undefined) {
    console.error("reminders skipped: Discord settings missing");
    return;
  }
  const due = await findDueDrafts(env.DB, now);
  const context = { db: env.DB, fetch: deps.externalFetch, sleep: deps.sleep };
  // One sender per group: after a 404 the other drafts of the group send
  // nothing in this run.
  const senders = new Map<string, ChannelSender | undefined>();
  const orm = drizzle(env.DB);
  for (const { draft, seats } of due.slice(0, MAX_REMINDER_MESSAGES_PER_RUN)) {
    try {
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
      const sent = await sender.send(
        buildReminderMessage(
          msgDraft(draft, baseUrl),
          seats.map((seat) => seat.discordId),
        ),
      );
      if (sent.outcome !== "sent") {
        logSendFailure("reminder", sent);
        continue;
      }
      await orm
        .update(draftPlayers)
        .set({ lastReminderAt: now })
        .where(
          and(
            eq(draftPlayers.draftId, draft.id),
            inArray(
              draftPlayers.seatNo,
              seats.map((seat) => seat.seatNo),
            ),
          ),
        );
    } catch (err) {
      console.error(`reminder failed: ${errorName(err)}`);
    }
  }
  if (due.length > MAX_REMINDER_MESSAGES_PER_RUN) {
    console.warn(
      `reminders: ${String(due.length - MAX_REMINDER_MESSAGES_PER_RUN)} drafts left for the next run`,
    );
  }
}
