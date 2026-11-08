import {
  applyPick,
  notifications,
  replay,
  type DraftConfig,
  type DraftEvent,
  type DraftState,
  type EngineResult,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { fakeExternalFetch } from "@mtg-draft/fakes";
import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp, type AppDeps } from "../src/app";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import {
  FAKE_TOKEN_PREFIX,
  captureLogs,
  discordIdOf,
  discordRecorder,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  setWebhookStatus,
  webhookIdOf,
} from "./helpers/discord-channel";
import {
  foundIdxs,
  insertGroup,
  readPickRows,
  seedDraft,
  testCube,
  toPickRecord,
  type SeedCard,
} from "./helpers/draft-seed";

// Acceptance tests for M5-T2: notifications on the events of the draft
// (design: Motore del draft > Pick: procedura del server, steps 6 and 7;
// Integrazione Discord > Messaggi nel canale, Promemoria e fascia notturna;
// D-034, D-040, D-044, A-001, A-026).
//
// Contract:
// - After a committed POST /api/drafts/:id/picks, the Worker computes the
//   engine events of that decision (notifications(prev, next), D-034) and
//   sends the messages to the group's webhook in the background
//   (ExecutionContext.waitUntil). The default createApp() does it, through
//   AppDeps.externalFetch (D-031); in tests that is the Discord fake.
// - YOUR_TURN: one «tocca a te» per seat whose queue goes from empty to
//   non-empty, mentioning only that player (buildYourTurnMessage), with
//   flags = 4096 when it is 00:00–07:59 in the player's users.timezone
//   (A-001), no flags otherwise. The picker is never notified.
// - A pick into a queue that already has packs sends nothing.
// - ROUND_STARTED: one «nuovo round» mentioning every seated player, and no
//   separate «tocca a te» (D-034).
// - DRAFT_DONE: one «draft finito» without mentions (A-026).
// - No group channel, or webhook_status `invalid`: no request to Discord.
// - A Discord failure (5xx or network error) never changes the response:
//   the pick answers 200 with the usual body, the rows stay in D1, and the
//   failure is logged without the token. The response does not wait for
//   Discord.
//
// Drafts are seeded with SQL (helpers/draft-seed.ts) with a pick log played
// by the engine; the tested pick goes through the real API. callApp waits for
// the waitUntil work. D1 and the fake's message list are shared by the whole
// file: every test uses its own users, group and webhook id.

