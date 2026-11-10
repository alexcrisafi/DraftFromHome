import {
  applyPick,
  pickTimerMs,
  type DraftConfig,
  type PickRecord,
} from "@mtg-draft/engine";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { createExternalFetch, type ExternalFetch } from "../src/externals";
import worker from "../src/index";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import { isPicksInsert, spyD1, type SqlCall } from "./helpers/d1-spy";
import {
  appBaseUrl,
  captureLogs,
  discordIdOf,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  insertGroup,
  insertPickRows,
  readPickRows,
  seedDraft,
  testCube,
  type PickRow,
} from "./helpers/draft-seed";
import { writeTimer, CLEAR_ALL_TIMERS_SQL } from "./helpers/timer-seed";
import {
  TRI,
  at,
  dbState,
  draftPath,
  expectOk,
  head,
  replayInput,
  setupPoolDraft,
  stateOf,
  type PoolFixture,
} from "./helpers/pool-fixture";
import {
  HOUR,
  MINUTE,
  expectReminderText,
  lastReminders,
  loadRunReminders,
  localHourIn,
  seedReminderDraft,
  seedReminderGroup,
  setTimeZone,
  utc,
  type ReminderDraft,
  type ReminderGroup,
} from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T9 part c: the crons and the reminders
// (M10-T9-AC18 to AC21; D-059, A-060, A-027, A-001, DEV-015).
//
// Contract (M10-T9c plan):
// - wrangler.jsonc has the crons "0 * * * *" and "*/5 * * * *" (checked in
//   Node by scripts/m10-t9-cron-config.test.ts). The Worker's `scheduled`
//   dispatches on controller.cron: "0 * * * *" runs only the reminders,
//   "*/5 * * * *" runs only the autopicks, any other value only logs. Both
//   use controller.scheduledTime as `now`.
// - runAutopicks(env, deps, now), with deps = {externalFetch, sleep?} as the
//   reminders. This test loads it from src/drafts/autopick.ts, beside
//   runAutopick (the plan does not name the module: this is the test's
//   choice). It selects the expired open timers
//   of running drafts (M10-T26, DEV-021: deadline_at <= now, written on open
//   as opened_at + one minute per card, at most 15), oldest first, LIMIT MAX_AUTOPICKS_PER_RUN
//   (4, exported by src/config.ts). Each one goes through runAutopick and,
//   when it commits, the «Tempo scaduto» message is sent and awaited in the
//   same run. A timer row whose pack is already picked gets opened_at
//   cleared, with no pick. An error on one draft does not stop the others.
// - The selection reads only a partial index of the open timers
//   (draft_players_deadline_idx, DEV-021):
//   no SCAN of draft_players, picks or cube_cards, rows_read <= 10.
// - The reminder: «Hey <@a>, devi aprire il pacchetto nel draft **X**!» (one
//   late seat) or «Hey <@a> <@b>, dovete aprire il pacchetto nel draft
//   **X**!», then the draft link; one message per draft. A seat whose head
//   pack is open with its timer running is not reminded. Timings unchanged.
//
// Time is moved by writing opened_at and by the `now` argument (or the
// scheduledTime of the controller), never by waiting. The HTTP routes use
// the real clock, so the races use now = Date.now(). D1 and the Discord
// fake's messages are shared by the whole file (D-019): every fixture has
// its own tag, and afterEach retires running drafts and clears every open
// timer, so a cron run only sees the drafts of its own test.

const PREFIX = "m10t9cr";
const AUTOPICK_CRON = "*/5 * * * *";
const REMINDER_CRON = "0 * * * *";
const TIMED_OUT = "Tempo scaduto per ";
const DRAFT_NAME = "Cubo di Natale";
const EXPIRED_AGO = 16 * MINUTE;
// Running: well inside the 5 minutes of a 5-card pack (M10-T26). The cron
// selects on deadline_at (DEV-021), so these timers are never read.
const RUNNING_AGO = 2 * MINUTE;

type AutopickDeps = {
  externalFetch: ExternalFetch;
  sleep?: (ms: number) => Promise<void>;
};

type RunAutopicks = (
  env: Env,
  deps: AutopickDeps,
  now: number,
) => Promise<unknown>;

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE drafts SET status = 'done' WHERE status = 'running'",
    ),
    env.DB.prepare(CLEAR_ALL_TIMERS_SQL),
  ]);
});

// ---- Code under test -----------------------------------------------------------

// Dynamic imports: a missing export fails each test on its own.
async function loadRunAutopicks(): Promise<RunAutopicks> {
  const mod = (await import("../src/drafts/autopick")) as {
    runAutopicks?: unknown;
  };
  expect(
    mod.runAutopicks,
    "runAutopicks exported by src/drafts/autopick.ts",
  ).toBeTypeOf("function");
  return mod.runAutopicks as RunAutopicks;
}

async function maxAutopicksPerRun(): Promise<unknown> {
  const mod = (await import("../src/config")) as {
    MAX_AUTOPICKS_PER_RUN?: unknown;
  };
  return mod.MAX_AUTOPICKS_PER_RUN;
}

function fakeDeps(): AutopickDeps {
  return { externalFetch: createExternalFetch(env) };
}

async function runAutopicksAt(now: number, testEnv: Env = env): Promise<void> {
  const runAutopicks = await loadRunAutopicks();
  await runAutopicks(testEnv, fakeDeps(), now);
}

