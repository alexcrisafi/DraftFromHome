import type { DraftConfig } from "@mtg-draft/engine";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { createExternalFetch, type ExternalFetch } from "../src/externals";
import * as config from "../src/config";
import worker from "../src/index";
import { safeName } from "../src/notify/messages";
import {
  appBaseUrl,
  captureLogs,
  discordIdOf,
  discordRecorder,
  FAKE_TOKEN_PREFIX,
  linkChannel,
  mentionedIds,
  messagesFor,
  newMessagesSince,
  setWebhookStatus,
  webhookIdOf,
  type DiscordRecorder,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  ensureFixtureMatches,
  expectedPairings,
  matchRow,
  type Pairing,
} from "./helpers/match-fixture";
import { setupPoolDraft, type PoolFixture } from "./helpers/pool-fixture";

// Acceptance tests for M10-T36: match reminders on Tuesday and Saturday at
// 18:00 Europe/Rome (D-094, A-077, A-050; design: Integrazione Discord >
// Messaggi nel canale; D-044, D-045, M5-T4).
//
// Contract the implementer must meet (M10-T36 plan, /tmp/m10-t36/plan.md):
// - runMatchReminders(env, deps, now), deps = {externalFetch, sleep?} as
//   runReminders, exported by src/notify/match-reminders.ts. `now` is the
//   cron's scheduledTime: no real clock.
// - The Worker's `scheduled` runs it on the hourly cron "0 * * * *" (beside
//   runReminders), not on "*/5 * * * *".
// - Only when isMatchReminderTime(now) (Tue/Sat, hour 18 in Europe/Rome).
//   One message per done draft that has stored matches with status
//   'pending', in its group's working channel. Content (lines joined by
//   "\n"): «Partite da giocare nel draft **X**:» (X = safeName of
//   draftTitle(name, cube_name); «Partite da giocare:» with neither), one «<@home> contro <@away> (Turno N)»
//   per pending match in round then pair order (as GET /matches), then
//   «Inserite il risultato nell'app. [Partite](<APP_BASE_URL>/d/<id>/matches)».
//   allowed_mentions: parse absent or [], users = exactly the players of
//   those matches.
// - At most one message per draft per reminder day, even when run again in
//   the same hour. Nothing for a draft whose matches all have a result, a
//   draft without matches, or a group without a working channel. A webhook
//   error on one draft does not stop the others; the token is never logged.
//
// D1 and the Discord fake's messages are shared by the file (D-019): each
// fixture has its own tag, group and webhook; afterEach gives a result to
// every pending match, so a run only sees the drafts of its own test.

const PREFIX = "m10t36";
const DRAFT_NAME = "Cubo di Natale";
const CUBE_NAME = "Vintage Cube";
const HEADER = `Partite da giocare nel draft **${DRAFT_NAME}**:`;
const REMINDER_CRON = "0 * * * *";
const AUTOPICK_CRON = "*/5 * * * *";

// 4 players, 1 pack of 5: 20 cards, 6 round-robin matches in 3 rounds.
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

// 2 players, 1 pack of 5: one match. Cheap fixture for the cap test.
const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

// Rome times (winter: CET = UTC+1; summer: CEST = UTC+2).
const TUE_1800 = Date.parse("2026-11-10T17:00:00.000Z");
const TUE_1830 = Date.parse("2026-11-10T17:30:00.000Z");
const TUE_1859 = Date.parse("2026-11-10T17:59:00.000Z");
const TUE_1700 = Date.parse("2026-11-10T16:00:00.000Z");
const TUE_1900 = Date.parse("2026-11-10T18:00:00.000Z");
const MON_1800 = Date.parse("2026-11-09T17:00:00.000Z");
const WED_1800 = Date.parse("2026-11-11T17:00:00.000Z");
const SUN_1800 = Date.parse("2026-11-15T17:00:00.000Z");
const SAT_1800 = Date.parse("2026-11-14T17:00:00.000Z");
const SAT_1815 = Date.parse("2026-11-14T17:15:00.000Z");
// DST: Tue 31 Mar 2026 is CEST, 18:00 = 16:00 UTC; 17:00 UTC = 19:00.
const TUE_CEST_1800 = Date.parse("2026-03-31T16:00:00.000Z");
const TUE_CEST_1900 = Date.parse("2026-03-31T17:00:00.000Z");
const TUE_CEST_1700 = Date.parse("2026-03-31T15:00:00.000Z");

