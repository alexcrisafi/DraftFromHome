import {
  applyPick,
  autopickChoice,
  PICK_TIMER_MS,
  pickTimerMs,
  type AutopickCard,
  type DraftConfig,
  type PickRecord,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { safeName } from "../src/notify/messages";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type TestUser,
} from "./helpers/auth";
import {
  isDraftPlayersUpdate,
  isDraftsUpdate,
  isMatchesInsert,
  isPicksInsert,
  spyD1,
  type D1Spy,
} from "./helpers/d1-spy";
import {
  appBaseUrl,
  captureLogs,
  discordRecorder,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  type CapturedLog,
  type StoredMessage,
} from "./helpers/discord-channel";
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
  totalDecisions,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T9 part b2: the autopick endpoint, the autopick in
// GET /pack, the commit, exactly once, the channel message and no card data
// out (M10-T9-AC12 to AC17; D-059, A-058, A-059, A-042, DEV-015).
//
// Contract (b2 plan):
// - POST /api/drafts/:id/autopick, body z.strictObject({seatPickNo}). The
//   checks of M4-T2 first (401, 404 not_found for a missing draft or a
//   non-member, 409 draft_not_started, 403 not_a_player, 400
//   invalid_request), then in order: 409 draft_done, 409 stale_pick, 409
//   no_pack (engine codes as in M4-T2), 409 {error: "pack_not_opened"}, 409
//   {error: "timer_not_expired", deadline, now}. Nothing is written in any
//   of these cases. After the deadline (server clock): the autopick, and 200
//   {pack: null, picked: {seatPickNo, autopicked: true}, queued}.
// - GET /pack with the head pack opened and expired autopicks first and
//   answers that same body; no card of the expired pack is in it. When the
//   autopick loses the race to another decision, it still answers that body
//   and does not open the next pack.
// - The autopick uses commitPick: rows equal to a manual pick of the cards
//   of autopickChoice(state, seat, cube cards, draft seed), one batch with
//   opened_at = NULL, done counted in SQL and the matches at the last
//   decision; created_at is the time of the autopick.
// - Exactly once: one decision and one «tempo scaduto» message, whatever
//   races. A manual pick after the deadline but before the autopick is a
//   normal pick (A-058).
// - The message: «Tempo scaduto per **<name>** nel draft **<draft>**: l'app
//   ha scelto al suo posto.» + the link, nobody mentioned, before the round
//   notices of M10-T4, silent at night; a failed webhook keeps the pick.
//
// The server uses the real clock: time is moved by writing opened_at in the
// local D1 (now − 16 min for an expired pack, now − 4 min for a running
// 5-card one, M10-T26), never by waiting. D1 and the Discord fake's message
// list are shared by the whole file (D-019): every fixture has its own tag
// and webhook.

const PREFIX = "m10t9ap";
const MINUTE = 60_000;
const CLOCK_SLACK_MS = 5_000;
const EXPIRED_AGO = 16 * MINUTE;
// 1 minute before the deadline of a 5-card pack (M10-T26: 5 minutes).
const RUNNING_AGO = 4 * MINUTE;
const SUPPRESS_NOTIFICATIONS = 4096;
const AUTOPICK_TEXT = "Tempo scaduto per ";
const DRAFT_NAME = "Cubo di Natale";

type PickedBody = {
  pack: null;
  picked: { seatPickNo: number; autopicked: boolean };
  queued: number;
};

type OpenPackBody = {
  seatPickNo: number;
  pack: {
    round: number;
    pickNo: number;
    picksPerPass: number;
    cards: CardView[];
  };
  openedAt: number;
  deadline: number;
  now: number;
};

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

// ---- Setup -------------------------------------------------------------------

type Fixture = PoolFixture & {
  // Elo written in cube_cards for every card.
  elos: Map<number, number>;
  // The linked webhook, or null without a channel.
  webhookId: string | null;
};

type SetupOptions = PoolSetupOptions & {
  channel?: boolean;
  // Local hour of every player (default: day).
  hours?: readonly number[];
};

// Elo values that differ from the card order, so the autopick is not "the
// first cards of the pack".
function eloOf(cardIdx: number): number {
  return 1000 + ((cardIdx * 7919) % 997);
}

