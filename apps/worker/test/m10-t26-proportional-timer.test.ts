import type { DraftConfig, DraftState } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { createExternalFetch } from "../src/externals";
import { apiRequest, callApp, type TestUser } from "./helpers/auth";
import { isPicksInsert, spyD1, type D1Spy } from "./helpers/d1-spy";
import {
  linkChannel,
  messagesFor,
  newMessagesSince,
  type StoredMessage,
} from "./helpers/discord-channel";
import { readPickRows } from "./helpers/draft-seed";
import { writeTimer, CLEAR_ALL_TIMERS_SQL } from "./helpers/timer-seed";
import {
  DUO2,
  TRI,
  at,
  call,
  dbState,
  draftPath,
  head,
  okJson,
  setupPoolDraft,
  totalDecisions,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T26, integration part (D-083, A-078; AC1 to AC4).
//
// Contract (M10-T26 plan, /tmp/m10-t26/plan.md):
// - The time to choose is min(15, cards in the pack) × 1 minute, from the
//   first open: GET /pack answers deadline = openedAt + that time and
//   durationMs = deadline − openedAt. With pick 2 the cards count.
// - GET /table gives every seat durationMs: the duration of its open pack
//   (with deadline), else null.
// - A forced choice (head pack with no more cards than a pick takes) is
//   committed by the server as soon as the pack is at the head of the
//   queue, before the response of the request that put it there (POST
//   /picks, POST /autopick, the autopick of GET /pack, the cron), also in
//   cascade. A forced pack is never opened. The draft notices (pick done by
//   all, new round, end) are sent; «Tempo scaduto» never for a forced one.
// - GET /pack (not peek) on a forced head left by an older draft commits it
//   first (AC4: a draft created before stays valid).
// - Autopick at zero, the soft deadline (A-058) and the cron stay, with the
//   new time.
//
// The server uses the real clock: time is moved by writing opened_at in the
// local D1, never by waiting. D1 and the Discord fake's messages are shared
// by the file (D-019): every fixture has its own tag and webhook, and
// afterEach retires running drafts so a cron run only sees its own test.

const PREFIX = "m10t26";
const MINUTE = 60_000;
const SECOND = 1_000;
const CLOCK_SLACK_MS = 5_000;
const TIMED_OUT = "Tempo scaduto per ";

type CardView = { cardIdx: number };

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
  durationMs: number;
  now: number;
};

type PackBody = { pack: null; queued?: number } | OpenPackBody;

type PickedBody = {
  pack: null;
  picked: { seatPickNo: number; autopicked: boolean };
  queued: number;
};

type TableSeat = {
  seatNo: number;
  deadline: number | null;
  durationMs?: number | null;
};

type TableBody = { seats: TableSeat[]; now: number };

type TimerRow = { open_pick_no: number | null; opened_at: number | null };

type Fixture = PoolFixture & { webhookId: string | null };

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE drafts SET status = 'done' WHERE status = 'running'",
    ),
    env.DB.prepare(CLEAR_ALL_TIMERS_SQL),
  ]);
});

// ---- Setup -------------------------------------------------------------------

