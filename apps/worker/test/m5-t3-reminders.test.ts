import type { DraftConfig } from "@mtg-draft/engine";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { createExternalFetch } from "../src/externals";
import worker from "../src/index";
import {
  discordIdOf,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  HOUR,
  MINUTE,
  expectReminderText,
  lastReminders,
  loadRunReminders,
  localHourIn,
  seedReminderDraft,
  seedReminderGroup,
  setLastReminder,
  stateOf,
  utc,
  type ReminderDeps,
  type ReminderGroup,
} from "./helpers/reminder-seed";

// Acceptance tests for M5-T3: reminders from the hourly cron (design:
// Integrazione Discord > Promemoria e fascia notturna; D-044, A-001).
//
// Contract (D-044 plan, see helpers/reminder-seed.ts):
// - runReminders(env, { externalFetch, sleep? }, now) in
//   src/notify/reminders.ts; `scheduled` in the Worker entry calls it with
//   controller.scheduledTime. Cron "0 * * * *".
// - Only drafts in `running`. For every seat with a non-empty queue, the
//   wait starts at the later of the head pack's arrival (engine) and
//   draft_players.last_reminder_at. A reminder is due when the wait is at
//   least 4 h.
// - A due seat whose player is at 00:00–07:59 in users.timezone is skipped;
//   the first run at or after 08:00 local takes it.
// - One message per draft (buildReminderMessage) with the mentions of every
//   chosen seat; last_reminder_at = now for those seats.
//
// `now` is always injected: the fixed dates below are never compared with
// the real clock.

const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};
const TRI: DraftConfig = { ...DUO, players: 3 };
const QUAD: DraftConfig = { ...DUO, players: 4 };

const ROME = "Europe/Rome";
const TOKYO = "Asia/Tokyo";
const LOS_ANGELES = "America/Los_Angeles";

function fakeDeps(): ReminderDeps {
  return { externalFetch: createExternalFetch(env) };
}