async function setup(
  tag: string,
  config: DraftConfig,
  options: SetupOptions = {},
): Promise<Fixture> {
  const f = await setupPoolDraft(PREFIX, tag, config, options);
  const elos = new Map(
    f.cards.map((card) => [card.cardIdx, eloOf(card.cardIdx)]),
  );
  const update = env.DB.prepare(
    "UPDATE cube_cards SET elo = ? WHERE draft_id = ? AND card_idx = ?",
  );
  await env.DB.batch(
    f.cards.map((card) =>
      update.bind(elos.get(card.cardIdx) ?? null, f.draftId, card.cardIdx),
    ),
  );
  await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
    .bind(DRAFT_NAME, f.draftId)
    .run();
  for (const [i, player] of f.players.entries()) {
    await setTimeZone(
      player,
      zoneWithLocalHour(options.hours?.[i] ?? DAY_HOUR),
    );
  }
  const webhookId =
    options.channel === true ? await linkChannel(f.member, f.groupId) : null;
  return { ...f, elos, webhookId };
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

async function setDisplayName(user: TestUser, name: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(name, user.userId)
    .run();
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

// A TRI draft where seat 0 holds two packs.
async function setupTwoPacksAtSeat0(
  tag: string,
  options: SetupOptions = {},
): Promise<Fixture> {
  const f = await setup(tag, TRI, options);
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

// ---- Engine expectations -----------------------------------------------------

function autopickCards(f: Fixture): AutopickCard[] {
  return f.cards.map((card) => ({
    cardIdx: card.cardIdx,
    elo: f.elos.get(card.cardIdx) ?? null,
    colors: card.colors,
    typeLine: card.typeLine,
  }));
}

type ExpectedAutopick = {
  seatPickNo: number;
  choice: number[];
  rows: PickRecord[];
  queued: number;
};

// What the autopick of `seatNo` on top of `log` must write.
function expectedAutopick(
  f: Fixture,
  log: readonly PickRecord[],
  seatNo: number,
): ExpectedAutopick {
  const state = stateOf(f, log);
  const seatPickNo = at(state.seats, seatNo).decisions + 1;
  const choice = expectOk(
    autopickChoice(state, seatNo, autopickCards(f), f.seed),
  );
  const outcome = expectOk(
    applyPick(replayInput(f, log), { seatNo, seatPickNo, cardIdxs: choice }, 0),
  );
  return {
    seatPickNo,
    choice,
    rows: [...outcome.rows],
    queued: at(outcome.state.seats, seatNo).queue.length,
  };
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

// ---- API ---------------------------------------------------------------------

function autopickRequest(
  user: TestUser,
  draftId: string,
  body: unknown,
): Request {
  return apiRequest(draftPath(draftId, "/autopick"), {
    method: "POST",
    cookie: user.cookie,
    json: body,
  });
}

function postAutopick(
  user: TestUser,
  draftId: string,
  body: unknown,
  deps: AppDeps = {},
  db: D1Database = env.DB,
): Promise<Response> {
  return callApp(autopickRequest(user, draftId, body), deps, {
    ...env,
    DB: db,
  });
}

function pickRequest(user: TestUser, draftId: string, body: unknown): Request {
  return apiRequest(draftPath(draftId, "/picks"), {
    method: "POST",
    cookie: user.cookie,
    json: body,
  });
}

function postPick(
  user: TestUser,
  draftId: string,
  body: unknown,
  db: D1Database = env.DB,
): Promise<Response> {
  return callApp(pickRequest(user, draftId, body), {}, { ...env, DB: db });
}

function getPack(
  user: TestUser,
  draftId: string,
  db: D1Database = env.DB,
  deps: AppDeps = {},
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/pack"), { cookie: user.cookie }),
    deps,
    { ...env, DB: db },
  );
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

async function setTimer(
  f: PoolFixture,
  seatNo: number,
  openPickNo: number | null,
  openedAt: number | null,
): Promise<void> {
  await writeTimer(env.DB, f.draftId, seatNo, openPickNo, openedAt);
}

// Opens the pack `seatPickNo` of the seat 16 minutes ago: expired.
async function expire(
  f: PoolFixture,
  seatNo: number,
  seatPickNo: number,
): Promise<number> {
  const openedAt = Date.now() - EXPIRED_AGO;
  await setTimer(f, seatNo, seatPickNo, openedAt);
  return openedAt;
}

async function draftStatus(draftId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status;
}

async function matchCount(draftId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM matches WHERE draft_id = ?",
  )
    .bind(draftId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Every statement that writes D1.
function writes(spy: D1Spy) {
  return spy.calls.filter((c) =>
    /^\s*(insert|update|delete|replace)\b/i.test(c.sql),
  );
}

// Snapshot of what an autopick may change.
async function snapshot(f: PoolFixture) {
  const timers = await env.DB.prepare(
    "SELECT seat_no, open_pick_no, opened_at FROM draft_players WHERE draft_id = ? ORDER BY seat_no",
  )
    .bind(f.draftId)
    .all();
  return {
    picks: await readPickRows(env.DB, f.draftId),
    timers: timers.results,
    status: await draftStatus(f.draftId),
    matches: await matchCount(f.draftId),
  };
}

// The decision of `seatNo` number `seatPickNo` in D1.
async function decisionRows(
  f: PoolFixture,
  seatNo: number,
  seatPickNo: number,
): Promise<PickRow[]> {
  return (await readPickRows(env.DB, f.draftId)).filter(
    (row) => row.seat_no === seatNo && row.seat_pick_no === seatPickNo,
  );
}

// ---- Card leaks --------------------------------------------------------------

// No card of `cards` in the body, by name or by index (any number equal to a
// card index), and no key about cards.
function expectNoCards(
  body: unknown,
  cards: readonly SeedCard[],
  label: string,
  { keys = true }: { keys?: boolean } = {},
): void {
  const text = JSON.stringify(body);
  const numbers = new Set<number>();
  const keyNames: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "number") {
      numbers.add(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        keyNames.push(key);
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
  if (keys) {
    expect(
      keyNames.filter((key) => /card/i.test(key)),
      `${label}: keys about cards`,
    ).toEqual([]);
  }
}

// No name or index of `cards` in a text (a log line, a message).
function expectTextWithoutCards(
  text: string,
  cards: readonly SeedCard[],
  label: string,
): void {
  for (const card of cards) {
    expect(text, `${label}: name ${card.name}`).not.toContain(card.name);
    expect(
      new RegExp(`(?<![\\w.])${String(card.cardIdx)}(?![\\w.])`).test(text),
      `${label}: index ${card.cardIdx} in ${text}`,
    ).toBe(false);
  }
}

function chosenCards(f: PoolFixture, choice: readonly number[]): SeedCard[] {
  return choice.map((cardIdx) => cardByIdx(f, cardIdx));
}

function autopickMessages(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => m.content.startsWith(AUTOPICK_TEXT));
}

function expectedAutopickText(f: PoolFixture, name: string): string {
  return `Tempo scaduto per **${name}** nel draft **${DRAFT_NAME}**: l'app ha scelto al suo posto. [Apri il draft](${appBaseUrl()}/d/${f.draftId})`;
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

const STALE = { error: "stale_pick", code: "STALE_PICK" };

function parseOrText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// ---- AC12 --------------------------------------------------------------------

describe("M10-T9 POST /autopick", () => {
  it("M10-T9-AC12: after the deadline POST /autopick picks for the seat and answers 200 like POST /picks, with autopicked true", async () => {
    const f = await setupTwoPacksAtSeat0("ac12_ok");
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    expect(expected.seatPickNo).toBe(1);
    await expire(f, 0, 1);

    const res = await postAutopick(at(f.players, 0), f.draftId, {
      seatPickNo: 1,
    });
    const body = await okJson<PickedBody>(res);
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: true },
      queued: expected.queued,
    });
    expect(expected.queued).toBe(1);
    expectNoCards(body, f.cards, "POST /autopick");

    const added = (await readPickRows(env.DB, f.draftId)).slice(log.length);
    expect(added.map(rowFields)).toEqual(expected.rows.map(recordFields));
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });
  });

  it("M10-T9-AC12: before the deadline 409 timer_not_expired with deadline and now from the server clock; nothing written", async () => {
    const f = await setup("ac12_running", TRI);
    const openedAt = Date.now() - RUNNING_AGO;
    await setTimer(f, 0, 1, openedAt);
    const before = await snapshot(f);

    const spy = spyD1(env.DB);
    const t0 = Date.now();
    const res = await postAutopick(
      at(f.players, 0),
      f.draftId,
      { seatPickNo: 1 },
      {},
      spy.db,
    );
    const t1 = Date.now();
    const text = await res.text();
    expect(res.status, text).toBe(409);
    const body = JSON.parse(text) as {
      error: string;
      deadline: number;
      now: number;
    };
    expect(body).toStrictEqual({
      error: "timer_not_expired",
      deadline: openedAt + pickTimerMs(TRI.packSize),
      now: body.now,
    });
    expect(body.now).toBeGreaterThanOrEqual(t0);
    expect(body.now).toBeLessThanOrEqual(t1);
    expect(body.deadline - body.now).toBeGreaterThan(0);
    expect(body.deadline - body.now).toBeLessThanOrEqual(
      1 * MINUTE + CLOCK_SLACK_MS,
    );

    expect(writes(spy), "writes").toEqual([]);
    expect(await snapshot(f)).toEqual(before);
  });

  it("M10-T9-AC12: a pack never opened answers 409 pack_not_opened; nothing written", async () => {
    // Seat 0 holds pack 2 after one decision of every seat.
    const f = await setup("ac12_closed", TRI, { decisions: TRI.players });
    expect(at((await dbState(f)).seats, 0).queue.length).toBeGreaterThan(0);
    const cases: [string, number | null, number | null][] = [
      ["never opened", null, null],
      ["the previous pack opened and picked", 1, null],
      ["the previous pack still marked open", 1, Date.now() - EXPIRED_AGO],
      ["this pack with opened_at cleared", 2, null],
    ];
    for (const [label, openPickNo, openedAt] of cases) {
      await setTimer(f, 0, openPickNo, openedAt);
      const before = await snapshot(f);
      const spy = spyD1(env.DB);
      await expectJsonError(
        await postAutopick(
          at(f.players, 0),
          f.draftId,
          { seatPickNo: 2 },
          {},
          spy.db,
        ),
        409,
        { error: "pack_not_opened" },
        label,
      );
      expect(writes(spy), `${label}: writes`).toEqual([]);
      expect(await snapshot(f), label).toEqual(before);
    }
  });

  it("M10-T9-AC12: an old or future seatPickNo answers 409 stale_pick, before the timer checks; nothing written", async () => {
    const f = await setup("ac12_stale", TRI, { decisions: TRI.players });
    // Seat 0 is at decision 2. Expired, running and closed timers alike.
    const timers: [string, number | null, number | null][] = [
      ["expired", 2, Date.now() - EXPIRED_AGO],
      ["running", 2, Date.now() - RUNNING_AGO],
      ["closed", null, null],
    ];
    for (const [timerLabel, openPickNo, openedAt] of timers) {
      await setTimer(f, 0, openPickNo, openedAt);
      for (const seatPickNo of [1, 3, 99]) {
        const label = `${timerLabel}, seatPickNo ${String(seatPickNo)}`;
        const before = await snapshot(f);
        const spy = spyD1(env.DB);
        await expectJsonError(
          await postAutopick(
            at(f.players, 0),
            f.draftId,
            { seatPickNo },
            {},
            spy.db,
          ),
          409,
          STALE,
          label,
        );
        expect(writes(spy), `${label}: writes`).toEqual([]);
        expect(await snapshot(f), label).toEqual(before);
      }
    }
  });

  it("M10-T9-AC12: without a pack 409 no_pack, in a done draft 409 draft_done, before the other checks; nothing written", async () => {
    const f = await setup("ac12_nopack", TRI);
    await insertPickRows(env.DB, f.draftId, playOne(f, [], 0));
    expect(at((await dbState(f)).seats, 0).queue).toHaveLength(0);
    // Not opened (and even with a stale expired timer row): no_pack first.
    for (const [openPickNo, openedAt] of [
      [null, null],
      [2, Date.now() - EXPIRED_AGO],
    ] as const) {
      await setTimer(f, 0, openPickNo, openedAt);
      const before = await snapshot(f);
      const spy = spyD1(env.DB);
      await expectJsonError(
        await postAutopick(
          at(f.players, 0),
          f.draftId,
          { seatPickNo: 2 },
          {},
          spy.db,
        ),
        409,
        { error: "no_pack", code: "NO_PACK" },
        `timer ${String(openPickNo)}`,
      );
      expect(writes(spy)).toEqual([]);
      expect(await snapshot(f)).toEqual(before);
    }

    const done = await setup("ac12_done", DUO2, { status: "done" });
    const last = totalDecisions(DUO2) / DUO2.players;
    for (const seatPickNo of [1, last, last + 1]) {
      const before = await snapshot(done);
      const spy = spyD1(env.DB);
      await expectJsonError(
        await postAutopick(
          at(done.players, 0),
          done.draftId,
          { seatPickNo },
          {},
          spy.db,
        ),
        409,
        { error: "draft_done", code: "DRAFT_DONE" },
        `done, seatPickNo ${String(seatPickNo)}`,
      );
      expect(writes(spy)).toEqual([]);
      expect(await snapshot(done)).toEqual(before);
    }
  });

  it("M10-T9-AC12: only for the player: 401, 404 for a missing draft and a non-member, 403 not_a_player, 409 draft_not_started; nothing written", async () => {
    const f = await setup("ac12_who", TRI);
    await expire(f, 0, 1);
    const before = await snapshot(f);
    const body = { seatPickNo: 1 };

    await expectJsonError(
      await callApi(draftPath(f.draftId, "/autopick"), {
        method: "POST",
        json: body,
      }),
      401,
      { error: "unauthorized" },
      "anonymous",
    );
    await expectJsonError(
      await postAutopick(at(f.players, 0), crypto.randomUUID(), body),
      404,
      { error: "not_found" },
      "missing draft",
    );
    await expectJsonError(
      await postAutopick(f.outsider, f.draftId, body),
      404,
      { error: "not_found" },
      "outsider",
    );
    await expectJsonError(
      await postAutopick(f.member, f.draftId, body),
      403,
      { error: "not_a_player" },
      "member without a seat",
    );
    expect(await snapshot(f)).toEqual(before);

    for (const status of ["setup", "lobby"] as const) {
      const g = await setup(`ac12_${status}`, TRI, { status });
      await expectJsonError(
        await postAutopick(at(g.players, 0), g.draftId, body),
        409,
        { error: "draft_not_started" },
        status,
      );
    }
  });

  it("M10-T9-AC12: strict body: unknown keys, a client clock, a seat or cards answer 400 invalid_request; nothing written", async () => {
    const f = await setup("ac12_body", TRI);
    await expire(f, 0, 1);
    const before = await snapshot(f);
    const player = at(f.players, 0);

    await expectJsonError(
      await call(player, draftPath(f.draftId, "/autopick"), {
        method: "POST",
        rawBody: "{not json",
      }),
      400,
      { error: "invalid_request" },
      "malformed JSON",
    );
    const bodies: [string, unknown][] = [
      ["null", null],
      ["array", [1]],
      ["empty object", {}],
      ["string seatPickNo", { seatPickNo: "1" }],
      ["zero seatPickNo", { seatPickNo: 0 }],
      ["fractional seatPickNo", { seatPickNo: 1.5 }],
      [
        "with cardIdxs",
        { seatPickNo: 1, cardIdxs: [at(head(await dbState(f), 0), 0)] },
      ],
      ["with a seat", { seatPickNo: 1, seatNo: 1 }],
      [
        "with a client clock",
        { seatPickNo: 1, now: Date.now() + PICK_TIMER_MS },
      ],
    ];
    for (const [label, json] of bodies) {
      const spy = spyD1(env.DB);
      await expectJsonError(
        await postAutopick(player, f.draftId, json, {}, spy.db),
        400,
        { error: "invalid_request" },
        label,
      );
      expect(writes(spy), `${label}: writes`).toEqual([]);
    }
    expect(await snapshot(f)).toEqual(before);
  });
});

// ---- AC13 --------------------------------------------------------------------

describe("M10-T9 GET /pack with an expired pack", () => {
  it("M10-T9-AC13: GET /pack on an opened and expired pack autopicks first and answers like after a pick, without the pack's cards", async () => {
    const f = await setupTwoPacksAtSeat0("ac13_expired");
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    const expiredCards = head(stateOf(f, log), 0).map((i) => cardByIdx(f, i));
    await expire(f, 0, 1);

    const res = await getPack(at(f.players, 0), f.draftId);
    const body = await okJson<PickedBody>(res);
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: true },
      queued: 1,
    });
    // Neither the expired pack nor any other card.
    expectNoCards(body, expiredCards, "GET /pack expired");
    expectNoCards(body, f.cards, "GET /pack expired, any card");

    const added = (await readPickRows(env.DB, f.draftId)).slice(log.length);
    expect(added.map(rowFields)).toEqual(expected.rows.map(recordFields));
    // The next pack is not opened by this read.
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });

    // The next read opens pack 2 with its own time (one minute per card).
    const t0 = Date.now();
    const next = await okJson<OpenPackBody>(
      await getPack(at(f.players, 0), f.draftId),
    );
    expect(next.seatPickNo).toBe(2);
    expectRecent(next.openedAt, t0, Date.now());
    expect(next.deadline).toBe(
      next.openedAt + pickTimerMs(next.pack.cards.length),
    );
  });

  it("M10-T9-AC13: the last pack of a seat: GET /pack autopicks and answers queued 0", async () => {
    const f = await setup("ac13_last", TRI);
    const expected = expectedAutopick(f, [], 0);
    expect(expected.queued).toBe(0);
    await expire(f, 0, 1);
    const body = await okJson<PickedBody>(
      await getPack(at(f.players, 0), f.draftId),
    );
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: true },
      queued: 0,
    });
    expectNoCards(body, f.cards, "GET /pack");
    expect((await decisionRows(f, 0, 1)).map(rowFields)).toEqual(
      expected.rows.map(recordFields),
    );
    // A reread finds nothing to open.
    expect(
      await okJson(await getPack(at(f.players, 0), f.draftId)),
    ).toStrictEqual({ pack: null });
  });

  it("M10-T9-AC13: when another decision wins the race, GET /pack still answers the picked body, with no cards, and does not open the next pack", async () => {
    const f = await setupTwoPacksAtSeat0("ac13_conflict");
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    // A manual pick of a card the autopick would not take.
    const manualCard = head(stateOf(f, log), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    await expire(f, 0, 1);

    let injected = false;
    let injectedStatus: number | undefined;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          const manual = await postPick(at(f.players, 0), f.draftId, {
            seatPickNo: 1,
            cardIdxs: [manualCard],
          });
          injectedStatus = manual.status;
        }
      },
    });
    const res = await getPack(at(f.players, 0), f.draftId, spy.db);
    expect(injected, "the autopick reached its commit").toBe(true);
    expect(injectedStatus, "the competing request").toBe(200);
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const body = JSON.parse(text) as PickedBody;
    expect(body.pack).toBeNull();
    expect(body.picked.seatPickNo).toBe(1);
    expect(Object.keys(body).sort()).toEqual(["pack", "picked", "queued"]);
    expectNoCards(body, f.cards, "GET /pack after the race");

    // One decision: the manual one. The next pack stays closed.
    expect((await decisionRows(f, 0, 1)).map((r) => r.card_idx)).toEqual([
      manualCard,
    ]);
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });
  });
});