// Fires the Worker's scheduled handler and waits for its background work.
async function fireCron(
  cron: string,
  scheduledTime: number,
  testEnv: Env = env,
): Promise<void> {
  const handler = (worker as ExportedHandler<Env>).scheduled;
  expect(handler, "scheduled handler of the Worker entry").toBeTypeOf(
    "function",
  );
  const ctx = createExecutionContext();
  await handler?.(
    createScheduledController({ scheduledTime, cron }),
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

// ---- Fixtures --------------------------------------------------------------------

type TimerFixture = PoolFixture & { webhookId: string | null };

async function setDisplayName(user: TestUser, name: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(name, user.userId)
    .run();
}

// A running TRI draft with no picks; players in a day zone, display names
// Marco, Giulia, Luca by seat; the draft named DRAFT_NAME.
async function setupTimerDraft(
  tag: string,
  options: { channel?: boolean; config?: DraftConfig } = {},
): Promise<TimerFixture> {
  const f = await setupPoolDraft(PREFIX, tag, options.config ?? TRI);
  const names = ["Marco", "Giulia", "Luca", "Sara"];
  for (const [i, player] of f.players.entries()) {
    await setTimeZone(player, zoneWithLocalHour(DAY_HOUR));
    await setDisplayName(player, names[i] ?? `Player${String(i)}`);
  }
  await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
    .bind(DRAFT_NAME, f.draftId)
    .run();
  const webhookId =
    options.channel === true ? await linkChannel(f.member, f.groupId) : null;
  return { ...f, webhookId };
}

function hookOf(f: TimerFixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

// Opens the seat's pack `seatPickNo` (default: its next decision) at
// `openedAt`, as GET /pack would.
async function openTimer(
  draftId: string,
  seatNo: number,
  seatPickNo: number,
  openedAt: number,
): Promise<void> {
  const res = await writeTimer(env.DB, draftId, seatNo, seatPickNo, openedAt);
  expect(res.meta.changes, "timer written").toBe(1);
}

async function openNext(
  f: PoolFixture,
  seatNo: number,
  openedAt: number,
): Promise<number> {
  const seatPickNo = at((await dbState(f)).seats, seatNo).decisions + 1;
  await openTimer(f.draftId, seatNo, seatPickNo, openedAt);
  return seatPickNo;
}

async function timerOf(draftId: string, seatNo: number): Promise<TimerRow> {
  const row = await env.DB.prepare(
    "SELECT open_pick_no, opened_at FROM draft_players WHERE draft_id = ? AND seat_no = ?",
  )
    .bind(draftId, seatNo)
    .first<TimerRow>();
  if (row === null) {
    throw new Error(`no seat ${String(seatNo)}`);
  }
  return row;
}

async function decisionsOf(f: PoolFixture, seatNo: number): Promise<number> {
  return at((await dbState(f)).seats, seatNo).decisions;
}

async function rowsOf(
  draftId: string,
  seatNo: number,
  seatPickNo: number,
): Promise<PickRow[]> {
  return (await readPickRows(env.DB, draftId)).filter(
    (row) => row.seat_no === seatNo && row.seat_pick_no === seatPickNo,
  );
}

function timedOut(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => m.content.startsWith(TIMED_OUT));
}

// Messages that mention someone, apart from «Tempo scaduto»: in these
// fixtures no wave of M10-T4 is due, so these are the reminders (old or new
// text).
function reminders(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter(
    (m) => !m.content.startsWith(TIMED_OUT) && /<@!?\d+>/.test(m.content),
  );
}

function link(draftId: string): string {
  return `[Apri il draft](${appBaseUrl()}/d/${draftId})`;
}

// One decision of `seatNo` on top of `log`, the first cards of its head pack.
function playOne(
  f: PoolFixture,
  log: readonly PickRecord[],
  seatNo: number,
): PickRecord[] {
  const state = stateOf(f, log);
  const outcome = expectOk(
    applyPick(
      replayInput(f, log),
      {
        seatNo,
        seatPickNo: at(state.seats, seatNo).decisions + 1,
        cardIdxs: head(state, seatNo).slice(0, f.config.picksPerPass),
      },
      f.startedAt + 1000 * (log.length + 1),
    ),
  );
  return [...log, ...outcome.rows];
}

function postPick(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/picks"), {
      method: "POST",
      cookie: user.cookie,
      json: body,
    }),
  );
}

function postAutopick(
  user: TestUser,
  draftId: string,
  seatPickNo: number,
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/autopick"), {
      method: "POST",
      cookie: user.cookie,
      json: { seatPickNo },
    }),
  );
}

// A running reminder draft (helpers/reminder-seed.ts), named DRAFT_NAME,
// players in a day zone at `now`, with a linked channel.
async function dueReminderDraft(
  tag: string,
  config: DraftConfig,
  now: number,
): Promise<{ group: ReminderGroup; draft: ReminderDraft; webhookId: string }> {
  const zone = zoneWithLocalHour(DAY_HOUR, now);
  const group = await seedReminderGroup(
    `${PREFIX}_${tag}`,
    config.players,
    Array.from({ length: config.players }, () => zone),
  );
  const draft = await seedReminderDraft(group, {
    tag: `${PREFIX}${tag}`,
    config,
    startedAt: now - 5 * HOUR,
  });
  await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
    .bind(DRAFT_NAME, draft.draftId)
    .run();
  const webhookId = await linkChannel(at(group.players, 0), group.groupId);
  return { group, draft, webhookId };
}