/** 3 players, 2 packs of 5 cards, pick 1: 15 decisions per round. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

const CUBE_ROWS = 40;
const NOT_FOUND_POSITIONS = [3, 10, 18, 27, 36];

// Local hours used for the night check (night = 00:00–07:59, A-001).
const NIGHT_HOUR = 3;
const DAY_HOUR = 15;

type Fixture = {
  tag: string;
  config: DraftConfig;
  // players[seatNo] sits at seatNo.
  players: TestUser[];
  groupId: string;
  draftId: string;
  cards: SeedCard[];
  idxs: number[];
  seed: string;
  startedAt: number;
  // Pick log written before the test.
  log: PickRecord[];
};

type PickBody = { seatPickNo: number; cardIdxs: number[] };

// ---- Engine ----------------------------------------------------------------

function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`engine error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at index ${String(index)}`);
  }
  return item;
}

type EngineInput = Pick<Fixture, "config" | "idxs" | "seed" | "startedAt">;

function replayInput(
  f: EngineInput,
  picks: readonly PickRecord[],
): ReplayInput {
  return {
    config: f.config,
    cardIdxs: f.idxs,
    seed: f.seed,
    startedAt: f.startedAt,
    picks,
  };
}

function stateOf(f: EngineInput, picks: readonly PickRecord[]): DraftState {
  return expectOk(replay(replayInput(f, picks)));
}

// The next decision of `seatNo`: the last n cards of its head pack.
function nextPick(state: DraftState, seatNo: number): PickBody {
  const seat = at(state.seats, seatNo);
  const pack = seat.queue[0];
  if (pack === undefined) {
    throw new Error(`seat ${String(seatNo)} has no pack`);
  }
  return {
    seatPickNo: seat.decisions + 1,
    cardIdxs: pack.cards.slice(-state.config.picksPerPass).reverse(),
  };
}

// The lit seat with the fewest decisions (lowest seatNo on ties).
function balancedSeat(state: DraftState): number {
  let best = -1;
  state.seats.forEach((seat, seatNo) => {
    if (seat.queue.length === 0) {
      return;
    }
    if (best === -1 || seat.decisions < at(state.seats, best).decisions) {
      best = seatNo;
    }
  });
  if (best === -1) {
    throw new Error("no lit seat");
  }
  return best;
}

// Plays the given seats in order (null = the balanced seat), one second
// apart from startedAt.
function playSeats(
  f: EngineInput,
  seats: readonly (number | null)[],
): PickRecord[] {
  let picks: PickRecord[] = [];
  seats.forEach((wanted, k) => {
    const state = stateOf(f, picks);
    const seatNo = wanted ?? balancedSeat(state);
    const outcome = expectOk(
      applyPick(
        replayInput(f, picks),
        { seatNo, ...nextPick(state, seatNo) },
        f.startedAt + 1000 * (k + 1),
      ),
    );
    picks = [...picks, ...outcome.rows];
  });
  return picks;
}

// The engine events of `seatNo`'s next decision after the seeded log: a
// check that each fixture really is the case the test is about.
function eventsOfNextPick(f: Fixture, seatNo: number): readonly DraftEvent[] {
  const state = stateOf(f, f.log);
  const outcome = expectOk(
    applyPick(
      replayInput(f, f.log),
      { seatNo, ...nextPick(state, seatNo) },
      Date.now(),
    ),
  );
  return notifications(outcome.previous, outcome.state);
}

function totalDecisions(config: DraftConfig): number {
  return (
    (config.players * config.packsPerPlayer * config.packSize) /
    config.picksPerPass
  );
}

function decisionsPerRound(config: DraftConfig): number {
  return (config.players * config.packSize) / config.picksPerPass;
}

// ---- Setup -----------------------------------------------------------------

// `seats` is the seeded log: seat numbers, or null for the balanced seat.
async function setup(
  tag: string,
  seats: readonly (number | null)[],
): Promise<Fixture> {
  const players: TestUser[] = [];
  for (let i = 0; i < TRI.players; i += 1) {
    players.push(await loginAs(`m5t2_${tag}_p${String(i)}`));
  }
  const admin = at(players, 0);
  const groupId = await insertGroup(
    env.DB,
    `M5-T2 ${tag}`,
    admin.userId,
    players.slice(1).map((p) => p.userId),
  );
  const cards = testCube(`m5t2${tag}`, CUBE_ROWS, NOT_FOUND_POSITIONS);
  const seed = `m5t2-${tag}-seed`;
  const startedAt = Date.now() - 3_600_000;
  const engineInput = { config: TRI, idxs: foundIdxs(cards), seed, startedAt };
  const log = playSeats(engineInput, seats);
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status: "running",
    config: TRI,
    cards,
    seats: players.map((p) => p.userId),
    seed,
    startedAt,
    picks: log,
  });
  return {
    tag,
    config: TRI,
    players,
    groupId,
    draftId,
    cards,
    idxs: engineInput.idxs,
    seed,
    startedAt,
    log,
  };
}

// Seat 1 has already played its first pack: its queue is empty. Seat 0's
// next pick passes to seat 1 (round 1: seat + 1), filling an empty queue.
function setupNeighbourEmpty(tag: string): Promise<Fixture> {
  return setup(tag, [1]);
}

// ---- API -------------------------------------------------------------------

function picksRequest(f: Fixture, seatNo: number): Request {
  const state = stateOf(f, f.log);
  return apiRequest(`/api/drafts/${encodeURIComponent(f.draftId)}/picks`, {
    method: "POST",
    cookie: at(f.players, seatNo).cookie,
    json: nextPick(state, seatNo),
  });
}

// POST /picks for `seatNo`'s next decision; waits for the background work.
function postPick(
  f: Fixture,
  seatNo: number,
  deps: AppDeps = {},
): Promise<Response> {
  return callApp(picksRequest(f, seatNo), deps);
}

async function dbLog(f: Fixture): Promise<PickRecord[]> {
  return (await readPickRows(env.DB, f.draftId)).map(toPickRecord);
}

async function draftStatus(draftId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status;
}

async function setTimeZone(user: TestUser, timeZone: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET timezone = ? WHERE id = ?")
    .bind(timeZone, user.userId)
    .run();
}

// An IANA zone (Etc/GMT±N) where the local hour is `hour` right now. Etc
// names have the inverted sign: Etc/GMT-3 is UTC+3.
function zoneWithLocalHour(hour: number): string {
  const utcHour = new Date().getUTCHours();
  let offset = (((hour - utcHour) % 24) + 24) % 24;
  if (offset > 14) {
    offset -= 24;
  }
  const zone =
    offset === 0
      ? "Etc/GMT"
      : offset > 0
        ? `Etc/GMT-${String(offset)}`
        : `Etc/GMT+${String(-offset)}`;
  const local = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      hourCycle: "h23",
    }).format(Date.now()),
  );
  expect(local, `local hour in ${zone}`).toBe(hour);
  return zone;
}

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  return at(items, 0);
}

// ---- Tests -------------------------------------------------------------------

describe("M5-T2 your turn", () => {
  it("M5-T2-AC1: a pick that fills an empty queue sends «tocca a te» to the neighbouring seat", async () => {
    const f = await setupNeighbourEmpty("ac1");
    expect(eventsOfNextPick(f, 0)).toEqual([{ type: "YOUR_TURN", seatNo: 1 }]);
    await setTimeZone(at(f.players, 1), zoneWithLocalHour(DAY_HOUR));
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    const { result: res, logs } = await captureLogs(() =>
      postPick(f, 0, recorder.deps),
    );
    const responseText = await res.clone().text();

    expect(res.status).toBe(200);
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("tocca a te");
    expect(message.content).toContain("1 pacchetto in attesa");
    // Only the neighbour, never the picker.
    expectChannelMessage(message, f.draftId, [discordIdOf(at(f.players, 1))]);
    expect(message.content).not.toContain(discordIdOf(at(f.players, 0)));
    expect(message.flags).toBe(0);

    // Sent through the app's external fetch, to this group's webhook; the
    // fake accepts only the right token, so the stored message proves the
    // Worker decrypted it. The token never leaks.
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      webhookId,
    ]);
    expect(responseText).not.toContain(FAKE_TOKEN_PREFIX);
    expect(logs.map((l) => l.text).join("\n")).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M5-T2-AC1: at night in the player's time zone «tocca a te» is silent (flags 4096)", async () => {
    const night = await setupNeighbourEmpty("ac1night");
    await setTimeZone(at(night.players, 1), zoneWithLocalHour(NIGHT_HOUR));
    // The picker's own zone does not matter: daytime here.
    await setTimeZone(at(night.players, 0), zoneWithLocalHour(DAY_HOUR));
    const nightHook = await linkChannel(at(night.players, 0), night.groupId);
    const nightBefore = (await messagesFor(nightHook)).length;

    const day = await setupNeighbourEmpty("ac1day");
    await setTimeZone(at(day.players, 1), zoneWithLocalHour(DAY_HOUR));
    await setTimeZone(at(day.players, 0), zoneWithLocalHour(NIGHT_HOUR));
    const dayHook = await linkChannel(at(day.players, 0), day.groupId);
    const dayBefore = (await messagesFor(dayHook)).length;

    expect((await postPick(night, 0)).status).toBe(200);
    expect((await postPick(day, 0)).status).toBe(200);

    const silent = only(
      await newMessagesSince(nightHook, nightBefore),
      "night message",
    );
    expect(silent.content).toContain("tocca a te");
    expectChannelMessage(silent, night.draftId, [
      discordIdOf(at(night.players, 1)),
    ]);
    expect(silent.flags).toBe(4096);

    const loud = only(
      await newMessagesSince(dayHook, dayBefore),
      "day message",
    );
    expect(loud.content).toContain("tocca a te");
    expectChannelMessage(loud, day.draftId, [discordIdOf(at(day.players, 1))]);
    expect(loud.flags).toBe(0);
  });

  it("M5-T2-AC1: without a linked channel the pick sends nothing to Discord", async () => {
    const f = await setupNeighbourEmpty("ac1nochannel");
    const recorder = discordRecorder();

    const res = await postPick(f, 0, recorder.deps);

    expect(res.status).toBe(200);
    expect(await dbLog(f)).toHaveLength(f.log.length + 1);
    expect(recorder.discordCalls()).toEqual([]);
  });

  it("M5-T2-AC1: a channel marked invalid gets no «tocca a te»", async () => {
    const f = await setupNeighbourEmpty("ac1invalid");
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    await setWebhookStatus(f.groupId, "invalid");
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    const res = await postPick(f, 0, recorder.deps);

    expect(res.status).toBe(200);
    expect(recorder.discordCalls()).toEqual([]);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
  });
});

describe("M5-T2 full queue", () => {
  it("M5-T2-AC2: a pick into a queue that already has a pack sends no message", async () => {
    // First pick of the draft: seat 1 still holds its own pack.
    const f = await setup("ac2", []);
    expect(eventsOfNextPick(f, 0)).toEqual([]);
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    const res = await postPick(f, 0, recorder.deps);

    expect(res.status).toBe(200);
    expect(await dbLog(f)).toHaveLength(1);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
    expect(recorder.executeWebhookCalls()).toEqual([]);
  });
});

describe("M5-T2 round and draft end", () => {
  it("M5-T2-AC3: the end of a round sends one «nuovo round» mentioning every player", async () => {
    // Every decision of round 1 but the last one.
    const f = await setup(
      "ac3round",
      Array.from({ length: decisionsPerRound(TRI) - 1 }, () => null),
    );
    const state = stateOf(f, f.log);
    const lastSeat = balancedSeat(state);
    expect(eventsOfNextPick(f, lastSeat)).toEqual([
      { type: "ROUND_STARTED", round: 2, seats: [0, 1, 2] },
    ]);
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;

    const res = await postPick(f, lastSeat);

    expect(res.status).toBe(200);
    // One message only: no separate «tocca a te» at the start of a round.
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("round 2 di 2");
    expect(message.content).not.toContain("tocca a te");
    expectChannelMessage(message, f.draftId, f.players.map(discordIdOf));
  });

  it("M5-T2-AC3: the end of the draft sends one «draft finito» without mentions", async () => {
    // Every decision of the draft but the last one.
    const f = await setup(
      "ac3done",
      Array.from({ length: totalDecisions(TRI) - 1 }, () => null),
    );
    const state = stateOf(f, f.log);
    const lastSeat = balancedSeat(state);
    expect(eventsOfNextPick(f, lastSeat)).toEqual([{ type: "DRAFT_DONE" }]);
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;

    const res = await postPick(f, lastSeat);

    expect(res.status).toBe(200);
    expect(await draftStatus(f.draftId)).toBe("done");
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("è finito");
    expect(message.content).not.toContain("tocca a te");
    // A-026: nobody is mentioned.
    expectChannelMessage(message, f.draftId, []);
    expect(message.content).not.toMatch(/<@/);
  });
});

describe("M5-T2 webhook errors", () => {
  it("M5-T2-AC4: a Discord 500 does not undo the pick: 200, rows saved, error logged", async () => {
    const f = await setupNeighbourEmpty("ac4500");
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder(() =>
      Promise.resolve(
        Response.json({ message: "Internal error", code: 0 }, { status: 500 }),
      ),
    );

    const { result: res, logs } = await captureLogs(() =>
      postPick(f, 0, recorder.deps),
    );

    // The usual answer: seat 0 played its only pack.
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pack: null });
    const rows = await dbLog(f);
    expect(rows).toHaveLength(f.log.length + 1);
    expect(rows.at(-1)).toMatchObject({ seatNo: 0, seatPickNo: 1 });
    // The message was attempted, and nothing reached the channel.
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      webhookId,
    ]);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
    // The failure is logged with Discord's status, never with the token.
    const errors = logs.filter(
      (l) => l.method === "error" || l.method === "warn",
    );
    expect(
      errors.some((l) => l.text.includes("500")),
      `an error log with the status 500, got: ${JSON.stringify(logs)}`,
    ).toBe(true);
    expect(logs.map((l) => l.text).join("\n")).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M5-T2-AC4: a network error towards Discord does not undo the pick", async () => {
    const f = await setupNeighbourEmpty("ac4network");
    await linkChannel(at(f.players, 0), f.groupId);
    const recorder = discordRecorder(() =>
      Promise.reject(new TypeError("Network connection lost")),
    );

    const { result: res, logs } = await captureLogs(() =>
      postPick(f, 0, recorder.deps),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pack: null });
    expect(await dbLog(f)).toHaveLength(f.log.length + 1);
    expect(recorder.executeWebhookCalls()).toHaveLength(1);
    expect(
      logs.some((l) => l.method === "error" || l.method === "warn"),
      "the failure is logged",
    ).toBe(true);
    expect(logs.map((l) => l.text).join("\n")).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M5-T2-AC4: the response does not wait for Discord (the message goes out in the background)", async () => {
    const f = await setupNeighbourEmpty("ac4background");
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;

    // Execute Webhook is held until the response has arrived.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorder = discordRecorder(async (request) => {
      await gate;
      return fakeExternalFetch(request);
    });

    const app = createApp(recorder.deps);
    const ctx = createExecutionContext();
    const first = await Promise.race([
      Promise.resolve(app.fetch(picksRequest(f, 0), env, ctx)),
      timeoutAfter(2_000),
    ]);
    release();
    await waitOnExecutionContext(ctx);

    expect(first, "the response waited for the Discord call").toBeInstanceOf(
      Response,
    );
    expect((first as Response).status).toBe(200);
    // The message did go out, after the response.
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      webhookId,
    ]);
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("tocca a te");
  });
});

// Resolves to "timeout" after `ms`: a guard so a response that waits for the
// held Discord call fails the test instead of hanging it.
function timeoutAfter(ms: number): Promise<"timeout"> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve("timeout");
    }, ms);
  });
}
