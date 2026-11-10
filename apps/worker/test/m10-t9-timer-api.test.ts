import {
  applyPick,
  PICK_TIMER_MS,
  pickTimerMs,
  type DraftConfig,
  type DraftState,
  type PickRecord,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import {
  isDraftPlayersUpdate,
  isPicksInsert,
  spyD1,
  type D1Spy,
} from "./helpers/d1-spy";
import {
  insertPickRows,
  readPickRows,
  type PickRow,
  type SeedCard,
} from "./helpers/draft-seed";
import { writeTimer } from "./helpers/timer-seed";
import {
  DUO2,
  TRI,
  at,
  call,
  cardByIdx,
  cardView,
  dbLog,
  dbState,
  draftPath,
  expectOk,
  head,
  okJson,
  replayInput,
  setupPoolDraft,
  stateOf,
  totalDecisions,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";
import { NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T9 part b1: opening the pack and the response
// shapes (M10-T9-AC9 to AC11; D-059, DEV-015).
//
// - GET /api/drafts/:id/pack with a head pack opens it:
//   draft_players.open_pick_no = seatPickNo and opened_at = server time.
//   Only the first open counts (rereads, also in parallel or from another
//   session, keep opened_at). No pack: nothing is written. A pack already
//   picked is never reopened, also by a read that lands after the pick
//   (guarded UPDATE: open_pick_no IS NULL OR open_pick_no < k, and no pick
//   with seat_pick_no = k).
// - With a pack the body also has openedAt, deadline = openedAt +
//   pickTimerMs(cards in the pack) (M10-T26), durationMs and now (server
//   time). {pack: null} stays as it is.
// - POST /picks answers {pack: null, picked: {seatPickNo, autopicked: false},
//   queued} (field names from the b1 plan; the card only says the answer has
//   no cards of the next pack and tells how many packs wait in the seat's
//   queue). The pick's batch sets opened_at back to NULL (open_pick_no
//   stays), so the next pack only opens, with its own 15 minutes, on GET
//   /pack.
//
// The server uses the real clock: time is moved by writing opened_at in the
// local D1, never by waiting. Parts b2 (autopick on expired packs) and c
// (cron) are not tested here, so every opened_at written by these tests is
// less than the time of its pack in the past (M10-T26: one minute per card).
//
// D1 is isolated per file, not per test (D-019): every fixture has its own
// tag in the user names.

const PREFIX = "m10t9b";
const MINUTE = 60_000;
// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;
// A time moved back by the test: well inside the time of a 4- or 5-card
// pack (M10-T26: 4 or 5 minutes).
const RUNNING_AGO = 3 * MINUTE;

type PackView = {
  round: number;
  pickNo: number;
  picksPerPass: number;
  cards: CardView[];
};

type OpenPackBody = {
  seatPickNo: number;
  pack: PackView;
  openedAt: number;
  deadline: number;
  // M10-T26-AC3: the total time of the pack.
  durationMs: number;
  now: number;
};

type PackBody = { pack: null } | OpenPackBody;

type PickedBody = {
  pack: null;
  picked: { seatPickNo: number; autopicked: boolean };
  queued: number;
};

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

// ---- Setup -------------------------------------------------------------------

function setup(
  tag: string,
  config: DraftConfig,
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
  const f = await setup(tag, TRI);
  const start = stateOf(f, []);
  let log: PickRecord[] = [];
  for (const seatNo of [1, 2]) {
    const tried = playOne(f, [], seatNo);
    if (at(stateOf(f, tried).seats, 0).queue.length === 2) {
      log = tried;
      break;
    }
  }
  expect(log.length, "a neighbour passes a pack to seat 0").toBeGreaterThan(0);
  expect(at(start.seats, 0).queue).toHaveLength(1);
  await insertPickRows(env.DB, f.draftId, log);
  expect(at((await dbState(f)).seats, 0).queue).toHaveLength(2);
  return f;
}

// ---- API ---------------------------------------------------------------------

function getPack(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/pack"));
}

function getPackVia(
  db: D1Database,
  user: TestUser,
  draftId: string,
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/pack"), { cookie: user.cookie }),
    {},
    { ...env, DB: db },
  );
}

function postPick(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return call(user, draftPath(draftId, "/picks"), {
    method: "POST",
    json: body,
  });
}

function postPickVia(
  db: D1Database,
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
    {},
    { ...env, DB: db },
  );
}

async function openPack(
  user: TestUser,
  draftId: string,
  label?: string,
): Promise<OpenPackBody> {
  const body = await okJson<PackBody>(await getPack(user, draftId), label);
  if (body.pack === null) {
    throw new Error(`${label ?? "GET /pack"}: expected a pack`);
  }
  return body;
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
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

// Moves the timer of a seat: the test's stand-in for time passing.
async function setTimer(
  f: PoolFixture,
  seatNo: number,
  openPickNo: number | null,
  openedAt: number | null,
): Promise<void> {
  await writeTimer(env.DB, f.draftId, seatNo, openPickNo, openedAt);
}

async function setTimeZone(user: TestUser, timeZone: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET timezone = ? WHERE id = ?")
    .bind(timeZone, user.userId)
    .run();
}

// Statements that write draft_players, alone or in a batch.
function draftPlayersWrites(spy: D1Spy) {
  return spy.calls.filter(
    (c) =>
      isDraftPlayersUpdate(c.sql) ||
      /\binsert\b[^(]*\binto\s+["`[]?draft_players\b/i.test(c.sql),
  );
}

function rowFields(row: PickRow) {
  return {
    seat_no: row.seat_no,
    seat_pick_no: row.seat_pick_no,
    slot: row.slot,
    round: row.round,
    pack_origin_seat: row.pack_origin_seat,
    pick_no: row.pick_no,
    card_idx: row.card_idx,
  };
}

function recordFields(rec: PickRecord) {
  return {
    seat_no: rec.seatNo,
    seat_pick_no: rec.seatPickNo,
    slot: rec.slot,
    round: rec.round,
    pack_origin_seat: rec.packOriginSeat,
    pick_no: rec.pickNo,
    card_idx: rec.cardIdx,
  };
}

// ---- Expected bodies ---------------------------------------------------------

// The M4-T2 part of /pack for the seat in `state` (without the timer).
function expectedPackPart(
  f: PoolFixture,
  state: DraftState,
  seatNo: number,
): { seatPickNo: number; pack: PackView } {
  const seat = at(state.seats, seatNo);
  const pack = seat.queue[0];
  if (pack === undefined) {
    throw new Error(`seat ${String(seatNo)} has no pack`);
  }
  const { packSize, picksPerPass } = f.config;
  return {
    seatPickNo: seat.decisions + 1,
    pack: {
      round: pack.round,
      pickNo: (packSize - pack.cards.length) / picksPerPass + 1,
      picksPerPass,
      cards: pack.cards.map((cardIdx) => cardView(cardByIdx(f, cardIdx))),
    },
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
    expect(numbers.has(card.cardIdx), `${label}: index ${card.cardIdx}`).toBe(
      false,
    );
  }
  expect(
    keys.filter((key) => /card/i.test(key)),
    `${label}: keys about cards`,
  ).toEqual([]);
}

// ---- AC9 ---------------------------------------------------------------------

describe("M10-T9 GET /pack opens the pack", () => {
  it("M10-T9-AC9: the first GET /pack opens the head pack: open_pick_no = seatPickNo, opened_at = server time; other seats stay closed", async () => {
    // Every seat has made one decision: the head pack is seatPickNo 2.
    const f = await setup("ac9_first", TRI, { decisions: TRI.players });
    for (let seatNo = 0; seatNo < TRI.players; seatNo += 1) {
      expect(await timerRow(f, seatNo)).toEqual({
        open_pick_no: null,
        opened_at: null,
      });
    }

    const before = Date.now();
    const res = await getPack(at(f.players, 0), f.draftId);
    const after = Date.now();
    const body = await okJson<PackBody>(res);
    expect(body.pack).not.toBeNull();
    if (body.pack === null) {
      return;
    }
    expect(body.seatPickNo).toBe(2);

    const row = await timerRow(f, 0);
    expect(row.open_pick_no).toBe(2);
    expect(row.opened_at).not.toBeNull();
    expectRecent(row.opened_at ?? 0, before, after);
    expect(row.opened_at).toBeGreaterThanOrEqual(before);
    expect(row.opened_at).toBeLessThanOrEqual(after);

    // Only the caller's seat is opened.
    for (const seatNo of [1, 2]) {
      expect(await timerRow(f, seatNo), `seat ${String(seatNo)}`).toEqual({
        open_pick_no: null,
        opened_at: null,
      });
    }
  });

  it("M10-T9-AC9: rereads, in parallel and from another device, keep the first opened_at", async () => {
    const f = await setup("ac9_reread", TRI);
    const phone = at(f.players, 0);
    // A second session of the same user: another device.
    const laptop = await loginAs(phone.username);
    expect(laptop.userId).toBe(phone.userId);
    expect(laptop.cookie).not.toBe(phone.cookie);

    // Four first reads at the same time, two per device.
    const bodies = await Promise.all(
      [phone, laptop, phone, laptop].map(async (user, i) =>
        okJson<PackBody>(await getPack(user, f.draftId), `read ${String(i)}`),
      ),
    );
    const opened = bodies.map((body) =>
      body.pack === null ? null : body.openedAt,
    );
    const row = await timerRow(f, 0);
    expect(row.open_pick_no).toBe(1);
    expect(row.opened_at).not.toBeNull();
    expect(opened).toEqual(bodies.map(() => row.opened_at));

    // Later rereads from both devices: opened_at does not move.
    for (const user of [laptop, phone]) {
      const again = await openPack(user, f.draftId, user.cookie);
      expect(again.openedAt).toBe(row.opened_at);
    }
    expect(await timerRow(f, 0)).toEqual(row);

    // Three minutes later (written in D1): a reread still keeps it.
    const openedAgo = Date.now() - RUNNING_AGO;
    await setTimer(f, 0, 1, openedAgo);
    const late = await openPack(laptop, f.draftId);
    expect(late.openedAt).toBe(openedAgo);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: openedAgo,
    });
  });

  it("M10-T9-AC9: without a pack in hand GET /pack opens nothing and writes nothing", async () => {
    // The first decision empties the picking seat's queue.
    const f = await setup("ac9_nopack", TRI);
    const log = playOne(f, [], 0);
    await insertPickRows(env.DB, f.draftId, log);
    expect(at((await dbState(f)).seats, 0).queue).toHaveLength(0);

    const spy = spyD1(env.DB);
    const res = await getPackVia(spy.db, at(f.players, 0), f.draftId);
    expect(await okJson(res)).toStrictEqual({ pack: null });
    expect(draftPlayersWrites(spy), "draft_players writes").toEqual([]);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: null,
      opened_at: null,
    });

    // The same after an opened and picked pack (open_pick_no stays 1,
    // opened_at is NULL): still nothing written.
    await setTimer(f, 0, 1, null);
    const again = spyD1(env.DB);
    expect(
      await okJson(await getPackVia(again.db, at(f.players, 0), f.draftId)),
    ).toStrictEqual({ pack: null });
    expect(draftPlayersWrites(again), "draft_players writes").toEqual([]);
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });

    // A done draft: no pack for anyone, nothing opened.
    const done = await setup("ac9_done", DUO2, { status: "done" });
    for (let seatNo = 0; seatNo < DUO2.players; seatNo += 1) {
      const doneSpy = spyD1(env.DB);
      expect(
        await okJson(
          await getPackVia(doneSpy.db, at(done.players, seatNo), done.draftId),
        ),
      ).toStrictEqual({ pack: null });
      expect(
        draftPlayersWrites(doneSpy),
        `done seat ${String(seatNo)}`,
      ).toEqual([]);
      expect(await timerRow(done, seatNo)).toEqual({
        open_pick_no: null,
        opened_at: null,
      });
    }
  });

  it("M10-T9-AC9: a read that lands after the pick does not reopen the picked pack", async () => {
    const f = await setupTwoPacksAtSeat0("ac9_late");
    const before = await dbState(f);
    expect(at(before.seats, 0).decisions).toBe(0);
    const log = await dbLog(f);
    // Seat 0's pick 1, committed by another request between the late read
    // of the log and its write of the timer (as commitPick leaves it:
    // opened_at NULL).
    const pickRows = playOne(f, log, 0).slice(log.length);
    let injected = false;
    const commitCompetingPick = async (real: D1Database): Promise<void> => {
      if (injected) {
        return;
      }
      injected = true;
      await insertPickRows(real, f.draftId, pickRows);
      await real
        .prepare(
          "UPDATE draft_players SET opened_at = NULL, deadline_at = NULL WHERE draft_id = ? AND seat_no = ?",
        )
        .bind(f.draftId, 0)
        .run();
    };
    const spy = spyD1(env.DB, {
      beforeStatement: async (sql, real) => {
        if (isDraftPlayersUpdate(sql)) {
          await commitCompetingPick(real);
        }
      },
      beforeBatch: async (sqls, real) => {
        if (sqls.some(isDraftPlayersUpdate)) {
          await commitCompetingPick(real);
        }
      },
    });

    const res = await getPackVia(spy.db, at(f.players, 0), f.draftId);
    expect(res.status).toBe(200);
    expect(injected, "the late read tried to open the pack").toBe(true);
    // Pick 1 is already made: it is not opened.
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: null,
      opened_at: null,
    });

    // The next read opens the next pack (seatPickNo 2), not pick 1.
    const next = await openPack(at(f.players, 0), f.draftId);
    expect(next.seatPickNo).toBe(2);
    const row = await timerRow(f, 0);
    expect(row.open_pick_no).toBe(2);
    expect(row.opened_at).toBe(next.openedAt);
  });
});

