import type { DraftConfig } from "@mtg-draft/engine";
import { FAKE_CHANNEL_ID, FAKE_GUILD_ID, discordFake } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import type { ExternalFetch } from "../src/externals";
import { apiRequest, callApp } from "./helpers/auth";
import {
  captureLogs,
  discordIdOf,
  discordRecorder,
  expectChannelMessage,
  fakeWebhookToken,
  linkChannel,
  messagesFor,
  newMessagesSince,
  newWebhookId,
  webhookIdOf,
  type DiscordRecorder,
  type ExecuteWebhookAnswer,
} from "./helpers/discord-channel";
import {
  HOUR,
  expectReminderText,
  groupChannelRow,
  loadRunReminders,
  seedReminderDraft,
  seedReminderGroup,
  stateOf,
  utc,
  type ReminderDraft,
  type ReminderGroup,
} from "./helpers/reminder-seed";

// Acceptance tests for M5-T4: errors of the webhook (design: Integrazione
// Discord > Rate limit; D-044).
//
// Contract (D-044 plan):
// - The webhook client used by every send (pick notices, draft start,
//   reminders) handles 429: it waits `retry_after` seconds, read from the
//   JSON body and capped at 10 s, then calls again; at most 3 retries, so at
//   most 4 calls per message. The wait goes through an injectable sleep: the
//   reminders take it as `deps.sleep(ms)`; the pick path has no injection,
//   so its test uses retry_after 0.
// - A 404 marks the group's channel `invalid` (only while groups.webhook_id
//   is still the webhook that answered 404) and is not retried. After it no
//   call goes to that webhook: not in the same cron run, not later.
//
// 429 and 404 are scripted with discordRecorder (helpers/discord-channel.ts)
// for one webhook id only; one test drives a real 404 through the Discord
// fake, after deleting the webhook with Delete Webhook with Token.

const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};
const TRI: DraftConfig = { ...DUO, players: 3 };

// 13:00 in Rome (users.timezone default): daytime for every reminder run.
const NOW = utc("2026-11-12T12:00:00Z");

const MAX_WAIT_MS = 10_000;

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

// ---- Scripted Discord answers ------------------------------------------------

function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    {
      message: "You are being rate limited.",
      retry_after: retryAfterSeconds,
      global: false,
    },
    {
      status: 429,
      headers: {
        "retry-after": String(Math.ceil(retryAfterSeconds)),
        "x-ratelimit-scope": "shared",
      },
    },
  );
}

function unknownWebhook(): Response {
  return Response.json(
    { message: "Unknown Webhook", code: 10015 },
    { status: 404 },
  );
}

// Answers the Execute Webhook calls of `webhookId` with `script(n)` for the
// n-th call (from 1); undefined passes the call to the fake. Other webhooks
// always reach the fake.
function scriptFor(
  webhookId: string,
  script: (call: number) => Response | undefined,
): ExecuteWebhookAnswer {
  let calls = 0;
  return (request) => {
    if (
      webhookIdOf({ method: request.method, url: request.url }) !== webhookId
    ) {
      return undefined;
    }
    calls += 1;
    const answer = script(calls);
    return answer === undefined ? undefined : Promise.resolve(answer);
  };
}

function callsTo(recorder: DiscordRecorder, webhookId: string): number {
  return recorder
    .executeWebhookCalls()
    .filter((request) => webhookIdOf(request) === webhookId).length;
}