async function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions & { channel?: boolean } = {},
): Promise<Fixture> {
  const f = await setupPoolDraft(PREFIX, tag, config, options);
  for (const player of f.players) {
    await setTimeZone(player, zoneWithLocalHour(DAY_HOUR));
  }
  const webhookId =
    options.channel === true ? await linkChannel(f.member, f.groupId) : null;
  return { ...f, webhookId };
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

function player(f: PoolFixture, seatNo: number): TestUser {
  return at(f.players, seatNo);
}

// ---- API ---------------------------------------------------------------------

async function getPack(f: PoolFixture, seatNo: number): Promise<PackBody> {
  return okJson<PackBody>(
    await call(player(f, seatNo), draftPath(f.draftId, "/pack")),
    `GET /pack seat ${String(seatNo)}`,
  );
}

async function openPack(f: PoolFixture, seatNo: number): Promise<OpenPackBody> {
  const body = await getPack(f, seatNo);
  if (body.pack === null) {
    throw new Error(`seat ${String(seatNo)} has no pack to open`);
  }
  return body as OpenPackBody;
}

async function getTable(f: PoolFixture): Promise<TableBody> {
  return okJson<TableBody>(
    await call(player(f, 0), draftPath(f.draftId, "/table")),
    "GET /table",
  );
}

// The next decision of the seat with the first cards of its head pack.
async function postPick(f: PoolFixture, seatNo: number): Promise<Response> {
  const state = await dbState(f);
  return call(player(f, seatNo), draftPath(f.draftId, "/picks"), {
    method: "POST",
    json: {
      seatPickNo: at(state.seats, seatNo).decisions + 1,
      cardIdxs: head(state, seatNo).slice(0, f.config.picksPerPass),
    },
  });
}

async function pickOk(f: PoolFixture, seatNo: number): Promise<PickedBody> {
  return okJson<PickedBody>(
    await postPick(f, seatNo),
    `POST /picks seat ${String(seatNo)}`,
  );
}

async function postAutopick(
  f: PoolFixture,
  seatNo: number,
  seatPickNo: number,
): Promise<Response> {
  return call(player(f, seatNo), draftPath(f.draftId, "/autopick"), {
    method: "POST",
    json: { seatPickNo },
  });
}

async function setTimer(
  f: PoolFixture,
  seatNo: number,
  openPickNo: number,
  openedAt: number,
): Promise<void> {
  const res = await writeTimer(env.DB, f.draftId, seatNo, openPickNo, openedAt);
  expect(res.meta.changes, "timer written").toBe(1);
}

async function timerRow(f: PoolFixture, seatNo: number): Promise<TimerRow> {
  const row = await env.DB.prepare(
    "SELECT open_pick_no, opened_at FROM draft_players WHERE draft_id = ? AND seat_no = ?",
  )
    .bind(f.draftId, seatNo)
    .first<TimerRow>();
  if (row === null) {
    throw new Error(`no seat ${String(seatNo)}`);
  }
  return row;
}

async function runAutopicksAt(now: number): Promise<void> {
  const mod = (await import("../src/drafts/autopick")) as {
    runAutopicks: (
      env: Env,
      deps: { externalFetch: ReturnType<typeof createExternalFetch> },
      now: number,
    ) => Promise<void>;
  };
  await mod.runAutopicks(env, { externalFetch: createExternalFetch(env) }, now);
}

// ---- State -------------------------------------------------------------------

// Seats whose head pack is a forced choice.
function forcedSeats(state: DraftState): number[] {
  return state.seats.flatMap((seat, seatNo) => {
    const pack = seat.queue[0];
    return pack !== undefined && pack.cards.length <= state.config.picksPerPass
      ? [seatNo]
      : [];
  });
}

function decisions(state: DraftState): number[] {
  return state.seats.map((seat) => seat.decisions);
}

async function expectNoForcedHead(
  f: PoolFixture,
  label: string,
): Promise<void> {
  expect(forcedSeats(await dbState(f)), `forced heads ${label}`).toEqual([]);
}

function timedOut(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => m.content.startsWith(TIMED_OUT));
}

function containing(
  messages: readonly StoredMessage[],
  text: string,
): StoredMessage[] {
  return messages.filter((m) => m.content.includes(text));
}

// ---- AC1: the deadline by cards ------------------------------------------------