/** 4 players, 2 packs of 4 cards, pick 1: 32 of the 35 found cards. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 2,
  packSize: 4,
  picksPerPass: 1,
};

/** 3 players, 1 pack of 5 cards, pick 1 (the reminder drafts). */
const TRI1: DraftConfig = {
  players: 3,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

// ---- AC18: the two crons ----------------------------------------------------------

describe("M10-T9 scheduled handler", () => {
  it("M10-T9-AC18: */5 * * * * runs only the autopicks: the expired pack is autopicked and no reminder goes out", async () => {
    const now = Date.now();
    const f = await dueReminderDraft("ac18five", TRI1, now);
    // Seats 1 and 2 have waited 5 h: a reminder would be due.
    await openTimer(f.draft.draftId, 0, 1, now - EXPIRED_AGO);
    const before = (await messagesFor(f.webhookId)).length;

    await fireCron(AUTOPICK_CRON, now);

    const rows = await rowsOf(f.draft.draftId, 0, 1);
    expect(rows, "the autopick of seat 0").toHaveLength(1);
    expect(at(rows, 0).created_at).toBe(now);
    expect((await timerOf(f.draft.draftId, 0)).opened_at).toBeNull();
    const sent = await newMessagesSince(f.webhookId, before);
    expect(timedOut(sent), "«Tempo scaduto» message").toHaveLength(1);
    expect(reminders(sent), "no reminder from */5").toEqual([]);
    expect(await lastReminders(f.draft.draftId)).toEqual([null, null, null]);
  });

  it("M10-T9-AC18: 0 * * * * runs only the reminders, as before: the expired pack is not autopicked", async () => {
    const now = Date.now();
    const f = await dueReminderDraft("ac18hour", TRI1, now);
    await openTimer(f.draft.draftId, 0, 1, now - EXPIRED_AGO);
    const before = (await messagesFor(f.webhookId)).length;

    await fireCron(REMINDER_CRON, now);

    expect(await rowsOf(f.draft.draftId, 0, 1), "no autopick").toEqual([]);
    expect(await timerOf(f.draft.draftId, 0)).toEqual({
      open_pick_no: 1,
      opened_at: now - EXPIRED_AGO,
    });
    const sent = await newMessagesSince(f.webhookId, before);
    expect(timedOut(sent), "no «Tempo scaduto» from 0 *").toEqual([]);
    const reminder = reminders(sent);
    expect(reminder, "one reminder").toHaveLength(1);
    // Seats 1 and 2 waited 5 h with a closed pack.
    expect(reminder[0]?.content).toContain(
      `<@${discordIdOf(at(f.group.players, 1))}>`,
    );
    expect(reminder[0]?.content).toContain(
      `<@${discordIdOf(at(f.group.players, 2))}>`,
    );
  });

  it("M10-T9-AC18: any other cron value does no work and only logs", async () => {
    const now = Date.now();
    const f = await dueReminderDraft("ac18other", TRI1, now);
    await openTimer(f.draft.draftId, 0, 1, now - EXPIRED_AGO);
    const before = (await messagesFor(f.webhookId)).length;

    const { logs } = await captureLogs(() => fireCron("*/7 * * * *", now));

    expect(await rowsOf(f.draft.draftId, 0, 1), "no autopick").toEqual([]);
    expect((await timerOf(f.draft.draftId, 0)).opened_at).toBe(
      now - EXPIRED_AGO,
    );
    expect(await newMessagesSince(f.webhookId, before)).toEqual([]);
    expect(await lastReminders(f.draft.draftId)).toEqual([null, null, null]);
    expect(logs.length, "a log line for the unknown cron").toBeGreaterThan(0);
  });

  it("M10-T9-AC18: */5 uses controller.scheduledTime, not the real clock", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac18time");
    // A 5-card pack (5 minutes, M10-T26) opened 4 min before the real
    // clock: expired only at a scheduledTime 2 min later.
    await openTimer(f.draftId, 0, 1, now - 4 * MINUTE);

    await fireCron(AUTOPICK_CRON, now);
    expect(await decisionsOf(f, 0), "still running at now").toBe(0);

    await fireCron(AUTOPICK_CRON, now + 2 * MINUTE);
    expect(await decisionsOf(f, 0), "expired at now + 2 min").toBe(1);
    expect(at(await rowsOf(f.draftId, 0, 1), 0).created_at).toBe(
      now + 2 * MINUTE,
    );
  });
});

// ---- AC19: the autopick cron --------------------------------------------------------

