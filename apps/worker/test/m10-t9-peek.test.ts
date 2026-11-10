import { applyPick, pickTimerMs, type PickRecord } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type TestUser,
} from "./helpers/auth";
import { spyD1, type D1Spy } from "./helpers/d1-spy";
import {
  discordRecorder,
  linkChannel,
  messagesFor,
} from "./helpers/discord-channel";
import {
  insertPickRows,
  readPickRows,
  type SeedCard,
} from "./helpers/draft-seed";
import { writeTimer } from "./helpers/timer-seed";
import {
  DUO2,
  TRI,
  at,
  cardView,
  cardByIdx,
  dbLog,
  dbState,
  draftPath,
  expectJsonError,
  expectOk,
  head,
  okJson,
  replayInput,
  setupPoolDraft,
  stateOf,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M10-T9 part e, the server side of M10-T9-AC30
// (D-076, DEV-015): GET /api/drafts/:id/pack?peek=1 never writes.
//
// Contract (agreed for part e):
// - peek=1 does not open a pack, does not autopick and sends no notice.
// - The head pack opened and still running: the same body as plain GET
//   /pack ({seatPickNo, pack, openedAt, deadline, now}); opened_at does not
//   move.
// - Otherwise (head pack not opened, opened and expired, or no pack):
//   {pack: null, queued}, queued = the packs waiting in the seat's queue
//   (as in the PickedBody of POST /picks).
// - peek with any value other than "1": 400 invalid_request (D-035, D-040:
//   the API's code for a bad request), nothing written.
// - The same guards as GET /pack (401, 404, 409 draft_not_started, 403
//   not_a_player); a done draft has no pack: {pack: null, queued: 0}.
// - Plain GET /pack is unchanged (covered by m10-t9-timer-api and
//   m10-t9-autopick-api).
//
// The server uses the real clock: time is moved by writing opened_at in the
// local D1, never by waiting. D1 and the Discord fake are shared by the
// whole file (D-019): every fixture has its own tag and webhook.

const PREFIX = "m10t9pk";
const MINUTE = 60_000;
const CLOCK_SLACK_MS = 5_000;
// Inside the time of a 5-card pack (M10-T26: 5 minutes).
const RUNNING_AGO = 3 * MINUTE;
const EXPIRED_AGO = 16 * MINUTE;

type OpenPackBody = {
  seatPickNo: number;
  pack: {
    round: number;
    pickNo: number;
    picksPerPass: number;
    cards: CardView[];
  };
  openedAt: number;
  // M10-T26-AC3: the total time of the pack.
  durationMs: number;
  deadline: number;
  now: number;
};

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

// ---- Setup -------------------------------------------------------------------

function setup(
  tag: string,
  config = TRI,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft(PREFIX, tag, config, options);
}

// One decision of `seatNo` on top of `log`, taking the first cards of its
// head pack.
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

// A TRI draft where seat 0 holds two packs: its own and the one passed by
// the seat that picked first (found with the engine, not assumed).
async function setupTwoPacksAtSeat0(tag: string): Promise<PoolFixture> {
  const f = await setup(tag);
  let log: PickRecord[] = [];
  for (const seatNo of [1, 2]) {
    const tried = playOne(f, [], seatNo);
    if (at(stateOf(f, tried).seats, 0).queue.length === 2) {
      log = tried;
      break;
    }
  }
  expect(log.length, "a neighbour passes a pack to seat 0").toBeGreaterThan(0);
  await insertPickRows(env.DB, f.draftId, log);
  expect(at((await dbState(f)).seats, 0).queue).toHaveLength(2);
  return f;
}

// ---- API ---------------------------------------------------------------------

function packRequest(user: TestUser, draftId: string, query: string): Request {
  return apiRequest(draftPath(draftId, `/pack${query}`), {
    cookie: user.cookie,
  });
}

function peek(
  user: TestUser,
  draftId: string,
  options: { db?: D1Database; deps?: AppDeps; query?: string } = {},
): Promise<Response> {
  return callApp(
    packRequest(user, draftId, options.query ?? "?peek=1"),
    options.deps ?? {},
    { ...env, DB: options.db ?? env.DB },
  );
}

function plainGet(user: TestUser, draftId: string): Promise<Response> {
  return callApp(packRequest(user, draftId, ""));
}

// ---- D1 ----------------------------------------------------------------------

async function timerRow(f: PoolFixture, seatNo: number): Promise<TimerRow> {
  const row = await env.DB.prepare(
    "SELECT open_pick_no, opened_at FROM draft_players WHERE draft_id = ? AND seat_no = ?",
  )
    .bind(f.draftId, seatNo)
    .first<TimerRow>();
  if (row === null) {
    throw new Error(`no player at seat ${String(seatNo)}`);
  }
  return row;
}

async function timerRows(f: PoolFixture): Promise<TimerRow[]> {
  const rows: TimerRow[] = [];
  for (let seatNo = 0; seatNo < f.config.players; seatNo += 1) {
    rows.push(await timerRow(f, seatNo));
  }
  return rows;
}

async function setTimer(
  f: PoolFixture,
  seatNo: number,
  openPickNo: number | null,
  openedAt: number | null,
): Promise<void> {
  await writeTimer(env.DB, f.draftId, seatNo, openPickNo, openedAt);
}

// Every statement that writes, alone or in a batch.
function writes(spy: D1Spy) {
  return spy.calls.filter((c) =>
    /^\s*(insert|update|delete|replace)\b/i.test(c.sql),
  );
}

// What a peek may change, for a before/after comparison.
async function snapshot(f: PoolFixture) {
  return {
    timers: await timerRows(f),
    picks: await readPickRows(env.DB, f.draftId),
    status: (
      await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
        .bind(f.draftId)
        .first<{ status: string }>()
    )?.status,
  };
}

// No card of `cards` in the body, by name or by index, and no key about
// cards.
function expectNoCards(
  body: unknown,
  cards: readonly SeedCard[],
  label: string,
): void {
  const text = JSON.stringify(body);
  const numbers = new Set<number>();
  const keys: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "number") {
      numbers.add(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        keys.push(key);
        walk(item);
      }
    }
  };
  walk(body);
  for (const card of cards) {
    expect(text, `${label}: name ${card.name}`).not.toContain(card.name);
  }
  expect(
    keys.filter((key) => /card/i.test(key)),
    `${label}: keys about cards`,
  ).toEqual([]);
  // The only number in {pack: null, queued} is queued.
  expect([...numbers].length, `${label}: numbers`).toBeLessThanOrEqual(1);
}