// ---- AC10 --------------------------------------------------------------------

describe("M10-T9 /pack response", () => {
  it("M10-T9-AC10: with a pack GET /pack adds openedAt, deadline = openedAt + pickTimerMs(cards) and now; the rest is as in M4-T2", async () => {
    const f = await setup("ac10_shape", TRI, { decisions: TRI.players });
    const state = await dbState(f);
    const player = at(f.players, 1);

    const before = Date.now();
    const res = await getPack(player, f.draftId);
    const after = Date.now();
    const body = await okJson<PackBody>(res);
    if (body.pack === null) {
      throw new Error("seat 1 should hold a pack");
    }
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
      ...expectedPackPart(f, state, 1),
      openedAt: body.openedAt,
      deadline: body.openedAt + pickTimerMs(body.pack.cards.length),
      durationMs: pickTimerMs(body.pack.cards.length),
      now: body.now,
    });
    expect(body.pack.cards).toHaveLength(4);
    expect(body.deadline - body.openedAt).toBe(4 * MINUTE);
    expect(PICK_TIMER_MS).toBe(15 * MINUTE);
    expectRecent(body.openedAt, before, after);
    expectRecent(body.now, before, after);
    expect(body.now).toBeGreaterThanOrEqual(body.openedAt);
    expect((await timerRow(f, 1)).opened_at).toBe(body.openedAt);

    // Three minutes later: openedAt and deadline from D1, now from the
    // server clock.
    const openedAt = Date.now() - RUNNING_AGO;
    await setTimer(f, 1, 2, openedAt);
    const before2 = Date.now();
    const later = await openPack(player, f.draftId);
    const after2 = Date.now();
    expect(later).toStrictEqual({
      ...expectedPackPart(f, state, 1),
      openedAt,
      deadline: openedAt + 4 * MINUTE,
      durationMs: 4 * MINUTE,
      now: later.now,
    });
    expect(later.now).toBeGreaterThanOrEqual(before2);
    expect(later.now).toBeLessThanOrEqual(after2);
    expect(later.deadline - later.now).toBeLessThanOrEqual(1 * MINUTE);
    expect(later.deadline - later.now).toBeGreaterThan(
      1 * MINUTE - CLOCK_SLACK_MS,
    );
  });

  it("M10-T9-AC10: {pack: null} is unchanged without a pack: a waiting seat and a done draft", async () => {
    const f = await setup("ac10_null", TRI);
    await insertPickRows(env.DB, f.draftId, playOne(f, [], 0));
    const waiting = await getPack(at(f.players, 0), f.draftId);
    expect(waiting.status).toBe(200);
    expect(await waiting.json()).toStrictEqual({ pack: null });

    const done = await setup("ac10_done", DUO2, { status: "done" });
    for (const player of done.players) {
      const res = await getPack(player, done.draftId);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ pack: null });
    }
  });
});