describe("M10-T9 autopick cron", () => {
  it("M10-T9-AC19: MAX_AUTOPICKS_PER_RUN is 4", async () => {
    expect(await maxAutopicksPerRun()).toBe(4);
  });

  it("M10-T9-AC19: with 5 expired packs one run autopicks the 4 oldest, the next run the fifth", async () => {
    const now = Date.now();
    const a = await setupTimerDraft("ac19limita");
    const b = await setupTimerDraft("ac19limitb");
    // Oldest first: a0, b0, a1, b1, then a2.
    const order: [PoolFixture, number, number][] = [
      [a, 0, now - 60 * MINUTE],
      [b, 0, now - 50 * MINUTE],
      [a, 1, now - 40 * MINUTE],
      [b, 1, now - 30 * MINUTE],
      [a, 2, now - 20 * MINUTE],
    ];
    for (const [f, seatNo, openedAt] of order) {
      await openTimer(f.draftId, seatNo, 1, openedAt);
    }

    await runAutopicksAt(now);

    for (const [f, seatNo] of order.slice(0, 4)) {
      expect(
        await decisionsOf(f, seatNo),
        `${f.tag} seat ${String(seatNo)} after run 1`,
      ).toBe(1);
      expect((await timerOf(f.draftId, seatNo)).opened_at).toBeNull();
    }
    expect(await decisionsOf(a, 2), "the fifth waits").toBe(0);
    expect(await timerOf(a.draftId, 2)).toEqual({
      open_pick_no: 1,
      opened_at: now - 20 * MINUTE,
    });
    expect(await decisionsOf(b, 2), "never opened").toBe(0);

    await runAutopicksAt(now + 5 * MINUTE);

    expect(await decisionsOf(a, 2), "the fifth at run 2").toBe(1);
    expect((await timerOf(a.draftId, 2)).opened_at).toBeNull();
    expect(at(await rowsOf(a.draftId, 2, 1), 0).created_at).toBe(
      now + 5 * MINUTE,
    );
    // Nobody else moved: one decision each, b2 never opened.
    for (const [f, seatNo] of order.slice(0, 4)) {
      expect(await decisionsOf(f, seatNo)).toBe(1);
    }
    expect(await decisionsOf(b, 2)).toBe(0);
  });

  it("M10-T9-AC19: a running timer is not autopicked; it is at the first run after its deadline", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac19running");
    await openTimer(f.draftId, 0, 1, now - RUNNING_AGO);

    await runAutopicksAt(now);
    expect(await decisionsOf(f, 0)).toBe(0);
    expect((await timerOf(f.draftId, 0)).opened_at).toBe(now - RUNNING_AGO);

    await runAutopicksAt(now - RUNNING_AGO + pickTimerMs(TRI.packSize));
    expect(await decisionsOf(f, 0), "at the deadline").toBe(1);
  });

  it("M10-T9-AC19: an error on one draft does not stop the others", async () => {
    const now = Date.now();
    const broken = await setupTimerDraft("ac19broken");
    const good = await setupTimerDraft("ac19good");
    // A pick log the engine refuses: seat 1 at decision 2 with no decision 1.
    const bad = playOne(broken, [], 1).map((row) => ({
      ...row,
      seatPickNo: 2,
    }));
    await insertPickRows(env.DB, broken.draftId, bad);
    // The broken draft's timer is the oldest, so it is tried first.
    await openTimer(broken.draftId, 0, 1, now - 60 * MINUTE);
    await openTimer(good.draftId, 0, 1, now - 20 * MINUTE);
    const brokenRows = (await readPickRows(env.DB, broken.draftId)).length;

    const { result } = await captureLogs(async () => {
      try {
        await runAutopicksAt(now);
        return "resolved";
      } catch (err) {
        return `rejected: ${String(err)}`;
      }
    });

    expect(result, "the run does not fail").toBe("resolved");
    expect(await decisionsOf(good, 0), "the good draft is autopicked").toBe(1);
    expect((await timerOf(good.draftId, 0)).opened_at).toBeNull();
    expect(
      (await readPickRows(env.DB, broken.draftId)).length,
      "nothing written in the broken draft",
    ).toBe(brokenRows);
  });

  it("M10-T9-AC19: a broken draft with 4 expired seats, all older, does not block another draft: it is autopicked within 2 runs, and the broken draft costs at most one attempt per run", async () => {
    const now = Date.now();
    const broken = await setupTimerDraft("ac19brokenfour", { config: QUAD });
    const good = await setupTimerDraft("ac19brokenfourgood");
    // A pick log the engine refuses: seat 1 at decision 2 with no decision 1.
    const bad = playOne(broken, [], 1).map((row) => ({
      ...row,
      seatPickNo: 2,
    }));
    await insertPickRows(env.DB, broken.draftId, bad);
    // Four expired seats in the broken draft, all older than the good one:
    // they alone fill a LIMIT of MAX_AUTOPICKS_PER_RUN (4).
    for (const [seatNo, ago] of [
      [0, 60],
      [1, 55],
      [2, 50],
      [3, 45],
    ] as const) {
      await openTimer(broken.draftId, seatNo, 1, now - ago * MINUTE);
    }
    await openTimer(good.draftId, 0, 1, now - 20 * MINUTE);
    const brokenRows = (await readPickRows(env.DB, broken.draftId)).length;

    // An attempt on a draft loads its pick log: reads of `picks` bound to
    // the broken draft's id count the attempts of a run.
    const attemptsOn = (calls: readonly SqlCall[], draftId: string) =>
      calls.filter(
        (c) =>
          isSelect(c.sql) &&
          /\bpicks\b/.test(c.sql) &&
          c.params.includes(draftId),
      ).length;

    const attempts: number[] = [];
    for (const runAt of [now, now + 5 * MINUTE]) {
      const spy = spyD1(env.DB);
      const { result } = await captureLogs(async () => {
        try {
          await runAutopicksAt(runAt, { ...env, DB: spy.db });
          return "resolved";
        } catch (err) {
          return `rejected: ${String(err)}`;
        }
      });
      expect(result, "the run does not fail").toBe("resolved");
      attempts.push(attemptsOn(spy.calls, broken.draftId));
    }

    expect(
      await decisionsOf(good, 0),
      "the good draft is autopicked within 2 runs",
    ).toBe(1);
    expect((await timerOf(good.draftId, 0)).opened_at).toBeNull();
    for (const [run, count] of attempts.entries()) {
      expect(
        count,
        `attempts on the broken draft in run ${String(run + 1)}`,
      ).toBeLessThanOrEqual(1);
    }
    expect(
      (await readPickRows(env.DB, broken.draftId)).length,
      "nothing written in the broken draft",
    ).toBe(brokenRows);
  });

  it("M10-T9-AC19: a timer left on a pack already picked is cleared, with no pick and no message", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac19stale", { channel: true });
    // Seat 0 picked its pack 1; the row still says pack 1 is open.
    const log = playOne(f, [], 0);
    await insertPickRows(env.DB, f.draftId, log);
    await openTimer(f.draftId, 0, 1, now - 20 * MINUTE);
    const rowsBefore = await readPickRows(env.DB, f.draftId);
    const before = (await messagesFor(hookOf(f))).length;

    await runAutopicksAt(now);

    expect((await timerOf(f.draftId, 0)).opened_at).toBeNull();
    expect(await readPickRows(env.DB, f.draftId), "no new pick").toEqual(
      rowsBefore,
    );
    expect(await decisionsOf(f, 0)).toBe(1);
    expect(await newMessagesSince(hookOf(f), before)).toEqual([]);
  });

  it("M10-T9-AC19: a cleared stale timer does not use up the run: the expired packs behind it are autopicked", async () => {
    const now = Date.now();
    const stale = await setupTimerDraft("ac19stalefirst");
    const live = await setupTimerDraft("ac19stalelive");
    await insertPickRows(env.DB, stale.draftId, playOne(stale, [], 0));
    await openTimer(stale.draftId, 0, 1, now - 60 * MINUTE);
    await openTimer(live.draftId, 0, 1, now - 30 * MINUTE);

    await runAutopicksAt(now);
    // At most two runs: a stale row may take a slot of the LIMIT, but it is
    // gone after the first run.
    if ((await decisionsOf(live, 0)) === 0) {
      await runAutopicksAt(now + 5 * MINUTE);
    }

    expect((await timerOf(stale.draftId, 0)).opened_at).toBeNull();
    expect(await decisionsOf(stale, 0)).toBe(1);
    expect(await decisionsOf(live, 0)).toBe(1);
  });

  it("M10-T9-AC19: a draft without a Discord channel is autopicked too", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac19nochannel");
    const channel = await env.DB.prepare(
      "SELECT webhook_id FROM groups WHERE id = ?",
    )
      .bind(f.groupId)
      .first<{ webhook_id: string | null }>();
    expect(channel?.webhook_id ?? null, "no channel").toBeNull();
    await openTimer(f.draftId, 1, 1, now - EXPIRED_AGO);

    await runAutopicksAt(now);

    const rows = await rowsOf(f.draftId, 1, 1);
    expect(rows).toHaveLength(f.config.picksPerPass);
    expect(at(rows, 0).created_at).toBe(now);
    expect((await timerOf(f.draftId, 1)).opened_at).toBeNull();
  });

  it("M10-T9-AC19: the «Tempo scaduto» message is sent and awaited within the run", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac19message", { channel: true });
    await openTimer(f.draftId, 0, 1, now - EXPIRED_AGO);
    const before = (await messagesFor(hookOf(f))).length;

    // No execution context: what is not awaited by runAutopicks is not
    // there when it resolves.
    await runAutopicksAt(now);

    const sent = timedOut(await newMessagesSince(hookOf(f), before));
    expect(sent, "one «Tempo scaduto» message").toHaveLength(1);
    const message = at(sent, 0);
    expect(message.content).toBe(
      `Tempo scaduto per **Marco** nel draft **${DRAFT_NAME}**: l'app ha scelto al suo posto. ${link(f.draftId)}`,
    );
    expectChannelMessage(message, f.draftId, []);
  });

  it("M10-T9-AC19: two expired seats of one draft get one message each, in the same run", async () => {
    const now = Date.now();
    const f = await setupTimerDraft("ac19twoseats", { channel: true });
    await openTimer(f.draftId, 0, 1, now - 30 * MINUTE);
    await openTimer(f.draftId, 2, 1, now - 20 * MINUTE);
    const before = (await messagesFor(hookOf(f))).length;

    await runAutopicksAt(now);

    expect(await decisionsOf(f, 0)).toBe(1);
    expect(await decisionsOf(f, 2)).toBe(1);
    const contents = timedOut(await newMessagesSince(hookOf(f), before)).map(
      (m) => m.content,
    );
    expect(contents.sort()).toEqual(
      [
        `Tempo scaduto per **Luca** nel draft **${DRAFT_NAME}**: l'app ha scelto al suo posto. ${link(f.draftId)}`,
        `Tempo scaduto per **Marco** nel draft **${DRAFT_NAME}**: l'app ha scelto al suo posto. ${link(f.draftId)}`,
      ].sort(),
    );
  });
});