// ---- Unopened head pack ------------------------------------------------------

describe("M10-T9 GET /pack?peek=1 does not open a pack", () => {
  it("M10-T9-AC30: peek on an unopened head pack answers {pack: null, queued} and writes nothing; open_pick_no and opened_at stay NULL", async () => {
    const f = await setupTwoPacksAtSeat0("unopened");
    const player = at(f.players, 0);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: null,
      opened_at: null,
    });
    const before = await snapshot(f);

    for (let i = 0; i < 3; i += 1) {
      const spy = spyD1(env.DB);
      const body = await okJson(
        await peek(player, f.draftId, { db: spy.db }),
        `peek ${String(i)}`,
      );
      expect(body, `peek ${String(i)}`).toStrictEqual({
        pack: null,
        queued: 2,
      });
      expectNoCards(body, f.cards, `peek ${String(i)}`);
      expect(writes(spy), `peek ${String(i)}: writes`).toEqual([]);
    }
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: null,
      opened_at: null,
    });
    expect(await snapshot(f)).toEqual(before);

    // The link (plain GET /pack) still opens it, with its time (one
    // minute per card, M10-T26) from now: the peeks did not start the timer.
    const t0 = Date.now();
    const opened = await okJson<OpenPackBody>(
      await plainGet(player, f.draftId),
    );
    const t1 = Date.now();
    expect(opened.seatPickNo).toBe(1);
    expect(opened.openedAt).toBeGreaterThanOrEqual(t0);
    expect(opened.openedAt).toBeLessThanOrEqual(t1);
    expect(opened.deadline).toBe(
      opened.openedAt + pickTimerMs(opened.pack.cards.length),
    );
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: opened.openedAt,
    });
  });

  it("M10-T9-AC30: after a pick the next head pack stays closed under peek (open_pick_no of the old pack, opened_at NULL); queued 1 with one pack", async () => {
    // Seat 0 picked pack 1 (open_pick_no 1, opened_at NULL as the pick's
    // batch leaves it) and holds the next pack, never opened.
    const f = await setupTwoPacksAtSeat0("after_pick");
    const log = await dbLog(f);
    const next = playOne(f, log, 0);
    await insertPickRows(env.DB, f.draftId, next.slice(log.length));
    await setTimer(f, 0, 1, null);
    const queued = at((await dbState(f)).seats, 0).queue.length;
    expect(queued, "seat 0 holds one pack").toBe(1);
    const before = await snapshot(f);

    const spy = spyD1(env.DB);
    const body = await okJson(
      await peek(at(f.players, 0), f.draftId, { db: spy.db }),
    );
    expect(body).toStrictEqual({ pack: null, queued: 1 });
    expect(writes(spy), "writes").toEqual([]);
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });
    expect(await snapshot(f)).toEqual(before);
  });
});