// A sleep that returns at once and records the waits.
function recordingSleep(): {
  sleep: (ms: number) => Promise<void>;
  waits: number[];
} {
  const waits: number[] = [];
  return {
    waits,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
}

function recorderFetch(recorder: DiscordRecorder): ExternalFetch {
  const factory = recorder.deps.externalFetch;
  if (factory === undefined) {
    throw new Error("the recorder has no external fetch");
  }
  return factory(env);
}

async function runReminders(
  recorder: DiscordRecorder,
  now: number,
  sleep?: (ms: number) => Promise<void>,
): Promise<void> {
  const run = await loadRunReminders();
  await run(
    env,
    sleep === undefined
      ? { externalFetch: recorderFetch(recorder) }
      : { externalFetch: recorderFetch(recorder), sleep },
    now,
  );
}

// ---- Fixtures --------------------------------------------------------------------

type ReminderFixture = {
  group: ReminderGroup;
  draft: ReminderDraft;
  webhookId: string;
};

// Two players waiting 5 h at NOW, channel linked: the run sends one
// reminder.
async function dueReminder(tag: string): Promise<ReminderFixture> {
  const group = await seedReminderGroup(tag, 2);
  const draft = await seedReminderDraft(group, {
    tag: tag.replaceAll("_", ""),
    config: DUO,
    startedAt: NOW - 5 * HOUR,
  });
  const webhookId = await linkChannel(at(group.players, 0), group.groupId);
  return { group, draft, webhookId };
}

// A running draft where seats 1 and 2 have made their first decision: seat
// 0's next pick completes pick 1 of round 1 and sends «Tutti hanno scelto il
// pick 1» to every player (D-051). Real times, as the pick API stamps rows
// with the real clock.
async function pickFixture(tag: string): Promise<ReminderFixture> {
  const group = await seedReminderGroup(tag, 3);
  const startedAt = Date.now() - HOUR;
  const draft = await seedReminderDraft(group, {
    tag: tag.replaceAll("_", ""),
    config: TRI,
    startedAt,
    decisions: [
      { seatNo: 1, at: startedAt + 1000 },
      { seatNo: 2, at: startedAt + 2000 },
    ],
  });
  const webhookId = await linkChannel(at(group.players, 0), group.groupId);
  return { group, draft, webhookId };
}

// POST /picks for the next decision of `seatNo`, from the log now in D1;
// waits for the background work.
async function postPick(
  f: ReminderFixture,
  seatNo: number,
  deps: AppDeps,
): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT seat_no AS seatNo, seat_pick_no AS seatPickNo, slot, round,
       pack_origin_seat AS packOriginSeat, pick_no AS pickNo,
       card_idx AS cardIdx, created_at AS createdAt
     FROM picks WHERE draft_id = ? ORDER BY id`,
  )
    .bind(f.draft.draftId)
    .all<{
      seatNo: number;
      seatPickNo: number;
      slot: number;
      round: number;
      packOriginSeat: number;
      pickNo: number;
      cardIdx: number;
      createdAt: number;
    }>();
  const state = stateOf(f.draft, results);
  const seat = at(state.seats, seatNo);
  const pack = seat.queue[0];
  if (pack === undefined) {
    throw new Error(`seat ${String(seatNo)} has no pack`);
  }
  return callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(f.draft.draftId)}/picks`, {
      method: "POST",
      cookie: at(f.group.players, seatNo).cookie,
      json: { seatPickNo: seat.decisions + 1, cardIdxs: [pack.cards[0]] },
    }),
    deps,
  );
}