describe("M10-T26 deadline on open", () => {
  it("M10-T26-AC1: a 5-card pack opens with 5 minutes: deadline = openedAt + 5 min", async () => {
    const f = await setup("ac1five", TRI);
    const before = Date.now();
    const body = await openPack(f, 0);
    expect(body.pack.cards).toHaveLength(5);
    expect(body.openedAt).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
    expect(body.deadline).toBe(body.openedAt + 5 * MINUTE);
    expect(await timerRow(f, 0)).toEqual({
      open_pick_no: 1,
      opened_at: body.openedAt,
    });
  });

  it("M10-T26-AC1: a 15-card pack opens with 15 minutes", async () => {
    const f = await setup("ac1fifteen", {
      players: 2,
      packsPerPlayer: 1,
      packSize: 15,
      picksPerPass: 1,
    });
    const body = await openPack(f, 0);
    expect(body.pack.cards).toHaveLength(15);
    expect(body.deadline).toBe(body.openedAt + 15 * MINUTE);
  });

  it("M10-T26-AC1: a 20-card pack still opens with 15 minutes", async () => {
    const f = await setup(
      "ac1twenty",
      { players: 2, packsPerPlayer: 1, packSize: 20, picksPerPass: 1 },
      { cubeRows: 50 },
    );
    const body = await openPack(f, 0);
    expect(body.pack.cards).toHaveLength(20);
    expect(body.deadline).toBe(body.openedAt + 15 * MINUTE);
  });

  it("M10-T26-AC1: a 2-card pack with pick 1 opens with 2 minutes", async () => {
    // 9 balanced decisions: every seat has made 3, its head pack has 2 cards.
    const f = await setup("ac1two", TRI, { decisions: 9 });
    expect(head(await dbState(f), 0)).toHaveLength(2);
    const body = await openPack(f, 0);
    expect(body.pack.cards).toHaveLength(2);
    expect(body.deadline).toBe(body.openedAt + 2 * MINUTE);
  });

  it("M10-T26-AC1: with pick 2 the cards count, not the picks: 6 cards give 6 minutes, 4 cards 4 minutes", async () => {
    const first = await setup("ac1duo6", DUO2);
    const six = await openPack(first, 0);
    expect(six.pack.cards).toHaveLength(6);
    expect(six.deadline).toBe(six.openedAt + 6 * MINUTE);

    const second = await setup("ac1duo4", DUO2, { decisions: 2 });
    const four = await openPack(second, 0);
    expect(four.pack.cards).toHaveLength(4);
    expect(four.deadline).toBe(four.openedAt + 4 * MINUTE);
  });

  it("M10-T26-AC1: with pick 2 a 14-card pack opens with 14 minutes, not 7", async () => {
    const f = await setup("ac1duo14", {
      players: 2,
      packsPerPlayer: 1,
      packSize: 14,
      picksPerPass: 2,
    });
    const body = await openPack(f, 0);
    expect(body.pack.cards).toHaveLength(14);
    expect(body.deadline).toBe(body.openedAt + 14 * MINUTE);
  });

  it("M10-T26-AC1: a reread keeps the first open: same openedAt and deadline", async () => {
    const f = await setup("ac1reread", TRI);
    const openedAt = Date.now() - 2 * MINUTE;
    await setTimer(f, 0, 1, openedAt);
    const body = await openPack(f, 0);
    expect(body.openedAt).toBe(openedAt);
    expect(body.deadline).toBe(openedAt + 5 * MINUTE);
    expect(body.deadline - body.now).toBeLessThanOrEqual(3 * MINUTE);
    expect(body.deadline - body.now).toBeGreaterThan(
      3 * MINUTE - CLOCK_SLACK_MS,
    );
  });
});

// ---- AC2: forced choices -------------------------------------------------------