// ---- Open and running --------------------------------------------------------

describe("M10-T9 GET /pack?peek=1 on a running pack", () => {
  it("M10-T9-AC30: peek on an opened, running pack answers the same body as plain GET /pack and opened_at does not move", async () => {
    const f = await setupTwoPacksAtSeat0("running");
    const player = at(f.players, 0);
    // Opened elsewhere three minutes ago (another device).
    const openedAt = Date.now() - RUNNING_AGO;
    await setTimer(f, 0, 1, openedAt);
    const state = await dbState(f);
    const seat = at(state.seats, 0);
    const pack = seat.queue[0];
    if (pack === undefined) {
      throw new Error("seat 0 has no pack");
    }
    const before = await snapshot(f);

    const spy = spyD1(env.DB);
    const t0 = Date.now();
    const body = await okJson<OpenPackBody>(
      await peek(player, f.draftId, { db: spy.db }),
    );
    const t1 = Date.now();
    expect(Object.keys(body).sort()).toEqual(
      [
        "deadline",
        "durationMs",
        "now",
        "openedAt",
        "pack",
        "seatPickNo",
      ].sort(),
    );
    expect(body).toStrictEqual({
      seatPickNo: 1,
      pack: {
        round: pack.round,
        pickNo:
          (f.config.packSize - pack.cards.length) / f.config.picksPerPass + 1,
        picksPerPass: f.config.picksPerPass,
        cards: pack.cards.map((cardIdx) => cardView(cardByIdx(f, cardIdx))),
      },
      openedAt,
      deadline: openedAt + pickTimerMs(pack.cards.length),
      durationMs: pickTimerMs(pack.cards.length),
      now: body.now,
    });
    expect(body.now).toBeGreaterThanOrEqual(t0);
    expect(body.now).toBeLessThanOrEqual(t1);
    expect(writes(spy), "writes").toEqual([]);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: openedAt,
    });
    expect(await snapshot(f)).toEqual(before);

    // Plain GET /pack gives the same body (but for now).
    const plain = await okJson<OpenPackBody>(await plainGet(player, f.draftId));
    expect(plain).toStrictEqual({ ...body, now: plain.now });
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: openedAt,
    });
  });

  it("M10-T9-AC30: peek just opened by the link: same openedAt, deadline 15 minutes later", async () => {
    const f = await setup("just_opened");
    const player = at(f.players, 0);
    const opened = await okJson<OpenPackBody>(
      await plainGet(player, f.draftId),
    );
    const peeked = await okJson<OpenPackBody>(await peek(player, f.draftId));
    expect(peeked).toStrictEqual({ ...opened, now: peeked.now });
    expect(peeked.now - opened.now).toBeGreaterThanOrEqual(0);
    expect(peeked.now - opened.now).toBeLessThan(CLOCK_SLACK_MS);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: opened.openedAt,
    });
  });
});

// ---- Open and expired --------------------------------------------------------

describe("M10-T9 GET /pack?peek=1 on an expired pack", () => {
  it("M10-T9-AC30: peek on an opened, expired pack does not autopick: {pack: null, queued}, no new picks row, no webhook call, no channel message", async () => {
    const f = await setupTwoPacksAtSeat0("expired");
    const webhookId = await linkChannel(f.member, f.groupId);
    const openedAt = Date.now() - EXPIRED_AGO;
    await setTimer(f, 0, 1, openedAt);
    const messagesBefore = (await messagesFor(webhookId)).length;
    const before = await snapshot(f);

    for (let i = 0; i < 2; i += 1) {
      const label = `peek ${String(i)}`;
      const recorder = discordRecorder();
      const spy = spyD1(env.DB);
      const body = await okJson(
        await peek(at(f.players, 0), f.draftId, {
          db: spy.db,
          deps: recorder.deps,
        }),
        label,
      );
      // No autopick: both packs still wait at seat 0.
      expect(body, label).toStrictEqual({ pack: null, queued: 2 });
      expectNoCards(body, f.cards, label);
      expect(writes(spy), `${label}: writes`).toEqual([]);
      expect(recorder.executeWebhookCalls(), `${label}: webhook`).toEqual([]);
      expect(recorder.discordCalls(), `${label}: Discord`).toEqual([]);
    }
    expect(await snapshot(f)).toEqual(before);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: openedAt,
    });
    expect((await messagesFor(webhookId)).length).toBe(messagesBefore);
  });

  it("M10-T9-AC30: peek on the last, expired pack of a seat: {pack: null, queued: 1}, nothing written", async () => {
    const f = await setup("expired_last");
    const openedAt = Date.now() - EXPIRED_AGO;
    await setTimer(f, 0, 1, openedAt);
    const before = await snapshot(f);
    const spy = spyD1(env.DB);
    expect(
      await okJson(await peek(at(f.players, 0), f.draftId, { db: spy.db })),
    ).toStrictEqual({ pack: null, queued: 1 });
    expect(writes(spy), "writes").toEqual([]);
    expect(await snapshot(f)).toEqual(before);
  });
});

