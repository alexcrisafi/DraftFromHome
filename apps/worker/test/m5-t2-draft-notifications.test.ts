import {
  applyPick,
  replay,
  type DraftConfig,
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
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M5-T2: notifications on the events of the draft
// (design: Motore del draft > Pick: procedura del server, steps 6 and 7;
// Integrazione Discord > Messaggi nel canale; D-044, D-051, A-036, A-044).
//
// M5-T2-AC1 and AC2 («tocca a te») are retired by D-051: the waves of picks
// are tested in m10-t4-round-notices.test.ts.
//
// Contract:
// - After a committed POST /api/drafts/:id/picks, the Worker computes the
//   notice of that decision from its place in the log (D-044, D-051) and
//   sends the message to the group's webhook in the background
//   (ExecutionContext.waitUntil). The default createApp() does it, through
//   AppDeps.externalFetch (D-031); in tests that is the Discord fake.
// - The decision that closes a round: one «Inizia il round r di N» mentioning
//   every seated player (A-044). The last decision: one «draft finito»
//   without mentions (A-036). Every player is in a daytime zone here, so the
//   messages are not silent (A-042).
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

// Decisions per seat after the log plus `seatNo`'s next decision: a check
// that each fixture really is the case the test is about.
function decisionsAround(
  f: Fixture,
  seatNo: number,
): { before: number[]; after: number[] } {
  const state = stateOf(f, f.log);
  const outcome = expectOk(
    applyPick(
      replayInput(f, f.log),
      { seatNo, ...nextPick(state, seatNo) },
      Date.now(),
    ),
  );
  return {
    before: state.seats.map((seat) => seat.decisions),
    after: outcome.state.seats.map((seat) => seat.decisions),
  };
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
    const player = await loginAs(`m5t2_${tag}_p${String(i)}`);
    // Day for everyone: the messages are not silent (A-042).
    await setTimeZone(player, zoneWithLocalHour(DAY_HOUR));
    players.push(player);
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

// Seats 1 and 2 have made their first decision: seat 0's next pick
// completes pick 1 of round 1 and sends «Tutti hanno scelto il pick 1»
// (D-051). Seat 2 passed its pack to seat 0, so seat 0 still has a pack
// after the pick.
async function setupPickOneAlmostDone(tag: string): Promise<Fixture> {
  const f = await setup(tag, [1, 2]);
  const { before, after } = decisionsAround(f, 0);
  expect(before).toEqual([0, 1, 1]);
  expect(after).toEqual([1, 1, 1]);
  return f;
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

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  return at(items, 0);
}

// ---- Tests -------------------------------------------------------------------

describe("M5-T2 round and draft end", () => {
  it("M5-T2-AC3: the end of a round sends one «nuovo round» mentioning every player", async () => {
    // Every decision of round 1 but the last one.
    const f = await setup(
      "ac3round",
      Array.from({ length: decisionsPerRound(TRI) - 1 }, () => null),
    );
    const state = stateOf(f, f.log);
    const lastSeat = balancedSeat(state);
    // The decision closes round 1: every seat reaches D = 5 decisions.
    expect(Math.min(...decisionsAround(f, lastSeat).after)).toBe(5);
    expect(stateOf(f, f.log).round).toBe(1);
    const webhookId = await linkChannel(at(f.players, 0), f.groupId);
    const before = (await messagesFor(webhookId)).length;

    const res = await postPick(f, lastSeat);

    expect(res.status).toBe(200);
    // One message only: no separate «tocca a te» at the start of a round.
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages stored by the Discord fake",
    );
    expect(message.content).toContain("Inizia il round 2 di 2");
    expect(message.content).not.toContain("tocca a te");
    expect(message.content).not.toContain("Tutti hanno scelto");
    expectChannelMessage(message, f.draftId, f.players.map(discordIdOf));
    expect(message.flags).toBe(0);
  });

  it("M5-T2-AC3: the end of the draft sends one «draft finito» without mentions", async () => {
    // Every decision of the draft but the last one.
    const f = await setup(
      "ac3done",
      Array.from({ length: totalDecisions(TRI) - 1 }, () => null),
    );
    const state = stateOf(f, f.log);
    const lastSeat = balancedSeat(state);
    // The last decision of the draft: every seat reaches 2 × 5 decisions.
    expect(Math.min(...decisionsAround(f, lastSeat).after)).toBe(10);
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
    expect(message.content).not.toContain("Tutti hanno scelto");
    expect(message.content).not.toContain("Inizia il round");
    // A-036: nobody is mentioned.
    expectChannelMessage(message, f.draftId, []);
    expect(message.content).not.toMatch(/<@/);
    expect(message.flags).toBe(0);
  });
});

describe("M5-T2 webhook errors", () => {
  it("M5-T2-AC4: a Discord 500 does not undo the pick: 200, rows saved, error logged", async () => {
    const f = await setupPickOneAlmostDone("ac4500");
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

    // The usual answer (D-059, M10-T9-AC11): the pick is done and the next
    // pack (the one seat 2 passed) waits in the queue, unopened.
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      pack: null,
      picked: { seatPickNo: 1, autopicked: false },
      queued: 1,
    });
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
    const f = await setupPickOneAlmostDone("ac4network");
    await linkChannel(at(f.players, 0), f.groupId);
    const recorder = discordRecorder(() =>
      Promise.reject(new TypeError("Network connection lost")),
    );

    const { result: res, logs } = await captureLogs(() =>
      postPick(f, 0, recorder.deps),
    );

    expect(res.status).toBe(200);
    // D-059, M10-T9-AC11: the pick is done; the next pack waits unopened.
    expect(await res.json()).toMatchObject({
      pack: null,
      picked: { seatPickNo: 1, autopicked: false },
    });
    expect(await dbLog(f)).toHaveLength(f.log.length + 1);
    expect(recorder.executeWebhookCalls()).toHaveLength(1);
    expect(
      logs.some((l) => l.method === "error" || l.method === "warn"),
      "the failure is logged",
    ).toBe(true);
    expect(logs.map((l) => l.text).join("\n")).not.toContain(FAKE_TOKEN_PREFIX);
  });

  it("M5-T2-AC4: the response does not wait for Discord (the message goes out in the background)", async () => {
    const f = await setupPickOneAlmostDone("ac4background");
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
    expect(message.content).toContain("Tutti hanno scelto il pick 1!");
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