type Deps = {
  externalFetch: ExternalFetch;
  sleep?: (ms: number) => Promise<void>;
};
type RunMatchReminders = (
  env: Env,
  deps: Deps,
  now: number,
) => Promise<unknown>;

afterEach(async () => {
  await env.DB.prepare(
    `UPDATE matches SET status = 'not_played', reported_at = 0
     WHERE status = 'pending'`,
  ).run();
});

// ---- Code under test ---------------------------------------------------------

async function loadRunMatchReminders(): Promise<RunMatchReminders> {
  const mod = (await import("../src/notify/match-reminders")) as {
    runMatchReminders?: unknown;
  };
  expect(
    mod.runMatchReminders,
    "runMatchReminders exported by src/notify/match-reminders.ts",
  ).toBeTypeOf("function");
  return mod.runMatchReminders as RunMatchReminders;
}

const noSleep = () => Promise.resolve();

async function runAt(now: number, deps?: Deps): Promise<void> {
  const run = await loadRunMatchReminders();
  await run(
    env,
    deps ?? { externalFetch: createExternalFetch(env), sleep: noSleep },
    now,
  );
}

function recorderDeps(recorder: DiscordRecorder): Deps {
  const factory = recorder.deps.externalFetch;
  if (factory === undefined) {
    throw new Error("the recorder has no external fetch");
  }
  return { externalFetch: factory(env), sleep: noSleep };
}

async function fireCron(cron: string, scheduledTime: number): Promise<void> {
  const handler = (worker as ExportedHandler<Env>).scheduled;
  expect(handler, "scheduled handler of the Worker entry").toBeTypeOf(
    "function",
  );
  const ctx = createExecutionContext();
  await handler?.(createScheduledController({ scheduledTime, cron }), env, ctx);
  await waitOnExecutionContext(ctx);
}

// ---- Fixtures ----------------------------------------------------------------

type Fixture = PoolFixture & { webhookId: string | null };