// ---- AC19 with AC15: races with the cron ---------------------------------------------

describe("M10-T9 autopick cron races", () => {
  it("M10-T9-AC19: the cron and POST /autopick in parallel make one decision and one message (AC15)", async () => {
    const f = await setupTimerDraft("ac19raceap", { channel: true });
    const now = Date.now();
    await openTimer(f.draftId, 0, 1, now - EXPIRED_AGO);
    const before = (await messagesFor(hookOf(f))).length;

    const [, res] = await Promise.all([
      runAutopicksAt(now),
      postAutopick(at(f.players, 0), f.draftId, 1),
    ]);

    const text = await res.text();
    expect([200, 409], `POST /autopick: ${text}`).toContain(res.status);
    if (res.status === 409) {
      expect(JSON.parse(text)).toMatchObject({ error: "stale_pick" });
    }
    expect(await rowsOf(f.draftId, 0, 1)).toHaveLength(f.config.picksPerPass);
    expect(await decisionsOf(f, 0)).toBe(1);
    expect((await timerOf(f.draftId, 0)).opened_at).toBeNull();
    expect(
      timedOut(await newMessagesSince(hookOf(f), before)),
      "one «Tempo scaduto» message",
    ).toHaveLength(1);
  });

  it("M10-T9-AC19: the cron and a late manual pick in parallel make one decision (AC15, A-058)", async () => {
    const f = await setupTimerDraft("ac19racepick", { channel: true });
    const now = Date.now();
    await openTimer(f.draftId, 0, 1, now - EXPIRED_AGO);
    const manual = head(await dbState(f), 0).slice(0, f.config.picksPerPass);
    const before = (await messagesFor(hookOf(f))).length;

    const [, res] = await Promise.all([
      runAutopicksAt(now),
      postPick(at(f.players, 0), f.draftId, {
        seatPickNo: 1,
        cardIdxs: manual,
      }),
    ]);

    const text = await res.text();
    expect([200, 409], `POST /picks: ${text}`).toContain(res.status);
    const rows = await rowsOf(f.draftId, 0, 1);
    expect(rows).toHaveLength(f.config.picksPerPass);
    expect(await decisionsOf(f, 0)).toBe(1);
    expect((await timerOf(f.draftId, 0)).opened_at).toBeNull();
    const messages = timedOut(await newMessagesSince(hookOf(f), before));
    if (res.status === 200) {
      expect(rows.map((r) => r.card_idx)).toEqual(manual);
      expect(messages, "the manual pick won: no «Tempo scaduto»").toEqual([]);
    } else {
      expect(JSON.parse(text)).toMatchObject({ error: "stale_pick" });
      expect(messages, "the autopick won").toHaveLength(1);
    }
  });

  it("M10-T9-AC19: a manual pick committed just before the cron's commit wins; the cron writes nothing and sends nothing (AC15)", async () => {
    const f = await setupTimerDraft("ac19racebatch", { channel: true });
    const now = Date.now();
    await openTimer(f.draftId, 0, 1, now - EXPIRED_AGO);
    const manual = head(await dbState(f), 0).slice(0, f.config.picksPerPass);
    let injected: number | null = null;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (injected !== null || !sqls.some(isPicksInsert)) {
          return;
        }
        const res = await postPick(at(f.players, 0), f.draftId, {
          seatPickNo: 1,
          cardIdxs: manual,
        });
        injected = res.status;
      },
    });
    const before = (await messagesFor(hookOf(f))).length;

    await runAutopicksAt(now, { ...env, DB: spy.db });

    expect(injected, "the competing manual pick").toBe(200);
    const rows = await rowsOf(f.draftId, 0, 1);
    expect(rows.map((r) => r.card_idx)).toEqual(manual);
    expect(await decisionsOf(f, 0)).toBe(1);
    expect((await timerOf(f.draftId, 0)).opened_at).toBeNull();
    expect(timedOut(await newMessagesSince(hookOf(f), before))).toEqual([]);
  });
});