async function runAt(now: number): Promise<void> {
  const runReminders = await loadRunReminders();
  await runReminders(env, fakeDeps(), now);
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at index ${String(index)}`);
  }
  return item;
}

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  return at(items, 0);
}

function idsOf(group: ReminderGroup, seats: readonly number[]): string[] {
  return seats.map((seatNo) => discordIdOf(at(group.players, seatNo)));
}

// Runs the cron at `now` and returns the new messages of the webhook.
async function runAndRead(
  webhookId: string,
  now: number,
): Promise<StoredMessage[]> {
  const before = (await messagesFor(webhookId)).length;
  await runAt(now);
  return newMessagesSince(webhookId, before);
}

function expectReminder(
  message: StoredMessage,
  draftId: string,
  discordIds: readonly string[],
): void {
  // D-059, A-060 (M10-T9-AC21): the reminder asks to open the pack; it was
  // «promemoria: avete pacchetti in attesa …».
  expectReminderText(message.content, new Set(discordIds).size);
  expectChannelMessage(message, draftId, discordIds);
}

// The cron runs over every running draft of the file's D1: drafts of the
// tests already finished are retired, so they neither receive reminders nor
// fill the fake's message store.
afterEach(async () => {
  await env.DB.prepare(
    "UPDATE drafts SET status = 'done' WHERE status = 'running'",
  ).run();
});

describe("M5-T3 four hours of waiting", () => {
  it("M5-T3-AC1: a seat waiting 3 h 59 min gets no reminder; at 4 h it gets one", async () => {
    // 13:00 in Rome: daytime.
    const now = utc("2026-11-12T12:00:00Z");
    expect(localHourIn(ROME, now)).toBe(13);
    const group = await seedReminderGroup("m5t3_ac1", 2);
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac1",
      config: DUO,
      startedAt: now - 4 * HOUR + MINUTE,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    expect(await runAndRead(webhookId, now), "after 3 h 59 min").toEqual([]);
    expect(await lastReminders(draft.draftId)).toEqual([null, null]);

    const message = only(
      await runAndRead(webhookId, now + MINUTE),
      "messages after 4 h",
    );
    expectReminder(message, draft.draftId, idsOf(group, [0, 1]));
    expect(await lastReminders(draft.draftId)).toEqual([
      now + MINUTE,
      now + MINUTE,
    ]);
  });

  it("M5-T3-AC1: the wait starts when the pack reaches the seat, and an empty queue gets nothing", async () => {
    const now = utc("2026-11-12T14:00:00Z");
    const startedAt = now - 10 * HOUR;
    const group = await seedReminderGroup("m5t3_ac1log", 3);
    // Round 1 passes to seat + 1. Seat 1 plays its own pack (its queue is
    // empty), then seat 0 passes its pack to seat 1 at now − 3 h 59 min.
    // Seat 0 has nothing left; seat 2 has held its own pack since the start.
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac1log",
      config: TRI,
      startedAt,
      decisions: [
        { seatNo: 1, at: startedAt + HOUR },
        { seatNo: 0, at: now - 4 * HOUR + MINUTE },
      ],
    });
    const state = stateOf(draft, draft.log);
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(at(state.seats, 1).queue.map((p) => p.arrivedAt)).toEqual([
      now - 4 * HOUR + MINUTE,
    ]);
    expect(at(at(state.seats, 2).queue, 0).arrivedAt).toBe(startedAt);
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const first = only(await runAndRead(webhookId, now), "first run");
    expectReminder(first, draft.draftId, idsOf(group, [2]));

    const second = only(
      await runAndRead(webhookId, now + MINUTE),
      "one minute later",
    );
    // Seat 1 has now waited 4 h; seat 2 was reminded a minute ago.
    expectReminder(second, draft.draftId, idsOf(group, [1]));
  });

  it("M5-T3-AC1: the Worker's scheduled handler sends the reminders due at controller.scheduledTime", async () => {
    // A past date: a handler that used the real clock instead of
    // scheduledTime would already see 4 h of waiting at the first run.
    const scheduledTime = utc("2026-01-15T12:00:00Z");
    const group = await seedReminderGroup("m5t3_ac1cron", 2);
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac1cron",
      config: DUO,
      startedAt: scheduledTime - 3 * HOUR,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const fire = async (time: number): Promise<StoredMessage[]> => {
      const handler = (worker as ExportedHandler<Env>).scheduled;
      expect(handler, "scheduled handler of the Worker entry").toBeTypeOf(
        "function",
      );
      const before = (await messagesFor(webhookId)).length;
      const ctx = createExecutionContext();
      await handler?.(
        createScheduledController({ scheduledTime: time, cron: "0 * * * *" }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return newMessagesSince(webhookId, before);
    };

    expect(await fire(scheduledTime), "after 3 h").toEqual([]);
    const message = only(await fire(scheduledTime + HOUR), "after 4 h");
    expectReminder(message, draft.draftId, idsOf(group, [0, 1]));
  });
});

describe("M5-T3 after a reminder", () => {
  it("M5-T3-AC2: after a reminder the next one comes only after 4 more hours", async () => {
    // 10:00 in Rome; the last run is at 14:00.
    const first = utc("2026-11-13T09:00:00Z");
    const group = await seedReminderGroup("m5t3_ac2", 2);
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac2",
      config: DUO,
      startedAt: first - 4 * HOUR,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const reminder = only(await runAndRead(webhookId, first), "first run");
    expectReminder(reminder, draft.draftId, idsOf(group, [0, 1]));
    expect(await lastReminders(draft.draftId)).toEqual([first, first]);

    for (const later of [
      first + HOUR,
      first + 2 * HOUR,
      first + 3 * HOUR,
      first + 4 * HOUR - MINUTE,
    ]) {
      expect(
        await runAndRead(webhookId, later),
        `${String((later - first) / MINUTE)} min after the reminder`,
      ).toEqual([]);
    }
    expect(await lastReminders(draft.draftId)).toEqual([first, first]);

    const next = only(
      await runAndRead(webhookId, first + 4 * HOUR),
      "4 h after the reminder",
    );
    expectReminder(next, draft.draftId, idsOf(group, [0, 1]));
    expect(await lastReminders(draft.draftId)).toEqual([
      first + 4 * HOUR,
      first + 4 * HOUR,
    ]);
  });
});

describe("M5-T3 night hours", () => {
  it("M5-T3-AC3: a player in Rome due at 02:00 local gets no reminder until the 08:00 local run", async () => {
    // Started at 22:00 in Rome (CET, UTC+1): due at 02:00 local.
    const startedAt = utc("2026-11-09T21:00:00Z");
    const due = startedAt + 4 * HOUR;
    expect(localHourIn(ROME, due)).toBe(2);
    const group = await seedReminderGroup("m5t3_ac3", 2, [ROME, ROME]);
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac3",
      config: DUO,
      startedAt,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    // Hourly runs from 02:00 to 07:00 local, and 07:59 local.
    const nightRuns = [0, 1, 2, 3, 4, 5].map((h) => due + h * HOUR);
    nightRuns.push(due + 6 * HOUR - MINUTE);
    for (const run of nightRuns) {
      expect(
        await runAndRead(webhookId, run),
        `run at ${String(localHourIn(ROME, run))}:xx in Rome`,
      ).toEqual([]);
    }
    expect(await lastReminders(draft.draftId)).toEqual([null, null]);

    const morning = due + 6 * HOUR;
    expect(localHourIn(ROME, morning)).toBe(8);
    const message = only(
      await runAndRead(webhookId, morning),
      "run at 08:00 in Rome",
    );
    expectReminder(message, draft.draftId, idsOf(group, [0, 1]));
    expect(await lastReminders(draft.draftId)).toEqual([morning, morning]);
  });

  it("M5-T3-AC4: players in different time zones each follow their own zone", async () => {
    const startedAt = utc("2026-11-10T00:00:00Z");
    const group = await seedReminderGroup("m5t3_ac4", 3, [
      ROME,
      TOKYO,
      LOS_ANGELES,
    ]);
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac4",
      config: TRI,
      startedAt,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);
    const zones = [ROME, TOKYO, LOS_ANGELES];
    const hoursAt = (time: number) => zones.map((z) => localHourIn(z, time));

    // Rome 16:00 (day), Tokyo 00:00 and Los Angeles 07:00 (night).
    const t1 = utc("2026-11-10T15:00:00Z");
    expect(hoursAt(t1)).toEqual([16, 0, 7]);
    const m1 = only(await runAndRead(webhookId, t1), "run at 15:00 UTC");
    expectReminder(m1, draft.draftId, idsOf(group, [0]));

    // Rome reminded 1 h ago, Tokyo 01:00 (night), Los Angeles 08:00 (day).
    const t2 = utc("2026-11-10T16:00:00Z");
    expect(hoursAt(t2)).toEqual([17, 1, 8]);
    const m2 = only(await runAndRead(webhookId, t2), "run at 16:00 UTC");
    expectReminder(m2, draft.draftId, idsOf(group, [2]));

    // Rome 00:00 (night), Tokyo 08:00 (day, never reminded), Los Angeles
    // 15:00 (reminded 7 h ago).
    const t3 = utc("2026-11-10T23:00:00Z");
    expect(hoursAt(t3)).toEqual([0, 8, 15]);
    const m3 = only(await runAndRead(webhookId, t3), "run at 23:00 UTC");
    expectReminder(m3, draft.draftId, idsOf(group, [1, 2]));

    expect(await lastReminders(draft.draftId)).toEqual([t1, t3, t3]);
  });
});

describe("M5-T3 one message per draft", () => {
  it("M5-T3-AC5: the cron sends one message per draft with every due mention", async () => {
    // 13:00 in Rome.
    const now = utc("2026-11-14T12:00:00Z");
    const group = await seedReminderGroup("m5t3_ac5", 4);
    const draftA = await seedReminderDraft(group, {
      tag: "m5t3ac5a",
      config: QUAD,
      startedAt: now - 10 * HOUR,
    });
    // Seat 0 never reminded, seat 1 5 h ago, seat 2 3 h ago (not due),
    // seat 3 exactly 4 h ago.
    await setLastReminder(draftA.draftId, at(group.players, 1), now - 5 * HOUR);
    await setLastReminder(draftA.draftId, at(group.players, 2), now - 3 * HOUR);
    await setLastReminder(draftA.draftId, at(group.players, 3), now - 4 * HOUR);
    const draftB = await seedReminderDraft(group, {
      tag: "m5t3ac5b",
      config: QUAD,
      startedAt: now - 6 * HOUR,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const messages = await runAndRead(webhookId, now);

    expect(messages, "one message per draft").toHaveLength(2);
    const forDraft = (draftId: string) =>
      only(
        messages.filter((m) => m.content.includes(`/d/${draftId}`)),
        `messages for draft ${draftId}`,
      );
    expectReminder(
      forDraft(draftA.draftId),
      draftA.draftId,
      idsOf(group, [0, 1, 3]),
    );
    expectReminder(
      forDraft(draftB.draftId),
      draftB.draftId,
      idsOf(group, [0, 1, 2, 3]),
    );
    expect(await lastReminders(draftA.draftId)).toEqual([
      now,
      now,
      now - 3 * HOUR,
      now,
    ]);
    expect(await lastReminders(draftB.draftId)).toEqual([now, now, now, now]);

    // The same run again has nothing left to send.
    expect(await runAndRead(webhookId, now)).toEqual([]);
  });
});

describe("M5-T3 only running drafts", () => {
  it("M5-T3-AC6: a draft that is not running gets no reminder", async () => {
    const now = utc("2026-11-15T12:00:00Z");
    const startedAt = now - 10 * HOUR;
    const group = await seedReminderGroup("m5t3_ac6", 3);
    const idle: string[] = [];
    for (const status of ["setup", "lobby", "done"] as const) {
      const draft = await seedReminderDraft(group, {
        tag: `m5t3ac6${status}`,
        config: TRI,
        startedAt,
        status,
      });
      idle.push(draft.draftId);
    }
    // A running draft of the same group: the run does send reminders.
    const running = await seedReminderDraft(group, {
      tag: "m5t3ac6running",
      config: TRI,
      startedAt,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const messages = await runAndRead(webhookId, now);

    const message = only(messages, "messages of the run");
    expectReminder(message, running.draftId, idsOf(group, [0, 1, 2]));
    for (const draftId of idle) {
      expect(message.content).not.toContain(draftId);
      expect(
        (await lastReminders(draftId)).every((value) => value === null),
        `last_reminder_at untouched for ${draftId}`,
      ).toBe(true);
    }
  });
});

describe("M5-T3 wait counted from the seat's last pick (A-027)", () => {
  // TRI, round 1 passes to seat + 1. Seat 0 plays its own pack at
  // `passedAt`, so seat 1 holds two packs: its own (since the start) and
  // seat 0's (since passedAt). Seat 1 then plays its own pack at
  // `pickedAt`: its head is now seat 0's pack, queued before that pick.
  // Seat 2 never picks and holds its own pack since the start.
  async function seedQueuedAfterPick(
    tag: string,
    startedAt: number,
    passedAt: number,
    pickedAt: number,
  ) {
    const group = await seedReminderGroup(`m5t3_${tag}`, 3);
    const draft = await seedReminderDraft(group, {
      tag: `m5t3${tag}`,
      config: TRI,
      startedAt,
      decisions: [
        { seatNo: 0, at: passedAt },
        { seatNo: 1, at: pickedAt },
      ],
    });
    const state = stateOf(draft, draft.log);
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(
      at(state.seats, 1).queue.map((p) => p.arrivedAt),
      "seat 1 head: seat 0's pack, queued before seat 1's pick",
    ).toEqual([passedAt]);
    expect(at(state.seats, 1).decisions).toBe(1);
    expect(at(at(state.seats, 2).queue, 0).arrivedAt).toBe(startedAt);
    expect(at(state.seats, 2).decisions).toBe(0);
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);
    return { group, draft, webhookId };
  }

  it("M5-T3-AC7: a seat that picked 1 h ago gets no reminder for a pack queued 5 h ago", async () => {
    // 13:00 in Rome: daytime.
    const now = utc("2026-11-16T12:00:00Z");
    expect(localHourIn(ROME, now)).toBe(13);
    const { group, draft, webhookId } = await seedQueuedAfterPick(
      "ac7recent",
      now - 10 * HOUR,
      now - 5 * HOUR,
      now - HOUR,
    );

    const message = only(await runAndRead(webhookId, now), "run at 13:00");
    // Seat 1's head pack arrived 5 h ago, but seat 1 picked 1 h ago.
    expectReminder(message, draft.draftId, idsOf(group, [2]));
    expect(await lastReminders(draft.draftId)).toEqual([null, null, now]);
  });

  it("M5-T3-AC7: a seat that picked 4 h ago is due again; at 3 h 59 min it is not", async () => {
    const pickedAt = utc("2026-11-17T09:00:00Z");
    const due = pickedAt + 4 * HOUR;
    // 13:59 and 14:00 in Rome.
    expect(localHourIn(ROME, due)).toBe(14);
    const { group, draft, webhookId } = await seedQueuedAfterPick(
      "ac7four",
      pickedAt - 10 * HOUR,
      pickedAt - HOUR,
      pickedAt,
    );

    const early = only(
      await runAndRead(webhookId, due - MINUTE),
      "3 h 59 min after seat 1's pick",
    );
    expectReminder(early, draft.draftId, idsOf(group, [2]));
    expect(await lastReminders(draft.draftId)).toEqual([
      null,
      null,
      due - MINUTE,
    ]);

    const onTime = only(
      await runAndRead(webhookId, due),
      "4 h after seat 1's pick",
    );
    // Seat 2 was reminded a minute ago.
    expectReminder(onTime, draft.draftId, idsOf(group, [1]));
    expect(await lastReminders(draft.draftId)).toEqual([
      null,
      due,
      due - MINUTE,
    ]);
  });

  it("M5-T3-AC7: a seat that never picked keeps the rule of head arrival and last reminder, whatever the other seats did", async () => {
    // 13:00 in Rome.
    const now = utc("2026-11-18T12:00:00Z");
    const startedAt = now - 10 * HOUR;
    const group = await seedReminderGroup("m5t3_ac7never", 3);
    // Seat 0 picks 30 min ago and passes its pack to seat 1. Seats 1 and 2
    // never pick: their heads are their own packs, held since the start.
    const draft = await seedReminderDraft(group, {
      tag: "m5t3ac7never",
      config: TRI,
      startedAt,
      decisions: [{ seatNo: 0, at: now - 30 * MINUTE }],
    });
    const state = stateOf(draft, draft.log);
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(at(state.seats, 1).queue.map((p) => p.arrivedAt)).toEqual([
      startedAt,
      now - 30 * MINUTE,
    ]);
    expect(at(at(state.seats, 2).queue, 0).arrivedAt).toBe(startedAt);
    // Seat 2 was reminded 3 h 59 min ago.
    await setLastReminder(
      draft.draftId,
      at(group.players, 2),
      now - 4 * HOUR + MINUTE,
    );
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    // Seat 1: due from its head's arrival, although another seat picked
    // 30 min ago. Seat 2: not yet, 3 h 59 min after its last reminder.
    const first = only(await runAndRead(webhookId, now), "run at 13:00");
    expectReminder(first, draft.draftId, idsOf(group, [1]));

    const second = only(
      await runAndRead(webhookId, now + MINUTE),
      "one minute later",
    );
    expectReminder(second, draft.draftId, idsOf(group, [2]));
    expect(await lastReminders(draft.draftId)).toEqual([
      null,
      now,
      now + MINUTE,
    ]);
  });
});