describe("M10-T26 forced choices", () => {
  it("M10-T26-AC2: pick 1, end of round 1: the last cards go by themselves, in cascade, before each response", async () => {
    const f = await setup("ac2round", TRI, { decisions: 9 });
    await expectNoForcedHead(f, "before");
    const startedAt = Date.now();
    let last: PickedBody | null = null;
    for (const seatNo of [0, 1, 2]) {
      last = await pickOk(f, seatNo);
      expect(last.picked).toEqual({ seatPickNo: 4, autopicked: false });
      // A forced pack never waits at the head of a queue.
      await expectNoForcedHead(f, `after the pick of seat ${String(seatNo)}`);
    }
    const finishedAt = Date.now();

    const state = await dbState(f);
    expect(decisions(state), "every seat made its 5th pick").toEqual([5, 5, 5]);
    expect(state.round).toBe(2);
    for (const seatNo of [0, 1, 2]) {
      expect(head(state, seatNo), "the round 2 pack").toHaveLength(5);
    }
    // The answer of the last pick counts the packs after the forced picks.
    expect(last?.queued).toBe(1);

    const rows = await readPickRows(env.DB, f.draftId);
    expect(rows).toHaveLength(15);
    const forced = rows.filter((row) => row.seat_pick_no === 5);
    expect(forced).toHaveLength(3);
    for (const row of forced) {
      expect(row.round).toBe(1);
      expect(row.pick_no).toBe(5);
      expect(row.created_at).toBeGreaterThanOrEqual(startedAt - CLOCK_SLACK_MS);
      expect(row.created_at).toBeLessThanOrEqual(finishedAt + CLOCK_SLACK_MS);
    }
    // A forced pack is never opened.
    for (const seatNo of [0, 1, 2]) {
      const timer = await timerRow(f, seatNo);
      expect(timer.open_pick_no, `seat ${String(seatNo)}`).not.toBe(5);
      expect(timer.opened_at).toBeNull();
    }
  });

  it("M10-T26-AC2: the forced pick happens when the pack reaches the head, without the player opening it", async () => {
    // 10 decisions: seat 0 made 4, seats 1 and 2 made 3. Seat 1 holds its
    // 2-card pack and, behind it, the 1-card pack of seat 0.
    const f = await setup("ac2head", TRI, { decisions: 10 });
    const before = await dbState(f);
    expect(decisions(before)).toEqual([4, 3, 3]);
    expect(at(before.seats, 1).queue.map((p) => p.cards.length)).toEqual([
      2, 1,
    ]);

    await pickOk(f, 1);

    const after = await dbState(f);
    // Seat 1's 1-card pack became its head and was picked by the server.
    expect(at(after.seats, 1).decisions).toBe(5);
    expect(forcedSeats(after)).toEqual([]);
    expect((await timerRow(f, 1)).open_pick_no).not.toBe(5);
  });

  it("M10-T26-AC2: pick 2: the last 2 cards of a pack go by themselves, both taken, and round 2 starts", async () => {
    // 3 decisions (seat 0: 2, seat 1: 1): seat 1 holds a 4-card pack and,
    // behind it, the 2 cards left by seat 0.
    const f = await setup("ac2pick2", DUO2, { decisions: 3 });
    expect(decisions(await dbState(f))).toEqual([2, 1]);
    await expectNoForcedHead(f, "before");

    const picked = await pickOk(f, 1);
    expect(picked.picked).toEqual({ seatPickNo: 2, autopicked: false });

    const state = await dbState(f);
    expect(decisions(state)).toEqual([3, 3]);
    expect(state.round).toBe(2);
    expect(head(state, 0)).toHaveLength(6);
    expect(head(state, 1)).toHaveLength(6);
    expect(picked.queued).toBe(1);
    const forced = (await readPickRows(env.DB, f.draftId)).filter(
      (row) => row.seat_pick_no === 3,
    );
    expect(forced, "2 rows for each forced decision").toHaveLength(4);
    for (const seatNo of [0, 1]) {
      expect(forced.filter((row) => row.seat_no === seatNo)).toHaveLength(2);
    }
  });

  it("M10-T26-AC2: the cascade at the end of the last round ends the draft and creates the matches", async () => {
    // Round 1 (15 decisions) and 9 of round 2: every seat has made 8.
    const f = await setup("ac2end", TRI, { decisions: 24, channel: true });
    expect(decisions(await dbState(f))).toEqual([8, 8, 8]);
    const hook = hookOf(f);
    const count = (await messagesFor(hook)).length;

    for (const seatNo of [0, 1, 2]) {
      await pickOk(f, seatNo);
    }

    const rows = await readPickRows(env.DB, f.draftId);
    expect(rows).toHaveLength(totalDecisions(TRI));
    const draft = await env.DB.prepare(
      "SELECT status, finished_at FROM drafts WHERE id = ?",
    )
      .bind(f.draftId)
      .first<{ status: string; finished_at: number | null }>();
    expect(draft?.status).toBe("done");
    expect(draft?.finished_at).not.toBeNull();
    const matches = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM matches WHERE draft_id = ?",
    )
      .bind(f.draftId)
      .first<{ n: number }>();
    expect(matches?.n, "the round robin of 3 players").toBe(3);

    const sent = await newMessagesSince(hook, count);
    expect(containing(sent, "è finito"), "the end message, once").toHaveLength(
      1,
    );
    expect(timedOut(sent)).toEqual([]);
  });

  it("M10-T26-AC2: no «l'app ha scelto per te» for a forced choice; «Tutti hanno scelto il pick 4!» and «Inizia il round 2» are sent once", async () => {
    const f = await setup("ac2notices", TRI, { decisions: 9, channel: true });
    const hook = hookOf(f);
    const count = (await messagesFor(hook)).length;

    for (const seatNo of [0, 1, 2]) {
      await pickOk(f, seatNo);
    }

    const sent = await newMessagesSince(hook, count);
    expect(timedOut(sent)).toEqual([]);
    expect(containing(sent, "Tutti hanno scelto il pick 4!")).toHaveLength(1);
    expect(containing(sent, "Inizia il round 2 di 2")).toHaveLength(1);
    // Pick 5 of round 1 is the last of the round: no «pick 5» wave notice.
    expect(containing(sent, "Tutti hanno scelto il pick 5!")).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it("M10-T26-AC2: two last picks of a round in parallel: every forced choice once, one round notice", async () => {
    const f = await setup("ac2race", TRI, { decisions: 10, channel: true });
    expect(decisions(await dbState(f))).toEqual([4, 3, 3]);
    const hook = hookOf(f);
    const count = (await messagesFor(hook)).length;

    const answers = await Promise.all([postPick(f, 1), postPick(f, 2)]);
    for (const res of answers) {
      expect(res.status, await res.clone().text()).toBe(200);
    }

    const state = await dbState(f);
    expect(decisions(state)).toEqual([5, 5, 5]);
    expect(state.round).toBe(2);
    expect(await readPickRows(env.DB, f.draftId)).toHaveLength(15);
    const sent = await newMessagesSince(hook, count);
    expect(containing(sent, "Inizia il round 2 di 2")).toHaveLength(1);
    expect(timedOut(sent)).toEqual([]);
  });

  it("M10-T26-AC2: after an autopick the forced choices follow; only the autopick has «Tempo scaduto»", async () => {
    const f = await setup("ac2autopick", TRI, { decisions: 9, channel: true });
    await pickOk(f, 0);
    await pickOk(f, 1);
    // Seat 2 opened its 2-card pack 3 minutes ago: expired (2 minutes).
    await setTimer(f, 2, 4, Date.now() - 3 * MINUTE);
    const hook = hookOf(f);
    const count = (await messagesFor(hook)).length;

    const res = await postAutopick(f, 2, 4);
    const body = await okJson<PickedBody>(res, "POST /autopick");
    expect(body.picked).toEqual({ seatPickNo: 4, autopicked: true });
    expect(body.queued).toBe(1);

    const state = await dbState(f);
    expect(decisions(state)).toEqual([5, 5, 5]);
    expect(state.round).toBe(2);
    const sent = await newMessagesSince(hook, count);
    expect(
      timedOut(sent),
      "one «Tempo scaduto», for seat 2's autopick",
    ).toHaveLength(1);
    expect(containing(sent, "Inizia il round 2 di 2")).toHaveLength(1);
  });

  it("M10-T26-AC2: after a cron autopick the forced choices follow too", async () => {
    const f = await setup("ac2cron", TRI, { decisions: 9 });
    await pickOk(f, 0);
    await pickOk(f, 1);
    const now = Date.now();
    await setTimer(f, 2, 4, now - 3 * MINUTE);

    await runAutopicksAt(now);

    const state = await dbState(f);
    expect(decisions(state)).toEqual([5, 5, 5]);
    expect(state.round).toBe(2);
    expect(forcedSeats(state)).toEqual([]);
  });
});

// ---- AC3: the total time in the API --------------------------------------------

describe("M10-T26 total time in the API", () => {
  it("M10-T26-AC3: GET /pack gives durationMs = deadline − openedAt: 5 minutes for 5 cards", async () => {
    const f = await setup("ac3pack", TRI);
    const body = await openPack(f, 0);
    expect(body.durationMs).toBe(5 * MINUTE);
    expect(body.deadline - body.openedAt).toBe(body.durationMs);
  });

  it("M10-T26-AC3: GET /pack?peek=1 on a running pack gives the same durationMs", async () => {
    const f = await setup("ac3peek", TRI, { decisions: 9 });
    const opened = await openPack(f, 0);
    const peek = await okJson<PackBody>(
      await call(player(f, 0), draftPath(f.draftId, "/pack?peek=1")),
      "peek",
    );
    expect(peek.pack).not.toBeNull();
    expect((peek as OpenPackBody).durationMs).toBe(2 * MINUTE);
    expect((peek as OpenPackBody).deadline).toBe(opened.deadline);
  });

  it("M10-T26-AC3: GET /table gives each seat durationMs of its open pack, null without one", async () => {
    const f = await setup("ac3table", TRI, { decisions: 9 });
    const opened = await openPack(f, 2);
    expect(opened.pack.cards).toHaveLength(2);

    const table = await getTable(f);
    const seat = (seatNo: number): TableSeat => {
      const found = table.seats.find((s) => s.seatNo === seatNo);
      if (found === undefined) {
        throw new Error(`no seat ${String(seatNo)}`);
      }
      return found;
    };
    expect(seat(2).deadline).toBe(opened.deadline);
    expect(seat(2)).toHaveProperty("durationMs", 2 * MINUTE);
    for (const seatNo of [0, 1]) {
      expect(seat(seatNo).deadline).toBeNull();
      expect(seat(seatNo)).toHaveProperty("durationMs", null);
    }
  });
});

// ---- AC4: autopick, soft deadline and cron with the new time ---------------------

describe("M10-T26 autopick and cron with the new time", () => {
  it("M10-T26-AC4: a 5-card pack opened 4 minutes ago is still running: 409 timer_not_expired with the 5-minute deadline", async () => {
    const f = await setup("ac4running", TRI);
    const openedAt = Date.now() - 4 * MINUTE;
    await setTimer(f, 0, 1, openedAt);
    const res = await postAutopick(f, 0, 1);
    const text = await res.text();
    expect(res.status, text).toBe(409);
    const body = JSON.parse(text) as {
      error: string;
      deadline: number;
      now: number;
    };
    expect(body.error).toBe("timer_not_expired");
    expect(body.deadline).toBe(openedAt + 5 * MINUTE);
    expect(await readPickRows(env.DB, f.draftId)).toHaveLength(0);
  });

  it("M10-T26-AC4: a 5-card pack opened 5 minutes and 1 second ago is autopicked by GET /pack", async () => {
    const f = await setup("ac4expired", TRI);
    await setTimer(f, 0, 1, Date.now() - 5 * MINUTE - SECOND);
    const body = (await getPack(f, 0)) as unknown as PickedBody;
    expect(body.pack).toBeNull();
    expect(body.picked).toEqual({ seatPickNo: 1, autopicked: true });
    expect(at((await dbState(f)).seats, 0).decisions).toBe(1);
  });

  it("M10-T26-AC4: a manual pick after the zero, before the app picks, is a normal pick (A-058)", async () => {
    const f = await setup("ac4soft", TRI);
    await setTimer(f, 0, 1, Date.now() - 6 * MINUTE);
    const body = await pickOk(f, 0);
    expect(body.picked).toEqual({ seatPickNo: 1, autopicked: false });
  });

  it("M10-T26-AC4: the cron autopicks a 5-card pack at 5 minutes, not before", async () => {
    const f = await setup("ac4cron", TRI);
    const now = Date.now();
    await setTimer(f, 0, 1, now - 5 * MINUTE + SECOND);

    await runAutopicksAt(now);
    expect(at((await dbState(f)).seats, 0).decisions, "1 s before").toBe(0);

    await runAutopicksAt(now + SECOND);
    expect(at((await dbState(f)).seats, 0).decisions, "at the deadline").toBe(
      1,
    );
  });

  it("M10-T26-AC4: a draft from before, with a forced head already waiting, stays valid: GET /pack commits it and opens nothing for it", async () => {
    // 11 decisions written directly (no server cascade): seat 1 made its 4th
    // pick and its head is the 1-card pack of seat 0.
    const f = await setup("ac4legacy", TRI, { decisions: 11, channel: true });
    const before = await dbState(f);
    expect(decisions(before)).toEqual([4, 4, 3]);
    expect(forcedSeats(before)).toEqual([1]);
    const hook = hookOf(f);
    const count = (await messagesFor(hook)).length;

    const body = await getPack(f, 1);

    expect(body.pack).toBeNull();
    const after = await dbState(f);
    expect(at(after.seats, 1).decisions).toBe(5);
    expect(forcedSeats(after)).toEqual([]);
    expect((await timerRow(f, 1)).open_pick_no).not.toBe(5);
    expect(timedOut(await newMessagesSince(hook, count))).toEqual([]);
  });
});

// ---- AC2: overlapping commits (DEV-021) ------------------------------------------

// A D1 spy that holds the first batch writing picks of each request until
// `count` of them have arrived: every request has loaded the log before any
// commits. Later batches (the forced picks) pass at once. A guard timeout
// lets the test fail instead of hang.
function pickBarrier(count: number): D1Spy {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  return spyD1(env.DB, {
    beforeBatch: async (sqls) => {
      if (!sqls.some(isPicksInsert) || arrived >= count) {
        return;
      }
      arrived += 1;
      if (arrived >= count) {
        open();
      }
      await Promise.race([
        all,
        new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
      ]);
    },
  });
}

describe("M10-T26 overlapping commits", () => {
  it("M10-T26-AC2: two overlapping picks at round end leave no forced head", async () => {
    // 9 decisions: every seat holds a 2-card head and nothing behind it.
    // Seat 0's pick passes its last card to seat 1, behind seat 1's 2-card
    // head; seat 1's pick takes that head. Neither pick alone makes a
    // forced head, both together do: seat 1's head becomes the 1-card
    // pack. Only a state read after the commit shows it (DEV-021).
    const f = await setup("ac2overlap", TRI, { decisions: 9 });
    const before = await dbState(f);
    expect(decisions(before)).toEqual([3, 3, 3]);
    for (const seatNo of [0, 1, 2]) {
      expect(
        at(before.seats, seatNo).queue.map((p) => p.cards.length),
        `seat ${String(seatNo)}`,
      ).toEqual([2]);
    }
    const spy = pickBarrier(2);
    const testEnv = { ...env, DB: spy.db };
    const request = (seatNo: number) =>
      apiRequest(draftPath(f.draftId, "/picks"), {
        method: "POST",
        cookie: player(f, seatNo).cookie,
        json: {
          seatPickNo: 4,
          cardIdxs: head(before, seatNo).slice(0, 1),
        },
      });

    // Both requests read the same log; then both commit.
    const answers = await Promise.all(
      [0, 1].map((seatNo) => callApp(request(seatNo), {}, testEnv)),
    );
    for (const res of answers) {
      expect(res.status, await res.clone().text()).toBe(200);
    }

    const after = await dbState(f);
    expect(forcedSeats(after), "no forced head left").toEqual([]);
    // Seat 1's forced 5th pick was made; seat 2 still has its own pick 4.
    expect(decisions(after)).toEqual([4, 5, 3]);
    expect(at(after.seats, 2).queue.map((p) => p.cards.length)).toEqual([2, 1]);

    // Seat 2's pick then ends the round: its 1-card head and seat 0's go by
    // themselves, round 2 starts.
    await pickOk(f, 2);
    const end = await dbState(f);
    expect(forcedSeats(end)).toEqual([]);
    expect(decisions(end), "past round 1").toEqual([5, 5, 5]);
    expect(end.round).toBe(2);
  });
});

// ---- AC4: migration 0007 backfill (DEV-021) --------------------------------------

describe("M10-T26 migration 0007", () => {
  it("M10-T26-AC4: migration 0007 gives an open timer from before deadline_at = opened_at + 15 min; a seat without a timer keeps NULL", async () => {
    const migration = env.TEST_MIGRATIONS.find((m) =>
      m.name.startsWith("0007"),
    );
    expect(migration, "migration 0007").toBeDefined();
    // Only its data statements: the column and the index already exist.
    const backfill = (migration?.queries ?? []).filter((sql) =>
      /^\s*UPDATE\b/i.test(sql),
    );
    expect(backfill.length, "a backfill UPDATE in 0007").toBeGreaterThan(0);

    // A timer opened before M10-T26: opened_at set, deadline_at NULL.
    const f = await setup("ac4backfill", TRI);
    const openedAt = Date.now() - 2 * MINUTE;
    await env.DB.prepare(
      "UPDATE draft_players SET open_pick_no = 1, opened_at = ?, deadline_at = NULL WHERE draft_id = ? AND seat_no = 0",
    )
      .bind(openedAt, f.draftId)
      .run();

    for (const sql of backfill) {
      await env.DB.prepare(sql).run();
    }

    const rows = await env.DB.prepare(
      "SELECT seat_no, opened_at, deadline_at FROM draft_players WHERE draft_id = ? ORDER BY seat_no",
    )
      .bind(f.draftId)
      .all<{
        seat_no: number;
        opened_at: number | null;
        deadline_at: number | null;
      }>();
    expect(rows.results).toEqual([
      { seat_no: 0, opened_at: openedAt, deadline_at: openedAt + 15 * MINUTE },
      { seat_no: 1, opened_at: null, deadline_at: null },
      { seat_no: 2, opened_at: null, deadline_at: null },
    ]);
  });
});