// ---- AC11 --------------------------------------------------------------------

describe("M10-T9 POST /picks does not open the next pack", () => {
  it("M10-T9-AC11: POST /picks answers {pack: null, picked, queued} with no card of the next pack, and the next pack stays closed until GET /pack", async () => {
    const f = await setupTwoPacksAtSeat0("ac11_picked");
    const player = at(f.players, 0);
    const opened = await openPack(player, f.draftId);
    expect(opened.seatPickNo).toBe(1);
    // Opened three minutes ago: a pick before the deadline.
    await setTimer(f, 0, 1, Date.now() - RUNNING_AGO);

    const log = await dbLog(f);
    const request = {
      seatPickNo: 1,
      cardIdxs: [at(opened.pack.cards, 1).cardIdx],
    };
    const outcome = expectOk(
      applyPick(replayInput(f, log), { seatNo: 0, ...request }, 0),
    );
    const queued = at(outcome.state.seats, 0).queue.length;
    expect(queued, "one more pack waits at seat 0").toBe(1);

    const spy = spyD1(env.DB);
    const res = await postPickVia(spy.db, player, f.draftId, request);
    const body = await okJson<PickedBody>(res);
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: false },
      queued: 1,
    });
    // Neither the next pack's cards nor any other card.
    expectNoCards(body, f.cards, "POST /picks");

    // The pick works as in M4-T2: the engine rows, in one batch.
    const added = (await readPickRows(env.DB, f.draftId)).slice(log.length);
    expect(added.map(rowFields)).toEqual(outcome.rows.map(recordFields));
    const inserts = spy.calls.filter((c) => isPicksInsert(c.sql));
    expect(inserts.length).toBeGreaterThan(0);
    const batchIds = new Set(inserts.map((c) => c.batch));
    expect(batchIds.size).toBe(1);
    expect([...batchIds][0]).not.toBeNull();

    // The same batch clears opened_at; open_pick_no stays (DEV-015).
    const timerWrites = spy.calls.filter((c) => isDraftPlayersUpdate(c.sql));
    expect(
      timerWrites.some((c) => batchIds.has(c.batch)),
      "opened_at cleared in the pick's batch",
    ).toBe(true);
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });

    // The next pack gets its own time (one minute per card) from GET /pack.
    const before = Date.now();
    const next = await openPack(player, f.draftId);
    const after = Date.now();
    expect(next.seatPickNo).toBe(2);
    expect(next.openedAt).toBeGreaterThanOrEqual(before);
    expect(next.openedAt).toBeLessThanOrEqual(after);
    expect(next.deadline).toBe(
      next.openedAt + pickTimerMs(next.pack.cards.length),
    );
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 2,
      opened_at: next.openedAt,
    });
  });

  it("M10-T9-AC11: queued is 0 when the seat waits, also on the last pick of the draft", async () => {
    // A first pick that empties the seat's queue, without a GET /pack
    // before it (as in M4-T2).
    const f = await setup("ac11_waits", TRI);
    const state = await dbState(f);
    const res = await postPick(at(f.players, 0), f.draftId, {
      seatPickNo: 1,
      cardIdxs: [at(head(state, 0), 0)],
    });
    const body = await okJson<PickedBody>(res);
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: false },
      queued: 0,
    });
    expectNoCards(body, f.cards, "first pick");

    // The last manual decision of a pick-2 draft (M10-T26-AC2: the last 2
    // cards of every pack are forced and picked by the server, which then
    // ends the draft). 9 decisions played: seat 1 holds its 4-card pack.
    const total = totalDecisions(DUO2);
    const last = await setup("ac11_last", DUO2, {
      decisions: total - DUO2.players - 1,
    });
    const lastState = await dbState(last);
    const seatNo = lastState.seats.findIndex(
      (seat) => (seat.queue[0]?.cards.length ?? 0) > DUO2.picksPerPass,
    );
    expect(seatNo).toBeGreaterThanOrEqual(0);
    const opened = await openPack(at(last.players, seatNo), last.draftId);
    const seatPickNo = total / DUO2.players - 1;
    expect(opened.seatPickNo).toBe(seatPickNo);
    const chosen = opened.pack.cards
      .slice(0, DUO2.picksPerPass)
      .map((card) => card.cardIdx);
    const lastBody = await okJson<PickedBody>(
      await postPick(at(last.players, seatNo), last.draftId, {
        seatPickNo,
        cardIdxs: chosen,
      }),
    );
    expect(lastBody).toStrictEqual({
      pack: null,
      picked: { seatPickNo, autopicked: false },
      queued: 0,
    });
    expect((await dbState(last)).status).toBe("done");
    expect(await timerRow(last, seatNo)).toEqual({
      open_pick_no: seatPickNo,
      opened_at: null,
    });
  });

  it("M10-T9-AC11: the timer does not stop at night", async () => {
    const f = await setup("ac11_night", TRI);
    const player = at(f.players, 0);
    await setTimeZone(player, zoneWithLocalHour(NIGHT_HOUR));

    const opened = await openPack(player, f.draftId);
    expect(typeof opened.openedAt, "openedAt at night").toBe("number");
    expect(typeof opened.deadline, "deadline at night").toBe("number");
    expect(opened.deadline).toBe(opened.openedAt + 5 * MINUTE);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: opened.openedAt,
    });

    // Three minutes later, still at night: two minutes left (5-card pack).
    const openedAt = Date.now() - RUNNING_AGO;
    await setTimer(f, 0, 1, openedAt);
    const later = await openPack(player, f.draftId);
    expect(later.deadline).toBe(openedAt + 5 * MINUTE);
    expect(later.deadline - later.now).toBeLessThanOrEqual(2 * MINUTE);
  });
});