// ---- AC14 --------------------------------------------------------------------

describe("M10-T9 autopick commit", () => {
  it("M10-T9-AC14: POST /autopick writes the autopickChoice rows, like a manual pick, in one batch that also clears opened_at; created_at is the time of the autopick", async () => {
    // Pick 2: two cards per decision.
    const f = await setup("ac14_batch", DUO2, { decisions: DUO2.players });
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 1);
    expect(expected.choice).toHaveLength(DUO2.picksPerPass);
    // Not just the first cards of the pack.
    expect(expected.choice).not.toEqual(
      head(stateOf(f, log), 1).slice(0, DUO2.picksPerPass),
    );
    await expire(f, 1, expected.seatPickNo);

    const spy = spyD1(env.DB);
    const t0 = Date.now();
    const res = await postAutopick(
      at(f.players, 1),
      f.draftId,
      { seatPickNo: expected.seatPickNo },
      {},
      spy.db,
    );
    const t1 = Date.now();
    await okJson(res);

    const added = (await readPickRows(env.DB, f.draftId)).slice(log.length);
    expect(added.map(rowFields)).toEqual(expected.rows.map(recordFields));
    for (const row of added) {
      expect(row.created_at).toBeGreaterThanOrEqual(t0);
      expect(row.created_at).toBeLessThanOrEqual(t1);
    }

    const inserts = spy.calls.filter((c) => isPicksInsert(c.sql));
    expect(inserts).toHaveLength(DUO2.picksPerPass);
    const batchIds = new Set(inserts.map((c) => c.batch));
    expect(batchIds.size, "one batch").toBe(1);
    const [batch] = [...batchIds];
    expect(batch, "inside a batch").not.toBeNull();
    const inBatch = spy.calls.filter((c) => c.batch === batch);
    expect(
      inBatch.some((c) => isDraftPlayersUpdate(c.sql)),
      "opened_at cleared in the same batch",
    ).toBe(true);
    expect(
      inBatch.some((c) => isDraftsUpdate(c.sql)),
      "done counted in the same batch",
    ).toBe(true);
    expect(await timerRow(f, 1)).toEqual({
      open_pick_no: expected.seatPickNo,
      opened_at: null,
    });
  });

  it("M10-T9-AC14: the autopick of the last decision ends the draft and creates the matches in its batch", async () => {
    const total = totalDecisions(DUO2);
    const f = await setup("ac14_last", DUO2, { decisions: total - 1 });
    const log = await dbLog(f);
    const state = stateOf(f, log);
    const seatNo = state.seats.findIndex((seat) => seat.queue.length > 0);
    expect(seatNo).toBeGreaterThanOrEqual(0);
    const expected = expectedAutopick(f, log, seatNo);
    expect(expected.seatPickNo).toBe(total / DUO2.players);
    await expire(f, seatNo, expected.seatPickNo);
    expect(await matchCount(f.draftId)).toBe(0);

    const spy = spyD1(env.DB);
    const body = await okJson<PickedBody>(
      await postAutopick(
        at(f.players, seatNo),
        f.draftId,
        { seatPickNo: expected.seatPickNo },
        {},
        spy.db,
      ),
    );
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: expected.seatPickNo, autopicked: true },
      queued: 0,
    });
    expect(await draftStatus(f.draftId)).toBe("done");
    expect(await matchCount(f.draftId)).toBeGreaterThan(0);
    const insertBatch = spy.calls.find((c) => isPicksInsert(c.sql))?.batch;
    expect(insertBatch).not.toBeNull();
    expect(
      spy.calls.some((c) => isMatchesInsert(c.sql) && c.batch === insertBatch),
      "matches in the pick's batch",
    ).toBe(true);
    expect(await timerRow(f, seatNo)).toEqual({
      open_pick_no: expected.seatPickNo,
      opened_at: null,
    });
  });

  it("M10-T9-AC14: the autopick of GET /pack writes the same rows in one batch with opened_at cleared", async () => {
    const f = await setup("ac14_pack", TRI, { decisions: TRI.players });
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 2);
    await expire(f, 2, expected.seatPickNo);

    const spy = spyD1(env.DB);
    const t0 = Date.now();
    await okJson(await getPack(at(f.players, 2), f.draftId, spy.db));
    const t1 = Date.now();
    const added = (await readPickRows(env.DB, f.draftId)).slice(log.length);
    expect(added.map(rowFields)).toEqual(expected.rows.map(recordFields));
    for (const row of added) {
      expectRecent(row.created_at, t0, t1);
    }
    const inserts = spy.calls.filter((c) => isPicksInsert(c.sql));
    const batchIds = new Set(inserts.map((c) => c.batch));
    expect(batchIds.size).toBe(1);
    const [batch] = [...batchIds];
    expect(batch).not.toBeNull();
    expect(
      spy.calls.some((c) => c.batch === batch && isDraftPlayersUpdate(c.sql)),
    ).toBe(true);
    expect((await timerRow(f, 2)).opened_at).toBeNull();
  });
});

