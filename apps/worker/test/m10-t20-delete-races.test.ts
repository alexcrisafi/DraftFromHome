import type { DraftConfig } from "@mtg-draft/engine";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { createExternalFetch } from "../src/externals";
import { apiRequest, callApp, type TestUser } from "./helpers/auth";
import { isPicksInsert, spyD1 } from "./helpers/d1-spy";
import {
  captureLogs,
  linkChannel,
  messagesFor,
  newMessagesSince,
  type CapturedLog,
  type StoredMessage,
} from "./helpers/discord-channel";
import { readPickRows } from "./helpers/draft-seed";
import {
  TRI,
  at,
  draftPath,
  expectJsonError,
  head,
  setupPoolDraft,
  stateOf,
  type PoolFixture,
} from "./helpers/pool-fixture";
import {
  HOUR,
  MINUTE,
  seedReminderDraft,
  seedReminderGroup,
  setTimeZone,
} from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T20-AC5: a deleted draft gets no autopick and no
// reminder from the crons, and a request in flight on a draft deleted under
// it answers 404 without server errors (D-077, DEV-019; M10-T9).
//
// Contract the implementer must meet (M10-T20 plan, part a):
// - DELETE /api/drafts/:id (see m10-t20-delete-draft.test.ts) removes the
//   draft and all its rows; the autopick cron (runAutopicks, */5) and the
//   reminder cron (runReminders, hourly) then never touch it: no pick row, no
//   message, no console.error.
// - loadPlay (src/drafts/play.ts) reads the log and checks that the draft
//   still exists in the same batch; a missing draft throws `DraftGoneError`.
// - commitPick (src/drafts/picks-store.ts) maps the FOREIGN KEY failure of a
//   commit on a deleted draft to "gone"; runAutopick
//   (src/drafts/autopick.ts) returns {status: "gone"}.
// - POST /picks, POST /autopick and GET /pack answer 404 {error:
//   "not_found"} when the draft disappears in flight, without console.error.
//   onError (src/errors.ts) answers DraftGoneError with 404 and no log; as a
//   safety net any error on an /api/drafts/:id… route whose draft no longer
//   exists is 404 without a log.
// - The cron skips a draft deleted during its run silently and goes on with
//   the other drafts.
//
// The race is made with spyD1: the draft is deleted with raw SQL (as the
// DELETE batch would) right before the request reads the pick log, or right
// before the commit batch (INSERT INTO picks). Timers are moved by writing
// opened_at, never by waiting. D1 and the Discord fake's messages are shared
// by the whole file (D-019): every fixture has its own tag and webhook, and
// afterEach retires running drafts and open timers so a cron run only sees
// the drafts of its own test.

const PREFIX = "m10t20race";
const AUTOPICK_CRON = "*/5 * * * *";
const REMINDER_CRON = "0 * * * *";
const TIMED_OUT = "Tempo scaduto per ";
const EXPIRED_AGO = 16 * MINUTE;

const CHILD_TABLES = [
  "deck_cards",
  "decks",
  "matches",
  "picks",
  "cube_cards",
  "draft_players",
] as const;

/** 3 players, 1 pack of 5 cards, pick 1. */
const TRI1: DraftConfig = {
  players: 3,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE drafts SET status = 'done' WHERE status = 'running'",
    ),
    env.DB.prepare(
      "UPDATE draft_players SET opened_at = NULL WHERE opened_at IS NOT NULL",
    ),
  ]);
});

// ---- Fixtures ----------------------------------------------------------------------

type RaceFixture = PoolFixture & { webhookId: string };

// A running TRI draft with no picks, players in a day zone, a linked channel.
async function setupRunning(tag: string): Promise<RaceFixture> {
  const f = await setupPoolDraft(PREFIX, tag, TRI);
  for (const player of f.players) {
    await setTimeZone(player, zoneWithLocalHour(DAY_HOUR));
  }
  const webhookId = await linkChannel(f.member, f.groupId);
  return { ...f, webhookId };
}