// ---- AC20: read cost -------------------------------------------------------------------

type PlanRow = { detail: string };

const READ_TABLES = /\b(draft_players|picks|cube_cards)\b/;
// The only scan allowed on those tables: a partial index of the open
// timers (it holds only the open timers): since DEV-021 the one on
// deadline_at, draft_players_deadline_idx (the old one on opened_at is still
// accepted; rows_read keeps either honest).
const OPEN_TIMER_INDEX_SCAN =
  /^SCAN draft_players USING (COVERING )?INDEX draft_players_(open_timer|deadline)_idx\b/;

function isSelect(sql: string): boolean {
  return /^\s*(with|select)\b/i.test(sql);
}

function isWrite(sql: string): boolean {
  return /^\s*(insert|update|delete|replace)\b/i.test(sql);
}

async function planOf(call: SqlCall): Promise<string[]> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${call.sql}`)
    .bind(...call.params)
    .all<PlanRow>();
  return results.map((row) => row.detail);
}

// Scans of draft_players, picks or cube_cards in the plans of the reads,
// apart from the open-timer index.
async function forbiddenScans(calls: readonly SqlCall[]): Promise<string[]> {
  const found: string[] = [];
  for (const call of calls.filter((c) => isSelect(c.sql))) {
    for (const detail of await planOf(call)) {
      if (
        detail.startsWith("SCAN ") &&
        READ_TABLES.test(detail) &&
        !OPEN_TIMER_INDEX_SCAN.test(detail)
      ) {
        found.push(`${detail} in: ${call.sql}`);
      }
    }
  }
  return found;
}

// rows_read of the reads, measured by running each SELECT again with its
// parameters (Drizzle reads with raw(), which has no meta).
async function rowsReadOf(calls: readonly SqlCall[]): Promise<number> {
  let total = 0;
  for (const call of calls.filter((c) => isSelect(c.sql))) {
    const result = await env.DB.prepare(call.sql)
      .bind(...call.params)
      .all();
    total += result.meta.rows_read;
  }
  return total;
}

const NOISE_ROWS = 1000;

// Rows the cron must not read: a running draft with NOISE_ROWS cube cards
// and a done draft with NOISE_ROWS picks.
async function seedNoise(tag: string): Promise<void> {
  const owner = await loginAs(`${PREFIX}_${tag}_noise`);
  const groupId = await insertGroup(env.DB, `Noise ${tag}`, owner.userId);
  const config = {
    players: 2,
    packsPerPlayer: 1,
    packSize: 2,
    picksPerPass: 1,
  };
  const running = await seedDraft(env.DB, {
    groupId,
    adminId: owner.userId,
    status: "running",
    config,
    cards: testCube(`${PREFIX}${tag}r`, 1),
    seats: [owner.userId],
  });
  const done = await seedDraft(env.DB, {
    groupId,
    adminId: owner.userId,
    status: "done",
    config,
    cards: testCube(`${PREFIX}${tag}d`, 1),
    seats: [owner.userId],
  });
  const numbers = JSON.stringify(
    Array.from({ length: NOISE_ROWS }, (_, i) => i),
  );
  const n = "(SELECT value AS i FROM json_each(?2))";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, name, colors)
       SELECT ?1, 50000 + i, 'noise-' || i, 'Noise ' || i, '["G"]' FROM ${n}`,
    ).bind(running.draftId, numbers),
    env.DB.prepare(
      `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
         pack_origin_seat, pick_no, card_idx, created_at)
       SELECT ?1, 0, i + 1, 0, 1, 0, 1, 50000 + i, 0 FROM ${n}`,
    ).bind(done.draftId, numbers),
  ]);
  // More running drafts with no timers, so a scan of drafts shows too.
  for (let k = 0; k < 12; k += 1) {
    await seedDraft(env.DB, {
      groupId,
      adminId: owner.userId,
      status: "running",
      config,
      cards: testCube(`${PREFIX}${tag}x${String(k)}`, 1),
      seats: [owner.userId],
    });
  }
}