// ---- AC15 --------------------------------------------------------------------

describe("M10-T9 autopick exactly once", () => {
  it("M10-T9-AC15: autopick against a late manual pick, the manual one first: the autopick gets 409 stale_pick and sends no message", async () => {
    const f = await setup("ac15_manual_wins", TRI, { channel: true });
    const hook = hookOf(f);
    const expected = expectedAutopick(f, [], 0);
    const manualCard = head(stateOf(f, []), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    let injected = false;
    let injectedStatus: number | undefined;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          const manual = await postPick(at(f.players, 0), f.draftId, {
            seatPickNo: 1,
            cardIdxs: [manualCard],
          });
          injectedStatus = manual.status;
        }
      },
    });
    const res = await postAutopick(
      at(f.players, 0),
      f.draftId,
      { seatPickNo: 1 },
      {},
      spy.db,
    );
    expect(injected, "the first request reached its commit").toBe(true);
    expect(injectedStatus, "the competing request").toBe(200);
    await expectJsonError(res, 409, STALE, "the losing autopick");
    expect((await decisionRows(f, 0, 1)).map((r) => r.card_idx)).toEqual([
      manualCard,
    ]);
    expect(autopickMessages(await newMessagesSince(hook, sent))).toEqual([]);
  });

  it("M10-T9-AC15: a late manual pick against the autopick, the autopick first: the manual pick gets 409 stale_pick; one decision, one message", async () => {
    const f = await setup("ac15_auto_wins", TRI, { channel: true });
    const hook = hookOf(f);
    const expected = expectedAutopick(f, [], 0);
    const manualCard = head(stateOf(f, []), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    let injected = false;
    let injectedStatus: number | undefined;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          const auto = await postAutopick(at(f.players, 0), f.draftId, {
            seatPickNo: 1,
          });
          injectedStatus = auto.status;
        }
      },
    });
    const res = await postPick(
      at(f.players, 0),
      f.draftId,
      { seatPickNo: 1, cardIdxs: [manualCard] },
      spy.db,
    );
    expect(injected, "the first request reached its commit").toBe(true);
    expect(injectedStatus, "the competing request").toBe(200);
    await expectJsonError(res, 409, STALE, "the losing manual pick");
    expect((await decisionRows(f, 0, 1)).map(rowFields)).toEqual(
      expected.rows.map(recordFields),
    );
    expect(autopickMessages(await newMessagesSince(hook, sent))).toHaveLength(
      1,
    );
  });

  it("M10-T9-AC15: two autopicks of the same decision (two devices, endpoint and GET /pack): one decision and one message", async () => {
    const f = await setup("ac15_two", TRI, { channel: true });
    const hook = hookOf(f);
    const phone = at(f.players, 0);
    const laptop = await loginAs(phone.username);
    const expected = expectedAutopick(f, [], 0);
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    // Deterministic: a second autopick commits right before the first one's
    // batch.
    let injected = false;
    let injectedStatus: number | undefined;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          const other = await postAutopick(laptop, f.draftId, {
            seatPickNo: 1,
          });
          injectedStatus = other.status;
        }
      },
    });
    const res = await postAutopick(
      phone,
      f.draftId,
      { seatPickNo: 1 },
      {},
      spy.db,
    );
    expect(injected, "the first request reached its commit").toBe(true);
    expect(injectedStatus, "the competing request").toBe(200);
    const text = await res.text();
    // The loser does not make a second decision; as in M4-T2 it is a 409
    // stale_pick.
    expect(res.status, text).toBe(409);
    expect(JSON.parse(text)).toEqual(STALE);
    expect((await decisionRows(f, 0, 1)).map(rowFields)).toEqual(
      expected.rows.map(recordFields),
    );
    expect(autopickMessages(await newMessagesSince(hook, sent))).toHaveLength(
      1,
    );

    // A later autopick of the same decision: 409 stale_pick, no message.
    const again = spyD1(env.DB);
    await expectJsonError(
      await postAutopick(phone, f.draftId, { seatPickNo: 1 }, {}, again.db),
      409,
      STALE,
      "autopick again",
    );
    expect(writes(again)).toEqual([]);
    expect(autopickMessages(await newMessagesSince(hook, sent))).toHaveLength(
      1,
    );
  });

  it("M10-T9-AC15: autopicks in parallel from two devices and GET /pack: one decision, one message, no cards", async () => {
    const f = await setup("ac15_parallel", TRI, { channel: true });
    const hook = hookOf(f);
    const phone = at(f.players, 0);
    const laptop = await loginAs(phone.username);
    const expected = expectedAutopick(f, [], 0);
    // Seat 0's only pack: a read after the autopick finds nothing to open.
    expect(expected.queued).toBe(0);
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    const responses = await Promise.all([
      postAutopick(phone, f.draftId, { seatPickNo: 1 }),
      postAutopick(laptop, f.draftId, { seatPickNo: 1 }),
      getPack(phone, f.draftId),
      getPack(laptop, f.draftId),
    ]);
    const bodies = await Promise.all(
      responses.map(async (res) => ({
        status: res.status,
        body: parseOrText(await res.text()),
      })),
    );
    for (const [i, { status, body }] of bodies.entries()) {
      const label = `response ${String(i)}: ${JSON.stringify(body)}`;
      if (i < 2) {
        expect([200, 409], label).toContain(status);
        if (status === 409) {
          expect(body, label).toEqual(STALE);
        }
      } else {
        expect(status, label).toBe(200);
      }
      expectNoCards(body, f.cards, label);
    }
    expect(
      bodies.some(
        ({ status, body }) =>
          status === 200 &&
          (body as Partial<PickedBody>).picked?.autopicked === true,
      ),
      "one answer reports the autopick",
    ).toBe(true);
    expect((await decisionRows(f, 0, 1)).map(rowFields)).toEqual(
      expected.rows.map(recordFields),
    );
    expect(autopickMessages(await newMessagesSince(hook, sent))).toHaveLength(
      1,
    );
  });

  it("M10-T9-AC15: a manual pick after the deadline but before the autopick is accepted as a normal pick (A-058)", async () => {
    const f = await setup("ac15_soft", TRI, { channel: true });
    const hook = hookOf(f);
    const expected = expectedAutopick(f, [], 0);
    const manualCard = head(stateOf(f, []), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    const body = await okJson<PickedBody>(
      await postPick(at(f.players, 0), f.draftId, {
        seatPickNo: 1,
        cardIdxs: [manualCard],
      }),
    );
    expect(body).toStrictEqual({
      pack: null,
      picked: { seatPickNo: 1, autopicked: false },
      queued: 0,
    });
    expect((await decisionRows(f, 0, 1)).map((r) => r.card_idx)).toEqual([
      manualCard,
    ]);
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });
    expect(autopickMessages(await newMessagesSince(hook, sent))).toEqual([]);

    // The autopick of that decision is now stale.
    await expectJsonError(
      await postAutopick(at(f.players, 0), f.draftId, { seatPickNo: 1 }),
      409,
      STALE,
    );
  });
});