async function openTimer(
  draftId: string,
  seatNo: number,
  seatPickNo: number,
  openedAt: number,
): Promise<void> {
  const res = await env.DB.prepare(
    "UPDATE draft_players SET open_pick_no = ?, opened_at = ? WHERE draft_id = ? AND seat_no = ?",
  )
    .bind(seatPickNo, openedAt, draftId, seatNo)
    .run();
  expect(res.meta.changes, "timer written").toBe(1);
}

// Rows of the draft left in drafts and every child table.
async function leftoverRows(draftId: string): Promise<Record<string, number>> {
  const results = await env.DB.batch<{ n: number }>([
    env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE id = ?").bind(
      draftId,
    ),
    ...CHILD_TABLES.map((table) =>
      env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE draft_id = ?`,
      ).bind(draftId),
    ),
  ]);
  const names = ["drafts", ...CHILD_TABLES];
  return Object.fromEntries(
    names.map((name, i) => [name, results[i]?.results[0]?.n ?? -1]),
  );
}

function noRows(): Record<string, number> {
  return Object.fromEntries(
    ["drafts", ...CHILD_TABLES].map((name) => [name, 0]),
  );
}

// Deletes the draft with raw SQL, as the DELETE batch of a parallel request.
async function deleteBehindTheBack(
  db: D1Database,
  draftId: string,
): Promise<void> {
  await db.batch([
    ...CHILD_TABLES.map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE draft_id = ?`).bind(draftId),
    ),
    db.prepare("DELETE FROM drafts WHERE id = ?").bind(draftId),
  ]);
}

// ---- Race hooks ----------------------------------------------------------------------