async function groupChannelView(f: ReminderFixture): Promise<{
  linked: boolean;
  status: string | null;
  guildId: string | null;
  channelId: string | null;
}> {
  const res = await callApp(
    apiRequest(`/api/groups/${encodeURIComponent(f.group.groupId)}`, {
      cookie: at(f.group.players, 0).cookie,
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    channel: {
      linked: boolean;
      status: string | null;
      guildId: string | null;
      channelId: string | null;
    };
  };
  return body.channel;
}

// See m5-t3-reminders.test.ts: the drafts of finished tests are retired, so
// a later cron run does not send for them.
afterEach(async () => {
  await env.DB.prepare(
    "UPDATE drafts SET status = 'done' WHERE status = 'running'",
  ).run();
});

// ---- 429 ---------------------------------------------------------------------------

describe("M5-T4 rate limit", () => {
  it("M5-T4-AC1: a 429 repeats the call after retry_after (from the body), and the message arrives", async () => {
    const f = await dueReminder("m5t4_ac1once");
    const before = (await messagesFor(f.webhookId)).length;
    const recorder = discordRecorder(
      scriptFor(f.webhookId, (call) =>
        call === 1 ? rateLimited(1.5) : undefined,
      ),
    );
    const { sleep, waits } = recordingSleep();

    await runReminders(recorder, NOW, sleep);

    expect(callsTo(recorder, f.webhookId), "Execute Webhook calls").toBe(2);
    expect(waits).toEqual([1500]);
    const message = only(
      await newMessagesSince(f.webhookId, before),
      "messages stored by the Discord fake",
    );
    // D-059, A-060 (M10-T9-AC21): the reminder asks to open the pack; it was
    // «promemoria: avete pacchetti in attesa …».
    expectReminderText(message.content, f.group.players.length);
    expectChannelMessage(
      message,
      f.draft.draftId,
      f.group.players.map(discordIdOf),
    );
    expect((await groupChannelRow(f.group.groupId))?.webhook_status).toBe("ok");
  });

  it("M5-T4-AC1: at most 3 retries: four 429 in a row give up after 4 calls", async () => {
    const f = await dueReminder("m5t4_ac1max");
    const before = (await messagesFor(f.webhookId)).length;
    const recorder = discordRecorder(
      scriptFor(f.webhookId, () => rateLimited(0.25)),
    );
    const { sleep, waits } = recordingSleep();

    const { logs } = await captureLogs(() =>
      runReminders(recorder, NOW, sleep),
    );

    expect(callsTo(recorder, f.webhookId), "Execute Webhook calls").toBe(4);
    expect(waits).toEqual([250, 250, 250]);
    expect(await newMessagesSince(f.webhookId, before)).toEqual([]);
    // A 429 is not a dead channel.
    expect((await groupChannelRow(f.group.groupId))?.webhook_status).toBe("ok");
    expect(
      logs.some(
        (l) =>
          (l.method === "error" || l.method === "warn") &&
          l.text.includes("429"),
      ),
      `the failure is logged with the status 429, got ${JSON.stringify(logs)}`,
    ).toBe(true);
  });

  it("M5-T4-AC1: the wait before a retry is at most 10 s", async () => {
    const f = await dueReminder("m5t4_ac1cap");
    const before = (await messagesFor(f.webhookId)).length;
    const recorder = discordRecorder(
      scriptFor(f.webhookId, (call) =>
        call === 1 ? rateLimited(60) : undefined,
      ),
    );
    const { sleep, waits } = recordingSleep();

    await runReminders(recorder, NOW, sleep);

    expect(waits).toEqual([MAX_WAIT_MS]);
    expect(callsTo(recorder, f.webhookId)).toBe(2);
    expect(await newMessagesSince(f.webhookId, before)).toHaveLength(1);
  });

  it("M5-T4-AC1: the pick notices use the same retry: a 429 on «Tutti hanno scelto il pick 1» is repeated", async () => {
    const f = await pickFixture("m5t4_ac1pick");
    const before = (await messagesFor(f.webhookId)).length;
    const recorder = discordRecorder(
      scriptFor(f.webhookId, (call) =>
        call === 1 ? rateLimited(0) : undefined,
      ),
    );

    const res = await postPick(f, 0, recorder.deps);

    expect(res.status).toBe(200);
    expect(callsTo(recorder, f.webhookId), "Execute Webhook calls").toBe(2);
    const message = only(
      await newMessagesSince(f.webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("Tutti hanno scelto il pick 1!");
    expectChannelMessage(
      message,
      f.draft.draftId,
      f.group.players.map(discordIdOf),
    );
  });
});

// ---- 404 ---------------------------------------------------------------------------

describe("M5-T4 unknown webhook", () => {
  it("M5-T4-AC2: a 404 marks the group's channel invalid, without retries, and no later call goes to the webhook", async () => {
    // Two drafts of the same group, both due in the same run.
    const f = await dueReminder("m5t4_ac2cron");
    await seedReminderDraft(f.group, {
      tag: "m5t4ac2cronb",
      config: DUO,
      startedAt: NOW - 6 * HOUR,
    });
    const recorder = discordRecorder(
      scriptFor(f.webhookId, () => unknownWebhook()),
    );
    const { sleep, waits } = recordingSleep();

    await runReminders(recorder, NOW, sleep);

    // One call: not retried, and the other draft of the group sends nothing.
    expect(callsTo(recorder, f.webhookId), "Execute Webhook calls").toBe(1);
    expect(waits).toEqual([]);
    expect(await groupChannelRow(f.group.groupId)).toEqual({
      webhook_id: f.webhookId,
      webhook_status: "invalid",
    });
    // The ids of the plan B link stay (M10-T5-AC5).
    expect(await groupChannelView(f)).toEqual({
      linked: true,
      status: "invalid",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });

    // A later run, with reminders due again: still nothing to that webhook.
    const later = discordRecorder(
      scriptFor(f.webhookId, () => unknownWebhook()),
    );
    await runReminders(later, NOW + 5 * HOUR, sleep);
    expect(callsTo(later, f.webhookId)).toBe(0);
    expect(later.discordCalls()).toEqual([]);
  });

  it("M5-T4-AC2: after a 404 on «Tutti hanno scelto il pick 1», the next picks send nothing to Discord", async () => {
    const f = await pickFixture("m5t4_ac2pick");
    const recorder = discordRecorder(
      scriptFor(f.webhookId, () => unknownWebhook()),
    );

    const first = await postPick(f, 0, recorder.deps);

    expect(first.status).toBe(200);
    expect(callsTo(recorder, f.webhookId)).toBe(1);
    expect((await groupChannelRow(f.group.groupId))?.webhook_status).toBe(
      "invalid",
    );

    // Seats 1, 2 and 0 make their second decision: seat 0's completes pick
    // 2, a notice which must not reach the dead webhook.
    const after = discordRecorder();
    for (const seatNo of [1, 2, 0]) {
      const next = await postPick(f, seatNo, after.deps);
      expect(next.status, `pick of seat ${String(seatNo)}`).toBe(200);
    }
    const { results } = await env.DB.prepare(
      "SELECT seat_no, COUNT(*) AS n FROM picks WHERE draft_id = ? GROUP BY seat_no ORDER BY seat_no",
    )
      .bind(f.draft.draftId)
      .all<{ seat_no: number; n: number }>();
    expect(results.map((r) => r.n)).toEqual([2, 2, 2]);
    expect(after.discordCalls()).toEqual([]);
  });

  it("M5-T4-AC2: a webhook deleted on Discord (real 404 from the fake) marks the channel invalid", async () => {
    const f = await dueReminder("m5t4_ac2fake");
    const before = (await messagesFor(f.webhookId)).length;
    // Delete Webhook with Token on the fake: afterwards Discord answers 404
    // Unknown Webhook for it.
    const deleted = await discordFake.fetch(
      new Request(
        `https://discord.com/api/v10/webhooks/${f.webhookId}/${fakeWebhookToken(f.webhookId)}`,
        { method: "DELETE" },
      ),
    );
    expect(deleted.status).toBe(204);
    const recorder = discordRecorder();

    await runReminders(recorder, NOW);

    expect(callsTo(recorder, f.webhookId)).toBe(1);
    expect(await newMessagesSince(f.webhookId, before)).toEqual([]);
    expect((await groupChannelRow(f.group.groupId))?.webhook_status).toBe(
      "invalid",
    );
  });

  it("M5-T4-AC2: a 404 from a webhook the group has meanwhile replaced leaves the new channel ok", async () => {
    const f = await dueReminder("m5t4_ac2relink");
    const replacement = newWebhookId();
    // While the message is in flight a member links a new channel; then the
    // old webhook answers 404.
    const relinking = discordRecorder((request) => {
      if (
        webhookIdOf({ method: request.method, url: request.url }) !==
        f.webhookId
      ) {
        return undefined;
      }
      return env.DB.prepare(
        "UPDATE groups SET webhook_id = ?, webhook_status = 'ok' WHERE id = ?",
      )
        .bind(replacement, f.group.groupId)
        .run()
        .then(() => unknownWebhook());
    });

    await runReminders(relinking, NOW);

    expect(callsTo(relinking, f.webhookId)).toBe(1);
    expect(await groupChannelRow(f.group.groupId)).toEqual({
      webhook_id: replacement,
      webhook_status: "ok",
    });
  });
});
