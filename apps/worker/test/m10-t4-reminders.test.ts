import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { createExternalFetch } from "../src/externals";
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
  expectReminderText,
  lastReminders,
  loadRunReminders,
  localHourIn,
  seedReminderDraft,
  seedReminderGroup,
  stateOf,
  utc,
  type ReminderGroup,
} from "./helpers/reminder-seed";

// Acceptance tests for M10-T4-AC10: with the waves of D-051 the reminders
// stay the only personal messages, and they mention only the laggards
// (design: Integrazione Discord > Promemoria e fascia notturna; A-001,
// A-027).
//
// Contract (unchanged from M5-T3, see helpers/reminder-seed.ts):
// runReminders(env, { externalFetch }, now) sends one message per draft
// mentioning the seats that hold a pack and have waited at least 4 h since
// the latest of the pack's arrival, their last reminder and their own last
// pick (A-027). A seat with an empty queue (it waits for the neighbour) is
// never mentioned; a seat at 00:00–07:59 local is skipped until 08:00.
//
// `now` is always injected.

/** 4 players, 1 pack of 5 cards, pick 1. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};
const TRI: DraftConfig = { ...QUAD, players: 3 };

const ROME = "Europe/Rome";
const LOS_ANGELES = "America/Los_Angeles";

// 13:00 in Rome, 04:00 in Los Angeles.
const NOW = utc("2026-11-12T12:00:00Z");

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

async function runAndRead(
  webhookId: string,
  now: number,
): Promise<StoredMessage[]> {
  const runReminders = await loadRunReminders();
  const before = (await messagesFor(webhookId)).length;
  await runReminders(env, { externalFetch: createExternalFetch(env) }, now);
  return newMessagesSince(webhookId, before);
}

// The cron runs over every running draft of the file's D1: drafts of the
// tests already finished are retired.
afterEach(async () => {
  await env.DB.prepare(
    "UPDATE drafts SET status = 'done' WHERE status = 'running'",
  ).run();
});

describe("M10-T4 reminders for the laggards only", () => {
  it("M10-T4-AC10: only seats with a pack in hand for 4 h are mentioned; never who waits for the neighbour, never at night", async () => {
    expect(localHourIn(ROME, NOW)).toBe(13);
    expect(localHourIn(LOS_ANGELES, NOW)).toBe(4);
    const startedAt = NOW - 10 * HOUR;
    const group = await seedReminderGroup("m10t4_ac10", 4, [
      ROME,
      ROME,
      ROME,
      LOS_ANGELES,
    ]);
    // Round 1 passes to seat + 1. Seat 1 plays its own pack early (to seat
    // 2); seat 0 plays at NOW − 2 h (to seat 1).
    const draft = await seedReminderDraft(group, {
      tag: "m10t4ac10",
      config: QUAD,
      startedAt,
      decisions: [
        { seatNo: 1, at: startedAt + HOUR },
        { seatNo: 0, at: NOW - 2 * HOUR },
      ],
    });
    const state = stateOf(draft, draft.log);
    // Seat 0: empty queue, it waits for seat 3.
    expect(at(state.seats, 0).queue).toHaveLength(0);
    // Seat 1: a pack since NOW − 2 h.
    expect(at(state.seats, 1).queue.map((p) => p.arrivedAt)).toEqual([
      NOW - 2 * HOUR,
    ]);
    // Seat 2: its own pack since the start (10 h), and seat 1's.
    expect(at(at(state.seats, 2).queue, 0).arrivedAt).toBe(startedAt);
    // Seat 3: its own pack since the start, but it is 04:00 in Los Angeles.
    expect(at(at(state.seats, 3).queue, 0).arrivedAt).toBe(startedAt);
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const first = only(await runAndRead(webhookId, NOW), "run at NOW");
    // D-059, A-060 (M10-T9-AC21): the reminder asks to open the pack; it was
    // «promemoria: avete pacchetti in attesa …».
    expectReminderText(first.content, 1);
    expectChannelMessage(first, draft.draftId, idsOf(group, [2]));
    expect(await lastReminders(draft.draftId)).toEqual([null, null, NOW, null]);

    // 08:00 in Los Angeles: seat 3 is taken. Seat 1 has now waited 6 h, seat
    // 2 4 h since its reminder. Seat 0 still waits for the neighbour.
    const morning = NOW + 4 * HOUR;
    expect(localHourIn(LOS_ANGELES, morning)).toBe(8);
    const second = only(await runAndRead(webhookId, morning), "run at 08:00");
    expectChannelMessage(second, draft.draftId, idsOf(group, [1, 2, 3]));
    expect(second.content).not.toContain(discordIdOf(at(group.players, 0)));
  });

  it("M10-T4-AC10: a seat that has just picked is not a laggard, even with an older pack in its queue (A-027)", async () => {
    const startedAt = NOW - 10 * HOUR;
    const group = await seedReminderGroup("m10t4_ac10recent", 3);
    // Seat 1 passes its pack to seat 2 early; seat 2 plays its own pack an
    // hour ago and still holds seat 1's, queued since startedAt + 1 h.
    const draft = await seedReminderDraft(group, {
      tag: "m10t4ac10recent",
      config: TRI,
      startedAt,
      decisions: [
        { seatNo: 1, at: startedAt + HOUR },
        { seatNo: 2, at: NOW - HOUR },
      ],
    });
    const state = stateOf(draft, draft.log);
    expect(at(state.seats, 1).queue).toHaveLength(0);
    expect(at(at(state.seats, 2).queue, 0).arrivedAt).toBe(startedAt + HOUR);
    expect(at(at(state.seats, 0).queue, 0).arrivedAt).toBe(startedAt);
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    const message = only(await runAndRead(webhookId, NOW), "run at NOW");
    // Seat 0 has held its pack for 10 h; seat 2 picked 1 h ago; seat 1 has
    // nothing in hand.
    expectChannelMessage(message, draft.draftId, idsOf(group, [0]));
  });

  it("M10-T4-AC10: a draft where every seat with a pack is recent or at night sends no reminder", async () => {
    const startedAt = NOW - 10 * HOUR;
    const group = await seedReminderGroup("m10t4_ac10none", 3, [
      ROME,
      ROME,
      LOS_ANGELES,
    ]);
    // Seat 0 picks at NOW − 1 h and passes to seat 1, which already played
    // its own pack: seat 1's pack is 1 h old. Seat 2 (Los Angeles, 04:00)
    // holds packs since the start. Seat 0 has nothing in hand.
    const draft = await seedReminderDraft(group, {
      tag: "m10t4ac10none",
      config: TRI,
      startedAt,
      decisions: [
        { seatNo: 1, at: startedAt + HOUR },
        { seatNo: 0, at: NOW - HOUR },
      ],
    });
    const state = stateOf(draft, draft.log);
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(at(state.seats, 1).queue.map((p) => p.arrivedAt)).toEqual([
      NOW - HOUR,
    ]);
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    expect(await runAndRead(webhookId, NOW)).toEqual([]);
    expect(await lastReminders(draft.draftId)).toEqual([null, null, null]);
  });
});