// A statement that reads the pick log (raw SQL or Drizzle).
function readsPicks(sql: string): boolean {
  return /^\s*select\b[\s\S]*\bfrom\s+["`[]?picks["`\]]?(?=[\s;)]|$)/i.test(
    sql,
  );
}

type RaceMoment = "before-log-read" | "before-commit";

// A D1 that deletes `draftId` once, right before the first statement or
// batch matching `moment`.
function racingDb(draftId: string, moment: RaceMoment) {
  const matches =
    moment === "before-log-read"
      ? readsPicks
      : (sql: string) => isPicksInsert(sql);
  const state = { fired: false };
  const fire = async (sqls: readonly string[], real: D1Database) => {
    if (!state.fired && sqls.some(matches)) {
      state.fired = true;
      await deleteBehindTheBack(real, draftId);
    }
  };
  const spy = spyD1(env.DB, {
    beforeBatch: fire,
    beforeStatement: (sql, real) => fire([sql], real),
  });
  return { spy, state };
}

function errorLogs(logs: readonly CapturedLog[]): string[] {
  return logs.filter((log) => log.method === "error").map((log) => log.text);
}

async function raceRequest(
  draftId: string,
  moment: RaceMoment,
  user: TestUser,
  path: string,
  options: { method?: string; json?: unknown } = {},
): Promise<{ res: Response; logs: CapturedLog[]; fired: boolean }> {
  const { spy, state } = racingDb(draftId, moment);
  const { result: res, logs } = await captureLogs(() =>
    callApp(
      apiRequest(path, { ...options, cookie: user.cookie }),
      {},
      { ...env, DB: spy.db },
    ),
  );
  return { res, logs, fired: state.fired };
}

async function expectGone(
  f: RaceFixture,
  outcome: { res: Response; logs: CapturedLog[]; fired: boolean },
  sentBefore: number,
): Promise<void> {
  expect(outcome.fired, "the draft was deleted in flight").toBe(true);
  await expectJsonError(outcome.res, 404, { error: "not_found" });
  expect(errorLogs(outcome.logs), "no server error").toEqual([]);
  expect(await leftoverRows(f.draftId), "no orphan rows").toEqual(noRows());
  expect(
    await newMessagesSince(f.webhookId, sentBefore),
    "no channel message",
  ).toEqual([]);
}

// ---- Crons --------------------------------------------------------------------------

async function fireCron(cron: string, scheduledTime: number): Promise<void> {
  const handler = (worker as ExportedHandler<Env>).scheduled;
  expect(handler, "scheduled handler of the Worker entry").toBeTypeOf(
    "function",
  );
  const ctx = createExecutionContext();
  await handler?.(createScheduledController({ scheduledTime, cron }), env, ctx);
  await waitOnExecutionContext(ctx);
}

function deleteAs(user: TestUser, draftId: string): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId), { method: "DELETE", cookie: user.cookie }),
  );
}

async function expectDeleted(user: TestUser, draftId: string): Promise<void> {
  const res = await deleteAs(user, draftId);
  expect(res.status, await res.text()).toBe(204);
}

function timedOut(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => m.content.startsWith(TIMED_OUT));
}

function reminders(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => /<@!?\d+>/.test(m.content));
}

describe("M10-T20 crons after a delete", () => {
  it("M10-T20-AC5: the autopick cron does not autopick a deleted draft with an expired timer; a twin draft is autopicked", async () => {
    const now = Date.now();
    const gone = await setupRunning("ac5cronGone");
    const twin = await setupRunning("ac5cronTwin");
    await openTimer(gone.draftId, 0, 1, now - EXPIRED_AGO);
    await openTimer(twin.draftId, 0, 1, now - EXPIRED_AGO);
    await expectDeleted(gone.admin, gone.draftId);
    const goneSent = (await messagesFor(gone.webhookId)).length;
    const twinSent = (await messagesFor(twin.webhookId)).length;

    const { logs } = await captureLogs(() => fireCron(AUTOPICK_CRON, now));

    expect(await readPickRows(env.DB, gone.draftId)).toEqual([]);
    expect(await newMessagesSince(gone.webhookId, goneSent)).toEqual([]);
    expect(errorLogs(logs), "no server error").toEqual([]);
    // The cron did run: the twin got its autopick and its message.
    expect(await readPickRows(env.DB, twin.draftId)).toHaveLength(1);
    expect(
      timedOut(await newMessagesSince(twin.webhookId, twinSent)),
    ).toHaveLength(1);
  });

  it("M10-T20-AC5: the reminder cron sends no reminder for a deleted draft; a twin draft is reminded", async () => {
    const now = Date.now();
    const zone = zoneWithLocalHour(DAY_HOUR, now);
    const seed = async (tag: string) => {
      const group = await seedReminderGroup(
        `${PREFIX}_${tag}`,
        TRI1.players,
        Array.from({ length: TRI1.players }, () => zone),
      );
      const draft = await seedReminderDraft(group, {
        tag: `${PREFIX}${tag}`,
        config: TRI1,
        startedAt: now - 5 * HOUR,
      });
      const webhookId = await linkChannel(at(group.players, 0), group.groupId);
      return { admin: at(group.players, 0), draftId: draft.draftId, webhookId };
    };
    const gone = await seed("ac5remGone");
    const twin = await seed("ac5remTwin");
    await expectDeleted(gone.admin, gone.draftId);
    const goneSent = (await messagesFor(gone.webhookId)).length;
    const twinSent = (await messagesFor(twin.webhookId)).length;

    const { logs } = await captureLogs(() => fireCron(REMINDER_CRON, now));

    expect(await newMessagesSince(gone.webhookId, goneSent)).toEqual([]);
    expect(errorLogs(logs), "no server error").toEqual([]);
    expect(
      reminders(await newMessagesSince(twin.webhookId, twinSent)),
      "the twin is reminded",
    ).toHaveLength(1);
  });

  it("M10-T20-AC5: a draft deleted while the autopick cron commits is skipped silently; the cron goes on with the next draft", async () => {
    const now = Date.now();
    const gone = await setupRunning("ac5cronRace");
    const next = await setupRunning("ac5cronNext");
    // The deleted draft's timer is the oldest: it is handled first.
    await openTimer(gone.draftId, 0, 1, now - EXPIRED_AGO - MINUTE);
    await openTimer(next.draftId, 0, 1, now - EXPIRED_AGO);
    const goneSent = (await messagesFor(gone.webhookId)).length;
    const nextSent = (await messagesFor(next.webhookId)).length;
    const mod = (await import("../src/drafts/autopick")) as {
      runAutopicks: (e: Env, d: unknown, n: number) => Promise<unknown>;
    };
    let fired = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (_sqls, real) => {
        // Only the commit batch of the deleted draft's autopick: its
        // statements are already recorded under the last batch index.
        const index = spy.batches.length - 1;
        const commitOfGone = spy.calls.some(
          (c) =>
            c.batch === index &&
            isPicksInsert(c.sql) &&
            c.params.includes(gone.draftId),
        );
        if (!fired && commitOfGone) {
          fired = true;
          await deleteBehindTheBack(real, gone.draftId);
        }
      },
    });

    const { logs } = await captureLogs(() =>
      mod.runAutopicks(
        { ...env, DB: spy.db },
        { externalFetch: createExternalFetch(env) },
        now,
      ),
    );

    expect(fired, "the draft was deleted during the commit").toBe(true);
    expect(errorLogs(logs), "no server error").toEqual([]);
    expect(await leftoverRows(gone.draftId), "no orphan rows").toEqual(
      noRows(),
    );
    expect(await newMessagesSince(gone.webhookId, goneSent)).toEqual([]);
    expect(await readPickRows(env.DB, next.draftId)).toHaveLength(1);
    expect(
      timedOut(await newMessagesSince(next.webhookId, nextSent)),
    ).toHaveLength(1);
  });
});

// ---- Requests in flight ------------------------------------------------------------

describe("M10-T20 requests in flight on a deleted draft", () => {
  for (const moment of ["before-log-read", "before-commit"] as const) {
    it(`M10-T20-AC5: POST /picks on a draft deleted ${moment} answers 404 not_found, no orphan rows, no server error`, async () => {
      const f = await setupRunning(`ac5pick${moment}`);
      const seatNo = 0;
      const player = at(f.players, seatNo);
      const cardIdxs = head(stateOf(f, []), seatNo).slice(0, 1);
      const sent = (await messagesFor(f.webhookId)).length;

      const outcome = await raceRequest(
        f.draftId,
        moment,
        player,
        draftPath(f.draftId, "/picks"),
        { method: "POST", json: { seatPickNo: 1, cardIdxs } },
      );

      await expectGone(f, outcome, sent);
    });
  }

  for (const moment of ["before-log-read", "before-commit"] as const) {
    it(`M10-T20-AC5: POST /autopick on an expired pack of a draft deleted ${moment} answers 404 not_found, no orphan rows, no server error`, async () => {
      const f = await setupRunning(`ac5auto${moment}`);
      await openTimer(f.draftId, 0, 1, Date.now() - EXPIRED_AGO);
      const sent = (await messagesFor(f.webhookId)).length;

      const outcome = await raceRequest(
        f.draftId,
        moment,
        at(f.players, 0),
        draftPath(f.draftId, "/autopick"),
        { method: "POST", json: { seatPickNo: 1 } },
      );

      await expectGone(f, outcome, sent);
    });
  }

  it("M10-T20-AC5: GET /pack that autopicks an expired pack of a draft deleted before the commit answers 404 not_found, no server error", async () => {
    const f = await setupRunning("ac5packExpired");
    await openTimer(f.draftId, 0, 1, Date.now() - EXPIRED_AGO);
    const sent = (await messagesFor(f.webhookId)).length;

    const outcome = await raceRequest(
      f.draftId,
      "before-commit",
      at(f.players, 0),
      draftPath(f.draftId, "/pack"),
    );

    await expectGone(f, outcome, sent);
  });

  it("M10-T20-AC5: GET /pack on a draft deleted before the log is read answers 404 not_found, no server error", async () => {
    const f = await setupRunning("ac5packOpen");
    const sent = (await messagesFor(f.webhookId)).length;

    const outcome = await raceRequest(
      f.draftId,
      "before-log-read",
      at(f.players, 0),
      draftPath(f.draftId, "/pack"),
    );

    await expectGone(f, outcome, sent);
  });
});