describe("M10-T9 autopick cron read cost", () => {
  it("M10-T9-AC20: without expired timers the cron reads only the open-timer index: no scan of draft_players, picks or cube_cards, rows_read <= 10", async () => {
    const now = Date.now();
    await seedNoise("ac20idle");
    // 12 running timers (more than 10): reading every open timer would
    // already break the bound.
    for (const tag of ["ac20a", "ac20b", "ac20c", "ac20d"]) {
      const f = await setupTimerDraft(tag);
      for (const seatNo of [0, 1, 2]) {
        await openTimer(f.draftId, seatNo, 1, now - RUNNING_AGO);
      }
    }
    const spy = spyD1(env.DB);

    await runAutopicksAt(now, { ...env, DB: spy.db });

    const reads = spy.calls.filter((c) => isSelect(c.sql));
    expect(reads.length, "the selection query runs").toBeGreaterThan(0);
    expect(
      spy.calls.filter((c) => isWrite(c.sql)).map((c) => c.sql),
      "no writes without expired timers",
    ).toEqual([]);
    expect(await forbiddenScans(spy.calls)).toEqual([]);
    expect(await rowsReadOf(spy.calls), "rows_read of the run").toBeLessThan(
      11,
    );
  });

  it("M10-T9-AC20: an autopick reads only its draft: no scan of draft_players, picks or cube_cards, rows bounded by the draft's size", async () => {
    const now = Date.now();
    await seedNoise("ac20pick");
    const f = await setupTimerDraft("ac20one");
    // Seat 0 has a pool: one decision, then its next pack is opened.
    let log = playOne(f, [], 0);
    for (const seatNo of [1, 2]) {
      log = playOne(f, log, seatNo);
    }
    await insertPickRows(env.DB, f.draftId, log);
    const state = await dbState(f);
    const seatPickNo = await openNext(f, 0, now - EXPIRED_AGO);
    expect(seatPickNo).toBe(2);
    const packAndPool = new Set([
      ...head(state, 0),
      ...at(state.seats, 0).pool,
    ]);
    const spy = spyD1(env.DB);

    await runAutopicksAt(now, { ...env, DB: spy.db });

    expect(await decisionsOf(f, 0), "the autopick happened").toBe(2);
    expect(await forbiddenScans(spy.calls)).toEqual([]);
    // The draft: 40 cube rows, 3 players, 3 picks. Twice that and a margin
    // is far below one noise table.
    const ownRows = f.cards.length + f.players.length + log.length + 1;
    const rowsRead = await rowsReadOf(spy.calls);
    expect(rowsRead).toBeLessThan(2 * ownRows + 40);
    expect(rowsRead).toBeLessThan(NOISE_ROWS / 4);
    // Card data (type line, colours, elo) only for the pack and the pool.
    const cardDataReads = spy.calls.filter(
      (c) =>
        isSelect(c.sql) &&
        /\bcube_cards\b/.test(c.sql) &&
        /\b(type_line|elo|colors)\b/.test(c.sql),
    );
    expect(cardDataReads.length, "card data read").toBeGreaterThan(0);
    for (const call of cardDataReads) {
      const idxs = call.params.filter(
        (p): p is number => typeof p === "number",
      );
      expect(
        idxs.filter((i) => !packAndPool.has(i)),
        `card data outside the pack and pool: ${call.sql}`,
      ).toEqual([]);
    }
  });
});

// ---- AC21: reminders -------------------------------------------------------------------------

// 13:00 in Rome (the reminder-seed default zone).
const NOW = utc("2026-11-12T12:00:00Z");

async function runRemindersAt(now: number): Promise<void> {
  const runReminders = await loadRunReminders();
  await runReminders(env, { externalFetch: createExternalFetch(env) }, now);
}

async function reminderDraft(
  tag: string,
  config: DraftConfig,
): Promise<{ group: ReminderGroup; draft: ReminderDraft; webhookId: string }> {
  expect(localHourIn("Europe/Rome", NOW)).toBe(13);
  const group = await seedReminderGroup(`${PREFIX}_${tag}`, config.players);
  const draft = await seedReminderDraft(group, {
    tag: `${PREFIX}${tag}`,
    config,
    startedAt: NOW - 5 * HOUR,
  });
  await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
    .bind(DRAFT_NAME, draft.draftId)
    .run();
  const webhookId = await linkChannel(at(group.players, 0), group.groupId);
  return { group, draft, webhookId };
}