// ---- AC13, AC15: a pick between the autopick's two reads ---------------------

// The two reads the autopick decides on: the pick log (the replay) and the
// timer row. Any other statement is null.
type ReadKind = "picks" | "timer";

function readKind(sql: string): ReadKind | null {
  if (!/^\s*select\b/i.test(sql)) {
    return null;
  }
  if (/\bfrom\s+["`[]?picks["`\]]?(?=[\s(]|$)/i.test(sql)) {
    return "picks";
  }
  if (/\bdraft_players\b/i.test(sql) && /\bopened_at\b/i.test(sql)) {
    return "timer";
  }
  return null;
}

type ReadRace = {
  spy: D1Spy;
  // True once the competing request ran.
  injected(): boolean;
  // Status of the competing request.
  injectedStatus(): number | undefined;
  // The reads in the order the autopick made them, up to the injection.
  order(): ReadKind[];
  // True when the autopick read the log and the timer in one batch: there
  // is no gap, so no race to inject.
  atomic(): boolean;
};

// A D1 spy that runs `inject` right before the autopick's second read (the
// timer row after the replay, or the log after the timer row, whatever the
// order), so a competing decision commits between the two. With
// `afterOpenBatch` (GET /pack) only the reads after GET /pack's own open
// batch count: those are the autopick's.
function raceBetweenReads(
  afterOpenBatch: boolean,
  inject: () => Promise<number>,
): ReadRace {
  let started = !afterOpenBatch;
  let injected = false;
  let atomic = false;
  let status: number | undefined;
  const seen: ReadKind[] = [];
  const onRead = async (kinds: readonly ReadKind[]): Promise<void> => {
    if (!started || injected) {
      return;
    }
    const fresh = kinds.filter((kind) => !seen.includes(kind));
    if (seen.length === 0 && new Set(kinds).size > 1) {
      atomic = true;
    }
    if (seen.length > 0 && fresh.length > 0) {
      injected = true;
      seen.push(...fresh);
      status = await inject();
      return;
    }
    seen.push(...fresh);
  };
  const spy = spyD1(env.DB, {
    beforeStatement: async (sql) => {
      const kind = readKind(sql);
      if (kind !== null) {
        await onRead([kind]);
      }
    },
    beforeBatch: async (sqls) => {
      const kinds = sqls
        .map(readKind)
        .filter((kind): kind is ReadKind => kind !== null);
      if (kinds.length > 0) {
        await onRead(kinds);
      }
      if (!started && sqls.some(isDraftPlayersUpdate)) {
        started = true;
      }
    },
  });
  return {
    spy,
    injected: () => injected,
    injectedStatus: () => status,
    order: () => [...seen],
    atomic: () => atomic,
  };
}

// The race either happened, or the implementation reads the log and the
// timer atomically (then there is nothing to race).
function expectRaced(race: ReadRace): boolean {
  if (!race.injected()) {
    expect(
      race.atomic(),
      `no gap between the autopick's reads; reads seen: ${JSON.stringify(race.order())}`,
    ).toBe(true);
    return false;
  }
  expect(
    race.injectedStatus(),
    `the competing manual pick, between ${race.order().join(" and ")}`,
  ).toBe(200);
  return true;
}