// A done QUAD draft with its 6 matches pending and, by default, a channel;
// named DRAFT_NAME, cube CUBE_NAME unless given.
async function setup(
  tag: string,
  options: {
    channel?: boolean;
    matches?: boolean;
    name?: string | null;
    cubeName?: string | null;
    config?: DraftConfig;
  } = {},
): Promise<Fixture> {
  const f = await setupPoolDraft(PREFIX, tag, options.config ?? QUAD, {
    status: "done",
  });
  await env.DB.prepare("UPDATE drafts SET name = ?, cube_name = ? WHERE id = ?")
    .bind(
      options.name === undefined ? DRAFT_NAME : options.name,
      options.cubeName === undefined ? CUBE_NAME : options.cubeName,
      f.draftId,
    )
    .run();
  if (options.matches !== false) {
    await ensureFixtureMatches(f);
  }
  const webhookId =
    options.channel === false ? null : await linkChannel(f.member, f.groupId);
  return { ...f, webhookId };
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

async function giveResult(f: Fixture, p: Pairing): Promise<void> {
  const row = await matchRow(f.draftId, p.home, p.away);
  await env.DB.prepare(
    `UPDATE matches SET status = 'reported', games_home = 2, games_away = 1,
       games_draw = 0, reported_by = ?, reported_at = ? WHERE id = ?`,
  )
    .bind(p.home, Date.now(), row.id)
    .run();
}

async function finishAll(f: Fixture): Promise<void> {
  for (const p of expectedPairings(f)) {
    await giveResult(f, p);
  }
}

function discordOf(f: Fixture, userId: string): string {
  const user = f.players.find((p) => p.userId === userId);
  if (user === undefined) {
    throw new Error(`no player ${userId}`);
  }
  return discordIdOf(user);
}

function expectedContent(
  f: Fixture,
  pending: readonly Pairing[],
  header: string = HEADER,
): string {
  return [
    header,
    ...pending.map(
      (p) =>
        `<@${discordOf(f, p.home)}> contro <@${discordOf(f, p.away)}> (Turno ${String(p.round)})`,
    ),
    `Inserite il risultato nell'app. [Partite](${appBaseUrl()}/d/${f.draftId}/matches)`,
  ].join("\n");
}

function expectedUsers(f: Fixture, pending: readonly Pairing[]): string[] {
  return [
    ...new Set(
      pending.flatMap((p) => [discordOf(f, p.home), discordOf(f, p.away)]),
    ),
  ].sort();
}

function sortedUsers(message: StoredMessage): string[] {
  const users = message.allowed_mentions?.users;
  expect(Array.isArray(users), "allowed_mentions.users is a list").toBe(true);
  return [...(users as string[])].sort();
}

function expectNoParse(message: StoredMessage): void {
  const parse = message.allowed_mentions?.parse;
  expect(
    parse === undefined || (Array.isArray(parse) && parse.length === 0),
    `allowed_mentions.parse ${JSON.stringify(parse)}`,
  ).toBe(true);
}

async function countOf(f: Fixture): Promise<number> {
  return (await messagesFor(hookOf(f))).length;
}

async function newOf(f: Fixture, before: number): Promise<StoredMessage[]> {
  return newMessagesSince(hookOf(f), before);
}

// ---- AC1 ---------------------------------------------------------------------

describe("M10-T36 when the reminder goes out", () => {
  it("M10-T36-AC1: Tuesday 18:00 Rome sends one message to the group's channel", async () => {
    const f = await setup("tue");
    const before = await countOf(f);
    await runAt(TUE_1800);
    const sent = await newOf(f, before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content.startsWith(HEADER)).toBe(true);
  });

  it("M10-T36-AC1: Saturday 18:59 Rome sends the message", async () => {
    const f = await setup("sat");
    const before = await countOf(f);
    await runAt(SAT_1800 + 59 * 60_000);
    expect(await newOf(f, before)).toHaveLength(1);
  });

  it("M10-T36-AC1: 17:00 and 19:00 on Tuesday, and Monday, Wednesday, Sunday at 18:00 send nothing", async () => {
    const f = await setup("off");
    const before = await countOf(f);
    const recorder = discordRecorder();
    const deps = recorderDeps(recorder);
    for (const now of [TUE_1700, TUE_1900, MON_1800, WED_1800, SUN_1800]) {
      await runAt(now, deps);
    }
    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(await newOf(f, before)).toEqual([]);
  });

  it("M10-T36-AC1: summer time uses Rome's hour (16:00 UTC on 31 March is 18:00)", async () => {
    const f = await setup("dst");
    const before = await countOf(f);
    await runAt(TUE_CEST_1700);
    await runAt(TUE_CEST_1900);
    expect(await newOf(f, before), "17:00 and 19:00 CEST").toEqual([]);
    await runAt(TUE_CEST_1800);
    expect(await newOf(f, before), "18:00 CEST").toHaveLength(1);
  });

  it("M10-T36-AC1: the hourly cron of the Worker sends it, the 5-minute cron does not", async () => {
    const f = await setup("cron");
    const before = await countOf(f);
    await fireCron(AUTOPICK_CRON, TUE_1800);
    expect(await newOf(f, before), "*/5 * * * *").toEqual([]);
    await fireCron(REMINDER_CRON, TUE_1800);
    const sent = await newOf(f, before);
    expect(sent, "0 * * * *").toHaveLength(1);
    expect(sent[0]?.content.startsWith(HEADER)).toBe(true);
  });

  it("M10-T36-AC1: the hourly cron at another hour sends no match reminder", async () => {
    const f = await setup("cronoff");
    const before = await countOf(f);
    await fireCron(REMINDER_CRON, TUE_1900);
    await fireCron(REMINDER_CRON, MON_1800);
    expect(await newOf(f, before)).toEqual([]);
  });
});

// ---- AC2, AC3 ----------------------------------------------------------------

describe("M10-T36 text and mentions", () => {
  it("M10-T36-AC2: one line per pending match in round order, then the «Partite» link", async () => {
    const f = await setup("text");
    const pairings = expectedPairings(f);
    expect(pairings).toHaveLength(6);
    // Results for the first match of round 1 and the last match: 4 pending.
    const done = [pairings[0], pairings[5]].filter(
      (p): p is Pairing => p !== undefined,
    );
    for (const p of done) {
      await giveResult(f, p);
    }
    const pending = pairings.filter((p) => !done.includes(p));
    const before = await countOf(f);
    await runAt(TUE_1800);
    const sent = await newOf(f, before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe(expectedContent(f, pending));
  });

  it("M10-T36-AC2: a match marked not played counts as having a result", async () => {
    const f = await setup("notplayed");
    const pairings = expectedPairings(f);
    const [first, ...rest] = pairings;
    if (first === undefined) {
      throw new Error("no pairings");
    }
    const row = await matchRow(f.draftId, first.home, first.away);
    await env.DB.prepare(
      "UPDATE matches SET status = 'not_played', reported_by = ?, reported_at = ? WHERE id = ?",
    )
      .bind(first.home, Date.now(), row.id)
      .run();
    const before = await countOf(f);
    await runAt(SAT_1800);
    const sent = await newOf(f, before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe(expectedContent(f, rest));
  });

  it("M10-T36-AC2: without a draft name the cube name is used; with neither, «Partite da giocare:»", async () => {
    const cube = await setup("cubename", { name: null });
    const none = await setup("noname", { name: null, cubeName: null });
    const counts = [await countOf(cube), await countOf(none)];
    await runAt(TUE_1800);
    const [cubeSent, noneSent] = [
      await newOf(cube, counts[0] ?? 0),
      await newOf(none, counts[1] ?? 0),
    ];
    expect(cubeSent).toHaveLength(1);
    expect(cubeSent[0]?.content).toBe(
      expectedContent(
        cube,
        expectedPairings(cube),
        `Partite da giocare nel draft **${CUBE_NAME}**:`,
      ),
    );
    expect(noneSent).toHaveLength(1);
    expect(noneSent[0]?.content).toBe(
      expectedContent(none, expectedPairings(none), "Partite da giocare:"),
    );
  });

  it("M10-T36-AC3: a hostile draft name adds no mention or link", async () => {
    const hostile = "@everyone <@123456789012345678> [x](https://evil.example)";
    const f = await setup("hostile", { name: hostile });
    const before = await countOf(f);
    await runAt(TUE_1800);
    const [message, ...extra] = await newOf(f, before);
    expect(extra).toEqual([]);
    if (message === undefined) {
      throw new Error("no message");
    }
    expect(message.content).toBe(
      expectedContent(
        f,
        expectedPairings(f),
        `Partite da giocare nel draft **${safeName(hostile)}**:`,
      ),
    );
    expect(message.content).not.toContain("<@123456789012345678>");
    expect(message.content).not.toContain("@everyone");
    expect(message.content).not.toContain("[x](https://evil.example)");
    expectNoParse(message);
    expect(sortedUsers(message)).toEqual(expectedUsers(f, expectedPairings(f)));
  });

  it("M10-T36-AC3: allowed_mentions lists exactly the players of the pending matches, no parse", async () => {
    const f = await setup("mentions");
    const pairings = expectedPairings(f);
    // Leave pending only the matches without one of the players.
    const outPlayer = f.players[0]?.userId ?? "";
    for (const p of pairings) {
      if (p.home === outPlayer || p.away === outPlayer) {
        await giveResult(f, p);
      }
    }
    const pending = pairings.filter(
      (p) => p.home !== outPlayer && p.away !== outPlayer,
    );
    expect(pending.length).toBeGreaterThan(0);
    const before = await countOf(f);
    await runAt(TUE_1800);
    const [message, ...extra] = await newOf(f, before);
    expect(extra).toEqual([]);
    if (message === undefined) {
      throw new Error("no message");
    }
    const users = expectedUsers(f, pending);
    expect(users).toHaveLength(3);
    expectNoParse(message);
    expect(sortedUsers(message)).toEqual(users);
    expect([...new Set(mentionedIds(message.content))].sort()).toEqual(users);
    expect(message.content).not.toContain(`<@${discordOf(f, outPlayer)}>`);
    expect(message.content).not.toMatch(/@everyone|@here|<@&/);
    // The group owner (not a player) is not mentioned.
    expect(message.content).not.toContain(`<@${discordIdOf(f.member)}>`);
    expect(message.content.length).toBeLessThanOrEqual(2000);
  });

  it("M10-T36-AC3: the webhook token is never in the logs", async () => {
    const f = await setup("logs");
    const failing = await setup("logsfail");
    const recorder = discordRecorder((request) =>
      webhookIdOf({ method: request.method, url: request.url }) ===
      failing.webhookId
        ? Promise.resolve(new Response("boom", { status: 500 }))
        : undefined,
    );
    const stored = await env.DB.prepare(
      "SELECT webhook_token FROM groups WHERE id IN (?, ?)",
    )
      .bind(f.groupId, failing.groupId)
      .all<{ webhook_token: string }>();
    const before = await countOf(f);
    const { logs } = await captureLogs(() =>
      runAt(TUE_1800, recorderDeps(recorder)),
    );
    expect(await newOf(f, before)).toHaveLength(1);
    const text = logs.map((l) => l.text).join("\n");
    expect(text).not.toContain(FAKE_TOKEN_PREFIX);
    expect(text).not.toContain("/webhooks/");
    for (const row of stored.results) {
      expect(text).not.toContain(row.webhook_token);
    }
  });
});

// ---- AC4 ---------------------------------------------------------------------

describe("M10-T36 once per day and the drafts that get nothing", () => {
  it("M10-T36-AC4: two runs in the same hour send one message; the next reminder day sends again", async () => {
    const f = await setup("once");
    const before = await countOf(f);
    await runAt(TUE_1800);
    await runAt(TUE_1830);
    await runAt(TUE_1859);
    expect(await newOf(f, before), "Tuesday").toHaveLength(1);
    await runAt(SAT_1800);
    await runAt(SAT_1815);
    expect(await newOf(f, before), "Tuesday + Saturday").toHaveLength(2);
  });

  it("M10-T36-AC4: the hourly cron fired twice at 18:00 sends one message", async () => {
    const f = await setup("twice");
    const before = await countOf(f);
    await fireCron(REMINDER_CRON, TUE_1800);
    await fireCron(REMINDER_CRON, TUE_1800);
    expect(await newOf(f, before)).toHaveLength(1);
  });

  it("M10-T36-AC4: two concurrent runs at 18:00 send one message", async () => {
    const f = await setup("race");
    const before = await countOf(f);
    await Promise.all([runAt(TUE_1800), runAt(TUE_1800)]);
    expect(await newOf(f, before)).toHaveLength(1);
  });

  it("M10-T36-AC4: a draft whose matches all have a result gets nothing", async () => {
    const f = await setup("finished");
    await finishAll(f);
    const before = await countOf(f);
    const recorder = discordRecorder();
    await runAt(TUE_1800, recorderDeps(recorder));
    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(await newOf(f, before)).toEqual([]);
  });

  it("M10-T36-AC4: a done draft without matches gets nothing", async () => {
    const f = await setup("nomatches", { matches: false });
    const before = await countOf(f);
    const recorder = discordRecorder();
    await runAt(TUE_1800, recorderDeps(recorder));
    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(await newOf(f, before)).toEqual([]);
  });

  it("M10-T36-AC4: a group without a channel, or with an invalid one, gets nothing", async () => {
    await setup("nochannel", { channel: false });
    const invalid = await setup("invalid");
    await setWebhookStatus(invalid.groupId, "invalid");
    const before = await countOf(invalid);
    const recorder = discordRecorder();
    await runAt(TUE_1800, recorderDeps(recorder));
    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(await newOf(invalid, before)).toEqual([]);
  });

  it("M10-T36-AC4: a webhook error on one draft does not stop the others", async () => {
    const failing = await setup("errA");
    const okOne = await setup("errB");
    const okTwo = await setup("errC");
    const recorder = discordRecorder((request) =>
      webhookIdOf({ method: request.method, url: request.url }) ===
      failing.webhookId
        ? Promise.reject(new Error("network down"))
        : undefined,
    );
    const counts = [await countOf(okOne), await countOf(okTwo)];
    await captureLogs(() => runAt(TUE_1800, recorderDeps(recorder)));
    expect(
      recorder
        .executeWebhookCalls()
        .some((r) => webhookIdOf(r) === failing.webhookId),
      "the failing draft was tried",
    ).toBe(true);
    expect(await newOf(okOne, counts[0] ?? 0)).toHaveLength(1);
    expect(await newOf(okTwo, counts[1] ?? 0)).toHaveLength(1);
  });

  it("M10-T36-AC4: a 500 from Discord on one draft does not stop the others", async () => {
    const failing = await setup("e500A");
    const okOne = await setup("e500B");
    const recorder = discordRecorder((request) =>
      webhookIdOf({ method: request.method, url: request.url }) ===
      failing.webhookId
        ? Promise.resolve(new Response("boom", { status: 500 }))
        : undefined,
    );
    const before = await countOf(okOne);
    await captureLogs(() => runAt(TUE_1800, recorderDeps(recorder)));
    expect(await newOf(okOne, before)).toHaveLength(1);
  });

  it("M10-T36-AC4: more drafts than the per-run cap: one run sends exactly the cap, the next reminder day sends the left-out drafts first", async () => {
    const cap = (config as Record<string, unknown>)
      .MAX_MATCH_REMINDER_MESSAGES_PER_RUN;
    expect(
      cap,
      "MAX_MATCH_REMINDER_MESSAGES_PER_RUN exported by src/config.ts",
    ).toBeTypeOf("number");
    const max = cap as number;
    expect(Number.isInteger(max) && max >= 2, `cap ${String(max)}`).toBe(true);
    const fixtures: Fixture[] = [];
    for (let i = 0; i < max + 2; i += 1) {
      fixtures.push(await setup(`cap${String(i)}`, { config: DUO }));
    }
    // The run orders by match_reminder_on NULLS FIRST, then draft id.
    const byId = [...fixtures].sort((a, b) =>
      a.draftId < b.draftId ? -1 : a.draftId > b.draftId ? 1 : 0,
    );
    const hookOfDraft = new Map(fixtures.map((f) => [hookOf(f), f.draftId]));
    const sentDrafts = (recorder: DiscordRecorder): string[] =>
      recorder
        .executeWebhookCalls()
        .map((r) => hookOfDraft.get(webhookIdOf(r) ?? "") ?? "")
        .filter((id) => id !== "")
        .sort();

    const tuesday = discordRecorder();
    await runAt(TUE_1800, recorderDeps(tuesday));
    expect(
      tuesday.executeWebhookCalls(),
      "Execute Webhook calls of the Tuesday run",
    ).toHaveLength(max);
    const firstIds = byId.slice(0, max).map((f) => f.draftId);
    const leftOut = byId.slice(max).map((f) => f.draftId);
    expect(sentDrafts(tuesday)).toEqual([...firstIds].sort());
    for (const f of fixtures) {
      const reminders = (await messagesFor(hookOf(f))).filter((m) =>
        m.content.startsWith(HEADER),
      );
      expect(reminders, `draft ${f.tag} on Tuesday`).toHaveLength(
        leftOut.includes(f.draftId) ? 0 : 1,
      );
    }

    const saturday = discordRecorder();
    await runAt(SAT_1800, recorderDeps(saturday));
    expect(
      saturday.executeWebhookCalls(),
      "Execute Webhook calls of the Saturday run",
    ).toHaveLength(max);
    // The left-out drafts (never reminded) first, then by id among the
    // drafts reminded on Tuesday.
    expect(sentDrafts(saturday)).toEqual(
      [...leftOut, ...firstIds.slice(0, max - leftOut.length)].sort(),
    );
  }, 120_000);
});