function mention(group: ReminderGroup, seatNo: number): string {
  return `<@${discordIdOf(at(group.players, seatNo))}>`;
}

async function remindersAfterRun(
  webhookId: string,
  now: number,
): Promise<StoredMessage[]> {
  const before = (await messagesFor(webhookId)).length;
  await runRemindersAt(now);
  return newMessagesSince(webhookId, before);
}

/** 2 players, 1 pack of 5 cards, pick 1. */
const DUO1: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

describe("M10-T9 reminders", () => {
  it("M10-T9-AC21: one late seat: «Hey <@id>, devi aprire il pacchetto nel draft **X**!» with the link", async () => {
    const { group, draft, webhookId } = await reminderDraft("ac21one", DUO1);
    // Seat 1's pack is open, its timer running: only seat 0 is late.
    await openTimer(draft.draftId, 1, 1, NOW - RUNNING_AGO);

    const sent = await remindersAfterRun(webhookId, NOW);

    expect(sent).toHaveLength(1);
    const message = at(sent, 0);
    expect(message.content).toBe(
      `Hey ${mention(group, 0)}, devi aprire il pacchetto nel draft **${DRAFT_NAME}**! ${link(draft.draftId)}`,
    );
    expectChannelMessage(message, draft.draftId, [
      discordIdOf(at(group.players, 0)),
    ]);
    expectReminderText(message.content, 1, DRAFT_NAME);
  });

  it("M10-T9-AC21: several late seats: one message per draft, «Hey <@a> <@b> <@c>, dovete aprire il pacchetto nel draft **X**!»", async () => {
    const { group, draft, webhookId } = await reminderDraft("ac21many", TRI1);

    const sent = await remindersAfterRun(webhookId, NOW);

    expect(sent, "one message for the draft").toHaveLength(1);
    const message = at(sent, 0);
    expect(message.content).toBe(
      `Hey ${mention(group, 0)} ${mention(group, 1)} ${mention(group, 2)}, dovete aprire il pacchetto nel draft **${DRAFT_NAME}**! ${link(draft.draftId)}`,
    );
    expectChannelMessage(
      message,
      draft.draftId,
      group.players.map(discordIdOf),
    );
    expect(await lastReminders(draft.draftId)).toEqual([NOW, NOW, NOW]);
  });

  it("M10-T9-AC21: a seat with its pack open and the timer running gets no reminder; the others do", async () => {
    const { group, draft, webhookId } = await reminderDraft(
      "ac21running",
      TRI1,
    );
    await openTimer(draft.draftId, 1, 1, NOW - RUNNING_AGO);

    const sent = await remindersAfterRun(webhookId, NOW);

    const message = at(sent, 0);
    expect(sent).toHaveLength(1);
    expect(message.content).toBe(
      `Hey ${mention(group, 0)} ${mention(group, 2)}, dovete aprire il pacchetto nel draft **${DRAFT_NAME}**! ${link(draft.draftId)}`,
    );
    expect(message.content).not.toContain(mention(group, 1));
    expect(await lastReminders(draft.draftId)).toEqual([NOW, null, NOW]);
  });

  it("M10-T9-AC21: when every late seat has a running timer, no reminder goes out", async () => {
    const { draft, webhookId } = await reminderDraft("ac21allopen", DUO1);
    await openTimer(draft.draftId, 0, 1, NOW - RUNNING_AGO);
    await openTimer(draft.draftId, 1, 1, NOW - 4 * MINUTE);

    expect(await remindersAfterRun(webhookId, NOW)).toEqual([]);
    expect(await lastReminders(draft.draftId)).toEqual([null, null]);
  });

  it("M10-T9-AC21: the timings stay: 3 h 59 min gives nothing, 4 h gives the new text, and nothing at night (A-027, A-001)", async () => {
    const group = await seedReminderGroup(`${PREFIX}_ac21timing`, 2);
    const draft = await seedReminderDraft(group, {
      tag: `${PREFIX}ac21timing`,
      config: DUO1,
      startedAt: NOW - 4 * HOUR + MINUTE,
    });
    const webhookId = await linkChannel(at(group.players, 0), group.groupId);

    expect(await remindersAfterRun(webhookId, NOW), "3 h 59 min").toEqual([]);
    const sent = await remindersAfterRun(webhookId, NOW + MINUTE);
    expect(sent, "at 4 h").toHaveLength(1);
    expectReminderText(at(sent, 0).content, 2);
    expect(await lastReminders(draft.draftId)).toEqual([
      NOW + MINUTE,
      NOW + MINUTE,
    ]);

    // 03:00 in Rome, 4 h after the last reminder: night, nothing.
    const nightGroup = await seedReminderGroup(`${PREFIX}_ac21night`, 2);
    const night = utc("2026-11-13T02:00:00Z");
    expect(localHourIn("Europe/Rome", night)).toBe(3);
    await seedReminderDraft(nightGroup, {
      tag: `${PREFIX}ac21night`,
      config: DUO1,
      startedAt: night - 10 * HOUR,
    });
    const nightHook = await linkChannel(
      at(nightGroup.players, 0),
      nightGroup.groupId,
    );
    expect(await remindersAfterRun(nightHook, night), "at night").toEqual([]);
  });
});