describe("M10-T9 a manual pick between the autopick's reads", () => {
  it("M10-T9-AC15: POST /autopick, a manual pick commits between the replay and the timer read: 409 stale_pick, no message", async () => {
    const f = await setupTwoPacksAtSeat0("ac15_gap", { channel: true });
    const hook = hookOf(f);
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    const manualCard = head(stateOf(f, log), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    const race = raceBetweenReads(false, async () => {
      const manual = await postPick(at(f.players, 0), f.draftId, {
        seatPickNo: 1,
        cardIdxs: [manualCard],
      });
      return manual.status;
    });
    const res = await postAutopick(
      at(f.players, 0),
      f.draftId,
      { seatPickNo: 1 },
      {},
      race.spy.db,
    );
    const raced = expectRaced(race);
    if (raced) {
      await expectJsonError(
        res,
        409,
        STALE,
        `autopick after a pick between ${race.order().join(" and ")}`,
      );
      expect((await decisionRows(f, 0, 1)).map((r) => r.card_idx)).toEqual([
        manualCard,
      ]);
      expect(await timerRow(f, 0)).toEqual({
        open_pick_no: 1,
        opened_at: null,
      });
      expect(autopickMessages(await newMessagesSince(hook, sent))).toEqual([]);
    }
  });

  it("M10-T9-AC13: GET /pack, a manual pick commits between the autopick's replay and its timer read: the picked body with autopicked false and queued, next pack closed, no message", async () => {
    const f = await setupTwoPacksAtSeat0("ac13_gap", { channel: true });
    const hook = hookOf(f);
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    const manualCard = head(stateOf(f, log), 0).find(
      (i) => !expected.choice.includes(i),
    );
    if (manualCard === undefined) {
      throw new Error("no card outside the autopick choice");
    }
    const manualOutcome = expectOk(
      applyPick(
        replayInput(f, log),
        { seatNo: 0, seatPickNo: 1, cardIdxs: [manualCard] },
        0,
      ),
    );
    const queued = at(manualOutcome.state.seats, 0).queue.length;
    expect(queued, "one more pack waits at seat 0").toBe(1);
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    const race = raceBetweenReads(true, async () => {
      const manual = await postPick(at(f.players, 0), f.draftId, {
        seatPickNo: 1,
        cardIdxs: [manualCard],
      });
      return manual.status;
    });
    const res = await getPack(at(f.players, 0), f.draftId, race.spy.db);
    const raced = expectRaced(race);
    if (raced) {
      const body = await okJson<unknown>(
        res,
        `GET /pack after a pick between ${race.order().join(" and ")}`,
      );
      expect(body).toStrictEqual({
        pack: null,
        picked: { seatPickNo: 1, autopicked: false },
        queued,
      });
      expectNoCards(body, f.cards, "GET /pack after the race");
      expect((await decisionRows(f, 0, 1)).map((r) => r.card_idx)).toEqual([
        manualCard,
      ]);
      // The next pack stays closed.
      expect(await timerRow(f, 0)).toEqual({
        open_pick_no: 1,
        opened_at: null,
      });
      expect(autopickMessages(await newMessagesSince(hook, sent))).toEqual([]);
    }
  });
});

// ---- AC16 --------------------------------------------------------------------

describe("M10-T9 «tempo scaduto» in the channel", () => {
  it("M10-T9-AC16: POST /autopick sends «Tempo scaduto per **Marco** nel draft **X**: l'app ha scelto al suo posto.» with the link and no mentions", async () => {
    const f = await setup("ac16_text", TRI, { channel: true });
    const hook = hookOf(f);
    await setDisplayName(at(f.players, 0), "Marco");
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;

    await okJson(
      await postAutopick(at(f.players, 0), f.draftId, { seatPickNo: 1 }),
    );
    const messages = autopickMessages(await newMessagesSince(hook, sent));
    expect(messages).toHaveLength(1);
    const message = at(messages, 0);
    expect(message.content).toBe(expectedAutopickText(f, "Marco"));
    expect(message.allowed_mentions).toStrictEqual({ parse: [], users: [] });
    expectChannelMessage(message, f.draftId, []);
    expect(message.flags).toBe(0);
  });

  it("M10-T9-AC16: the autopick of GET /pack sends the same message", async () => {
    const f = await setup("ac16_pack", TRI, { channel: true });
    const hook = hookOf(f);
    await setDisplayName(at(f.players, 0), "Marco");
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;
    await okJson(await getPack(at(f.players, 0), f.draftId));
    const messages = autopickMessages(await newMessagesSince(hook, sent));
    expect(messages.map((m) => m.content)).toEqual([
      expectedAutopickText(f, "Marco"),
    ]);
  });

  it("M10-T9-AC16: the player's name is made harmless: no mentions, no Markdown", async () => {
    const f = await setup("ac16_safe", TRI, { channel: true });
    const hook = hookOf(f);
    const hostile = "@everyone <@123456789012345678> **Mar_co**";
    await setDisplayName(at(f.players, 0), hostile);
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;
    await okJson(
      await postAutopick(at(f.players, 0), f.draftId, { seatPickNo: 1 }),
    );
    const message = at(autopickMessages(await newMessagesSince(hook, sent)), 0);
    expect(message.content).toBe(expectedAutopickText(f, safeName(hostile)));
    expect(message.content).not.toContain("<@123456789012345678>");
    expect(message.content).not.toMatch(/@everyone/);
    expect(message.allowed_mentions).toStrictEqual({ parse: [], users: [] });
  });

  it("M10-T9-AC16: the message comes before the wave notice of M10-T4 that the same decision completes", async () => {
    // Seats 0 and 1 have made pick 1: seat 2's pick 1 completes the wave.
    const f = await setup("ac16_wave", TRI, { channel: true, decisions: 2 });
    const hook = hookOf(f);
    expect((await dbState(f)).seats.map((s) => s.decisions)).toEqual([1, 1, 0]);
    await setDisplayName(at(f.players, 2), "Marco");
    await expire(f, 2, 1);
    const sent = (await messagesFor(hook)).length;

    await okJson(
      await postAutopick(at(f.players, 2), f.draftId, { seatPickNo: 1 }),
    );
    const messages = await newMessagesSince(hook, sent);
    expect(
      messages,
      JSON.stringify(messages.map((m) => m.content)),
    ).toHaveLength(2);
    expect(at(messages, 0).content).toBe(expectedAutopickText(f, "Marco"));
    expect(at(messages, 1).content).toMatch(
      /^Tutti hanno scelto il pick 1! Via al pick 2 \(round 1 di 2\)/,
    );
  });

  it("M10-T9-AC16: silent at night like the other messages (A-042): one player at night gives flags 4096", async () => {
    const f = await setup("ac16_night", TRI, {
      channel: true,
      hours: [DAY_HOUR, NIGHT_HOUR, DAY_HOUR],
    });
    const hook = hookOf(f);
    await setDisplayName(at(f.players, 0), "Marco");
    await expire(f, 0, 1);
    const sent = (await messagesFor(hook)).length;
    await okJson(
      await postAutopick(at(f.players, 0), f.draftId, { seatPickNo: 1 }),
    );
    const message = at(autopickMessages(await newMessagesSince(hook, sent)), 0);
    expect(message.flags).toBe(SUPPRESS_NOTIFICATIONS);
    expect(message.content).toBe(expectedAutopickText(f, "Marco"));
  });

  it("M10-T9-AC16: a webhook 500 does not undo the autopick", async () => {
    const f = await setup("ac16_500", TRI, { channel: true });
    const expected = expectedAutopick(f, [], 0);
    await expire(f, 0, 1);
    const recorder = discordRecorder(() =>
      Promise.resolve(new Response("boom", { status: 500 })),
    );
    const { result: res } = await captureLogs(() =>
      postAutopick(
        at(f.players, 0),
        f.draftId,
        { seatPickNo: 1 },
        recorder.deps,
      ),
    );
    const body = await okJson<PickedBody>(res);
    expect(body.picked).toStrictEqual({ seatPickNo: 1, autopicked: true });
    expect(
      recorder.executeWebhookCalls().length,
      "the message was tried",
    ).toBeGreaterThan(0);
    expect((await decisionRows(f, 0, 1)).map(rowFields)).toEqual(
      expected.rows.map(recordFields),
    );
    expect(await timerRow(f, 0)).toEqual({ open_pick_no: 1, opened_at: null });
  });
});

// ---- AC17 --------------------------------------------------------------------

describe("M10-T9 autopick keeps the cards secret", () => {
  it("M10-T9-AC17: no response for the other players, no message and no log line has a name or index of the autopicked cards", async () => {
    const f = await setup("ac17_secret", TRI, {
      channel: true,
      decisions: TRI.players,
    });
    const hook = hookOf(f);
    const log = await dbLog(f);
    const expected = expectedAutopick(f, log, 0);
    const chosen = chosenCards(f, expected.choice);
    await expire(f, 0, expected.seatPickNo);
    const sent = (await messagesFor(hook)).length;

    const { result: res, logs } = await captureLogs(() =>
      postAutopick(at(f.players, 0), f.draftId, {
        seatPickNo: expected.seatPickNo,
      }),
    );
    const body = await okJson<PickedBody>(res);
    expect(body.picked.autopicked).toBe(true);
    expectNoCards(body, chosen, "own response");

    for (const message of await newMessagesSince(hook, sent)) {
      expectTextWithoutCards(message.content, chosen, "channel message");
    }
    for (const line of logs) {
      expectTextWithoutCards(line.text, chosen, `log ${line.method}`);
    }

    // The other players and the member without a seat.
    for (const user of [at(f.players, 1), at(f.players, 2), f.member]) {
      for (const path of ["", "/table", "/pack"]) {
        const other = await call(user, draftPath(f.draftId, path));
        if (other.status !== 200) {
          continue;
        }
        expectNoCards(await other.json(), chosen, `${user.username} ${path}`, {
          keys: false,
        });
      }
    }
  });

  it("M10-T9-AC17: the logs of the GET /pack autopick, of a failed webhook and of a lost race have no card names or indices", async () => {
    const all: CapturedLog[] = [];

    // GET /pack autopick, with a failing webhook.
    const f = await setup("ac17_logs", TRI, { channel: true });
    const expected = expectedAutopick(f, [], 0);
    await expire(f, 0, 1);
    const recorder = discordRecorder(() =>
      Promise.resolve(new Response("boom", { status: 500 })),
    );
    const first = await captureLogs(() =>
      getPack(at(f.players, 0), f.draftId, env.DB, recorder.deps),
    );
    const firstBody = await okJson<PickedBody>(first.result, "GET /pack");
    expect(firstBody, "GET /pack autopicked").toMatchObject({
      pack: null,
      picked: { seatPickNo: 1, autopicked: true },
    });
    all.push(...first.logs);

    // A lost race (the manual pick wins).
    const g = await setup("ac17_race", TRI);
    const gExpected = expectedAutopick(g, [], 0);
    await expire(g, 0, 1);
    let injected = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          await postPick(at(g.players, 0), g.draftId, {
            seatPickNo: 1,
            cardIdxs: [at(head(stateOf(g, []), 0), 0)],
          });
        }
      },
    });
    const second = await captureLogs(() =>
      postAutopick(at(g.players, 0), g.draftId, { seatPickNo: 1 }, {}, spy.db),
    );
    expect(injected, "the autopick reached its commit").toBe(true);
    await expectJsonError(second.result, 409, STALE, "the lost autopick");
    all.push(...second.logs);

    const secret = [
      ...chosenCards(f, expected.choice),
      ...chosenCards(g, gExpected.choice),
    ];
    for (const line of all) {
      expectTextWithoutCards(line.text, secret, `log ${line.method}`);
    }
  });
});