// ---- No pack -----------------------------------------------------------------

describe("M10-T9 GET /pack?peek=1 without a pack", () => {
  it("M10-T9-AC30: a waiting seat and a done draft answer {pack: null, queued: 0} and nothing is written", async () => {
    const f = await setup("nopack");
    await insertPickRows(env.DB, f.draftId, playOne(f, [], 0));
    await setTimer(f, 0, 1, null);
    expect(at((await dbState(f)).seats, 0).queue).toHaveLength(0);
    const before = await snapshot(f);
    const spy = spyD1(env.DB);
    expect(
      await okJson(await peek(at(f.players, 0), f.draftId, { db: spy.db })),
    ).toStrictEqual({ pack: null, queued: 0 });
    expect(writes(spy), "writes").toEqual([]);
    expect(await snapshot(f)).toEqual(before);

    const done = await setup("nopack_done", DUO2, { status: "done" });
    const doneBefore = await snapshot(done);
    for (let seatNo = 0; seatNo < DUO2.players; seatNo += 1) {
      const doneSpy = spyD1(env.DB);
      expect(
        await okJson(
          await peek(at(done.players, seatNo), done.draftId, {
            db: doneSpy.db,
          }),
          `done seat ${String(seatNo)}`,
        ),
      ).toStrictEqual({ pack: null, queued: 0 });
      expect(writes(doneSpy), `done seat ${String(seatNo)}`).toEqual([]);
    }
    expect(await snapshot(done)).toEqual(doneBefore);
  });
});

// ---- Guards and the query ----------------------------------------------------

describe("M10-T9 GET /pack?peek=1 guards", () => {
  it("M10-T9-AC30: the guards of GET /pack: 401 without a session, 404 for a missing draft and a non-member, 403 not_a_player, 409 draft_not_started", async () => {
    const f = await setup("guards");
    const before = await snapshot(f);

    await expectJsonError(
      await callApi(draftPath(f.draftId, "/pack?peek=1")),
      401,
      { error: "unauthorized" },
      "anonymous",
    );
    await expectJsonError(
      await peek(at(f.players, 0), crypto.randomUUID()),
      404,
      { error: "not_found" },
      "missing draft",
    );
    await expectJsonError(
      await peek(f.outsider, f.draftId),
      404,
      { error: "not_found" },
      "outsider",
    );
    await expectJsonError(
      await peek(f.member, f.draftId),
      403,
      { error: "not_a_player" },
      "member without a seat",
    );
    expect(await snapshot(f)).toEqual(before);

    const lobby = await setup("guards_lobby", TRI, { status: "lobby" });
    await expectJsonError(
      await peek(at(lobby.players, 0), lobby.draftId),
      409,
      { error: "draft_not_started" },
      "lobby",
    );
  });

  it("M10-T9-AC30: peek with a value other than 1 answers 400 invalid_request and opens nothing", async () => {
    const f = await setup("query");
    const player = at(f.players, 0);
    // A second session: the query check does not depend on the session.
    const laptop = await loginAs(player.username);
    for (const query of [
      "?peek=yes",
      "?peek=0",
      "?peek=",
      "?peek",
      "?peek=true",
      "?peek=01",
      "?peek=1%20",
    ]) {
      for (const user of [player, laptop]) {
        const spy = spyD1(env.DB);
        await expectJsonError(
          await peek(user, f.draftId, { db: spy.db, query }),
          400,
          { error: "invalid_request" },
          query,
        );
        expect(writes(spy), `${query}: writes`).toEqual([]);
      }
    }
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: null,
      opened_at: null,
    });
  });
});
