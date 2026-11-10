import {
  applyPick,
  replay,
  type DraftConfig,
  type DraftState,
  type EngineResult,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { drafts } from "../src/db/schema";
import type { Draft } from "../src/drafts/store";
import { createExternalFetch } from "../src/externals";
import { committedPickNotices } from "../src/notify/draft-events";
import { discordDraftEvents } from "../src/notify/draft-notifier";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import { isPicksInsert, spyD1, type D1Spy } from "./helpers/d1-spy";
import {
  discordIdOf,
  discordRecorder,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  setWebhookStatus,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  foundIdxs,
  insertGroup,
  readPickRows,
  seedDraft,
  testCube,
  toPickRecord,
} from "./helpers/draft-seed";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T4: channel notices by waves of picks (D-051;
// design: Motore del draft > Pick: procedura del server, steps 6 and 7;
// Integrazione Discord > Messaggi nel canale, Promemoria e fascia notturna;
// A-001, A-036, A-042, A-043, A-044, D-044).
//
// Contract (M10-T4 plan):
// - D = packSize / picksPerPass. After a committed POST /api/drafts/:id/picks
//   the Worker reads seat_no and seat_pick_no of the log, and the decision
//   that raises G (the fewest decisions of a seat) to w sends one message:
//   the last decision of the draft «draft finito» without mentions (A-036);
//   w multiple of D «Inizia il round r di N» with every player (A-044); else
//   «Tutti hanno scelto il pick k! Via al pick k+1 (round r di N)» with every
//   player (A-043). Any other decision sends nothing: no «tocca a te».
// - The start sends one «draft iniziato» with every seated player.
// - Every draft message is silent (flags 4096) when it is 00:00–07:59 for at
//   least one player of the draft (A-001, A-042); else flags 0.
// - committedPickNotices(db, draft, decision) in src/notify/draft-events.ts
//   gives the notices of a committed decision; the sink of
//   discordDraftEvents(fetchFor)(env) reads the group's channel first, calls
//   loadNotices only for a working channel, and reads the players only when
//   a message goes out. Never cube_cards.
//
// The pick paths use the real clock, so every player gets a zone where it is
// surely day (or night) now (helpers/time-zones.ts). Drafts are seeded with
// SQL with a pick log played by the engine; the tested picks go through the
// real API, and callApp waits for the background work. D1 and the fake's
// message list are shared by the whole file: every test has its own users,
// group and webhook id.

/** 3 players, 2 packs of 5 cards, pick 1: D = 5. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

/** 3 players, 2 packs of 6 cards, pick 2: D = 3 decisions. */
const TRI_P2: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

/** 2 players, 2 packs of 3 cards, pick 1: D = 3, 12 decisions. */
const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
};

/** 3 players, 2 packs of 4 cards, pick 2: D = 2, 12 decisions. */
const TRI_P2_SHORT: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 4,
  picksPerPass: 2,
};

const CUBE_ROWS = 44;
const NOT_FOUND_POSITIONS = [3, 10, 18, 27, 36];
const SUPPRESS_NOTIFICATIONS = 4096;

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

type EngineInput = {
  config: DraftConfig;
  idxs: number[];
  seed: string;
  startedAt: number;
};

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

type PickBody = { seatPickNo: number; cardIdxs: number[] };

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

// The seat with a pack and the fewest decisions (lowest seatNo on ties).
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
    throw new Error("no seat with a pack");
  }
  return best;
}

// The seat with a pack and the highest seatNo: an unbalanced order.
function lastReadySeat(state: DraftState): number {
  const ready = state.seats.flatMap((seat, s) =>
    seat.queue.length > 0 ? [s] : [],
  );
  return at(ready, ready.length - 1);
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

function balancedLog(decisions: number): null[] {
  return Array.from({ length: decisions }, () => null);
}

function decisionsOf(state: DraftState): number[] {
  return state.seats.map((seat) => seat.decisions);
}

// ---- Fixtures ----------------------------------------------------------------

type Fixture = EngineInput & {
  tag: string;
  // players[seatNo] sits at seatNo.
  players: TestUser[];
  groupId: string;
  draftId: string;
  // Pick log written before the test.
  log: PickRecord[];
  // The linked webhook, or null without a channel.
  webhookId: string | null;
};

type SetupOptions = {
  // Local hour of each player (default: day for everyone).
  hours?: readonly number[];
  // Link the group's channel (default true).
  channel?: boolean;
};

// A running draft of `config` whose seeded log is `seats` (seat numbers, or
// null for the balanced seat).
async function setup(
  tag: string,
  config: DraftConfig,
  seats: readonly (number | null)[],
  options: SetupOptions = {},
): Promise<Fixture> {
  const players: TestUser[] = [];
  for (let i = 0; i < config.players; i += 1) {
    const player = await loginAs(`m10t4_${tag}_p${String(i)}`);
    await setTimeZone(
      player,
      zoneWithLocalHour(options.hours?.[i] ?? DAY_HOUR),
    );
    players.push(player);
  }
  const admin = at(players, 0);
  const groupId = await insertGroup(
    env.DB,
    `M10-T4 ${tag}`,
    admin.userId,
    players.slice(1).map((p) => p.userId),
  );
  const cards = testCube(`m10t4${tag}`, CUBE_ROWS, NOT_FOUND_POSITIONS);
  const seed = `m10t4-${tag}-seed`;
  const startedAt = Date.now() - 3_600_000;
  const engineInput = { config, idxs: foundIdxs(cards), seed, startedAt };
  const log = playSeats(engineInput, seats);
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status: "running",
    config,
    cards,
    seats: players.map((p) => p.userId),
    seed,
    startedAt,
    picks: log,
  });
  const webhookId =
    options.channel === false ? null : await linkChannel(admin, groupId);
  return {
    ...engineInput,
    tag,
    players,
    groupId,
    draftId,
    log,
    webhookId,
  };
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

async function dbLog(f: Fixture): Promise<PickRecord[]> {
  return (await readPickRows(env.DB, f.draftId)).map(toPickRecord);
}

async function currentState(f: Fixture): Promise<DraftState> {
  return stateOf(f, await dbLog(f));
}

function pickRequest(f: Fixture, seatNo: number, body: PickBody): Request {
  return apiRequest(`/api/drafts/${encodeURIComponent(f.draftId)}/picks`, {
    method: "POST",
    cookie: at(f.players, seatNo).cookie,
    json: body,
  });
}

// POST /picks for `seatNo`'s next decision, from the log now in D1; waits
// for the background work.
async function postPick(
  f: Fixture,
  seatNo: number,
  deps: AppDeps = {},
): Promise<Response> {
  const state = await currentState(f);
  return callApp(pickRequest(f, seatNo, nextPick(state, seatNo)), deps);
}

// Posts the next decision of `seatNo` and returns the new channel messages.
async function pickAndRead(
  f: Fixture,
  seatNo: number,
  deps: AppDeps = {},
): Promise<StoredMessage[]> {
  const hook = hookOf(f);
  const before = (await messagesFor(hook)).length;
  const res = await postPick(f, seatNo, deps);
  expect(res.status, `pick of seat ${String(seatNo)}`).toBe(200);
  return newMessagesSince(hook, before);
}

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  return at(items, 0);
}

async function draftStatus(draftId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status;
}

// ---- Messages ----------------------------------------------------------------

const PICK_DONE_TEXT =
  /Tutti hanno scelto il pick (\d+)! Via al pick (\d+) \(round (\d+) di (\d+)\)/;

// A short label of a channel message: "pick k/r" for «Tutti hanno scelto il
// pick k» of round r, "round r", "done", "start", else the content.
function kindOf(message: StoredMessage): string {
  const pick = PICK_DONE_TEXT.exec(message.content);
  if (pick !== null) {
    const [, k = "", next = "", round = ""] = pick;
    expect(Number(next), message.content).toBe(Number(k) + 1);
    return `pick ${k}/${round}`;
  }
  const round = /Inizia il round (\d+) di (\d+)/.exec(message.content);
  if (round !== null) {
    return `round ${round[1] ?? ""}`;
  }
  if (message.content.includes("è finito")) {
    return "done";
  }
  if (message.content.includes("è iniziato")) {
    return "start";
  }
  return `other: ${message.content}`;
}

function expectPickDone(
  message: StoredMessage,
  f: Fixture,
  k: number,
  round: number,
): void {
  expect(message.content).toContain(
    `Tutti hanno scelto il pick ${String(k)}! Via al pick ${String(k + 1)} (round ${String(round)} di ${String(f.config.packsPerPlayer)}) nel draft`,
  );
  expect(message.content).not.toContain("tocca a te");
  expect(message.content).not.toContain("Inizia il round");
  expectChannelMessage(message, f.draftId, f.players.map(discordIdOf));
}

// ---- Lobby (start) -------------------------------------------------------------

type Lobby = {
  admin: TestUser;
  players: TestUser[];
  bystander: TestUser;
  groupId: string;
  draftId: string;
  webhookId: string;
};

// A lobby of TRI with three joined players, an admin who does not play and a
// group member who did not join. `hours` are the players' local hours; the
// admin and the bystander are at `othersHour`.
async function seedLobby(
  tag: string,
  hours: readonly number[],
  othersHour: number,
): Promise<Lobby> {
  const players: TestUser[] = [];
  for (let i = 0; i < TRI.players; i += 1) {
    const player = await loginAs(`m10t4_${tag}_p${String(i)}`);
    await setTimeZone(player, zoneWithLocalHour(hours[i] ?? DAY_HOUR));
    players.push(player);
  }
  const admin = await loginAs(`m10t4_${tag}_admin`);
  const bystander = await loginAs(`m10t4_${tag}_bystander`);
  for (const other of [admin, bystander]) {
    await setTimeZone(other, zoneWithLocalHour(othersHour));
  }
  const groupId = await insertGroup(
    env.DB,
    `M10-T4 ${tag}`,
    admin.userId,
    [...players, bystander].map((u) => u.userId),
  );
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status: "lobby",
    config: TRI,
    cards: testCube(`m10t4${tag}`, CUBE_ROWS, NOT_FOUND_POSITIONS),
    seats: players.map((p) => p.userId),
  });
  const webhookId = await linkChannel(admin, groupId);
  return { admin, players, bystander, groupId, draftId, webhookId };
}

async function startAndRead(lobby: Lobby): Promise<StoredMessage[]> {
  const before = (await messagesFor(lobby.webhookId)).length;
  const res = await callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(lobby.draftId)}/start`, {
      method: "POST",
      cookie: lobby.admin.cookie,
    }),
  );
  expect(res.status).toBe(200);
  return newMessagesSince(lobby.webhookId, before);
}

// ---- Concurrency -----------------------------------------------------------------

// A D1 spy that holds every batch writing picks until `count` of them have
// arrived, so `count` concurrent picks are all validated against the same
// log before any commits. A guard timeout lets a test fail instead of hang.
function pickBarrier(count: number): { spy: D1Spy; arrived: () => number } {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  const spy = spyD1(env.DB, {
    beforeBatch: async (sqls) => {
      if (!sqls.some(isPicksInsert)) {
        return;
      }
      arrived += 1;
      if (arrived >= count) {
        open();
      }
      await Promise.race([all, guardTimeout(3_000)]);
    },
  });
  return { spy, arrived: () => arrived };
}

function guardTimeout(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// ---- Tests -------------------------------------------------------------------

describe("M10-T4 draft started", () => {
  it("M10-T4-AC1: the start sends one «draft iniziato» mentioning every seated player and nobody else", async () => {
    const lobby = await seedLobby(
      "ac1",
      [DAY_HOUR, DAY_HOUR, DAY_HOUR],
      DAY_HOUR,
    );

    const sent = await startAndRead(lobby);

    const message = only(sent, "messages after the start");
    expect(kindOf(message)).toBe("start");
    expectChannelMessage(
      message,
      lobby.draftId,
      lobby.players.map(discordIdOf),
    );
    expect(message.content).not.toContain(discordIdOf(lobby.admin));
    expect(message.content).not.toContain(discordIdOf(lobby.bystander));
    expect(message.flags).toBe(0);
  });
});

describe("M10-T4 pick done by everyone", () => {
  it("M10-T4-AC3: the decision that completes pick 1 sends one «Tutti hanno scelto il pick 1! Via al pick 2» with the round and every player; the others send nothing", async () => {
    // Seat 1 has decided once.
    const f = await setup("ac3first", TRI, [1]);

    // Seat 2: decisions [0, 1, 1], pick 1 is not done.
    expect(await pickAndRead(f, 2), "seat 2").toEqual([]);
    expect(decisionsOf(await currentState(f))).toEqual([0, 1, 1]);

    // Seat 0: decisions [1, 1, 1], pick 1 is done by everyone.
    const message = only(await pickAndRead(f, 0), "seat 0");
    expect(kindOf(message)).toBe("pick 1/1");
    expectPickDone(message, f, 1, 1);
    expect(message.flags).toBe(0);
  });

  it("M10-T4-AC3: in round 2 the message counts the picks of the round (pick 3 of round 2)", async () => {
    // Every seat has (2−1)·5 + 3 = 8 decisions after 24 balanced decisions.
    const f = await setup("ac3round2", TRI, balancedLog(23));
    const state = stateOf(f, f.log);
    expect(state.round).toBe(2);
    const seatNo = balancedSeat(state);
    expect(decisionsOf(state)).toEqual([8, 8, 7]);
    expect(seatNo).toBe(2);

    const message = only(await pickAndRead(f, seatNo), "messages");
    expect(kindOf(message)).toBe("pick 3/2");
    expectPickDone(message, f, 3, 2);
    expect(decisionsOf(await currentState(f))).toEqual([8, 8, 8]);
  });

  it("M10-T4-AC3: with Pick 2 k counts the decisions, not the cards", async () => {
    // 6 cards, pick 2: D = 3. Seats 1 and 2 have decided once.
    const f = await setup("ac3pick2", TRI_P2, [1, 2]);

    const first = only(await pickAndRead(f, 0), "pick 1 of the decisions");
    expectPickDone(first, f, 1, 1);

    expect(await pickAndRead(f, 1), "seat 1, second decision").toEqual([]);
    expect(await pickAndRead(f, 2), "seat 2, second decision").toEqual([]);
    // M10-T26-AC2 (A-078): the decision that completes pick 2 leaves only
    // 2-card packs, which the server picks at once: «pick 2», then the
    // round message of those forced picks, in this order.
    const sent = await pickAndRead(f, 0);
    expect(sent.map(kindOf), "pick 2 of the decisions").toEqual([
      "pick 2/1",
      "round 2",
    ]);
    // «pick 2», not «pick 4» (the cards 3–4).
    expectPickDone(at(sent, 0), f, 2, 1);
    expect(decisionsOf(await currentState(f))).toEqual([3, 3, 3]);
  });
});

describe("M10-T4 round and draft end", () => {
  it("M10-T4-AC4: the decision that closes a round sends only «Inizia il round 2 di 2», with every player", async () => {
    for (const [tag, config] of [
      ["ac4p1", TRI],
      ["ac4p2", TRI_P2],
    ] as const) {
      const perRound = (config.players * config.packSize) / config.picksPerPass;
      const f = await setup(tag, config, balancedLog(perRound - 1));
      const seatNo = balancedSeat(stateOf(f, f.log));

      const sent = await pickAndRead(f, seatNo);

      const message = only(sent, `${tag}: messages`);
      expect(kindOf(message), tag).toBe("round 2");
      expect(message.content, tag).toContain("Inizia il round 2 di 2");
      expect(message.content, tag).not.toContain("Tutti hanno scelto");
      expectChannelMessage(message, f.draftId, f.players.map(discordIdOf));
      expect(message.flags, tag).toBe(0);
      expect((await currentState(f)).round, tag).toBe(2);
    }
  });

  it("M10-T4-AC5: the last decision sends only «draft finito», without mentions", async () => {
    const total =
      (TRI.players * TRI.packsPerPlayer * TRI.packSize) / TRI.picksPerPass;
    const f = await setup("ac5", TRI, balancedLog(total - 1));
    const seatNo = balancedSeat(stateOf(f, f.log));

    const sent = await pickAndRead(f, seatNo);

    const message = only(sent, "messages");
    expect(kindOf(message)).toBe("done");
    expect(message.content).not.toContain("Tutti hanno scelto");
    expect(message.content).not.toContain("Inizia il round");
    expectChannelMessage(message, f.draftId, []);
    expect(message.content).not.toMatch(/<@/);
    expect(message.flags).toBe(0);
    expect(await draftStatus(f.draftId)).toBe("done");
  });
});

describe("M10-T4 no personal «tocca a te»", () => {
  it("M10-T4-AC6: a pick that fills the neighbour's empty queue without completing the pick sends nothing", async () => {
    // Seat 1 has played its own pack: its queue is empty. Seat 0 passes to
    // seat 1 (round 1: seat + 1).
    const f = await setup("ac6", TRI, [1]);
    const state = stateOf(f, f.log);
    expect(at(state.seats, 1).queue).toHaveLength(0);
    const recorder = discordRecorder();

    const sent = await pickAndRead(f, 0, recorder.deps);

    const after = await currentState(f);
    expect(at(after.seats, 1).queue).toHaveLength(1);
    expect(decisionsOf(after)).toEqual([1, 1, 0]);
    expect(sent).toEqual([]);
    expect(recorder.executeWebhookCalls()).toEqual([]);
  });
});

describe("M10-T4 silent at night", () => {
  it("M10-T4-AC7: the pick message is silent when one player is at night, loud when it is day for everyone", async () => {
    const night = await setup("ac7picknight", TRI, [1, 2], {
      hours: [DAY_HOUR, DAY_HOUR, NIGHT_HOUR],
    });
    const day = await setup("ac7pickday", TRI, [1, 2]);

    const silent = only(await pickAndRead(night, 0), "night");
    expectPickDone(silent, night, 1, 1);
    expect(silent.flags).toBe(SUPPRESS_NOTIFICATIONS);

    const loud = only(await pickAndRead(day, 0), "day");
    expectPickDone(loud, day, 1, 1);
    expect(loud.flags).toBe(0);
  });

  it("M10-T4-AC7: the round and the draft done messages are silent when one player is at night", async () => {
    const perRound = (TRI.players * TRI.packSize) / TRI.picksPerPass;
    const round = await setup("ac7round", TRI, balancedLog(perRound - 1), {
      hours: [NIGHT_HOUR, DAY_HOUR, DAY_HOUR],
    });
    const done = await setup("ac7done", TRI, balancedLog(2 * perRound - 1), {
      hours: [DAY_HOUR, NIGHT_HOUR, DAY_HOUR],
    });

    const roundMessage = only(
      await pickAndRead(round, balancedSeat(stateOf(round, round.log))),
      "round",
    );
    expect(kindOf(roundMessage)).toBe("round 2");
    expect(roundMessage.flags).toBe(SUPPRESS_NOTIFICATIONS);

    const doneMessage = only(
      await pickAndRead(done, balancedSeat(stateOf(done, done.log))),
      "done",
    );
    expect(kindOf(doneMessage)).toBe("done");
    expect(doneMessage.flags).toBe(SUPPRESS_NOTIFICATIONS);
  });

  it("M10-T4-AC7: the start message is silent when one player is at night; the admin who does not play and the bystander do not count", async () => {
    const night = await seedLobby(
      "ac7startnight",
      [DAY_HOUR, NIGHT_HOUR, DAY_HOUR],
      DAY_HOUR,
    );
    const day = await seedLobby(
      "ac7startday",
      [DAY_HOUR, DAY_HOUR, DAY_HOUR],
      NIGHT_HOUR,
    );

    const silent = only(await startAndRead(night), "night start");
    expect(kindOf(silent)).toBe("start");
    expect(silent.flags).toBe(SUPPRESS_NOTIFICATIONS);

    const loud = only(await startAndRead(day), "day start");
    expect(kindOf(loud)).toBe("start");
    expect(loud.flags).toBe(0);
  });
});

describe("M10-T4 hostile names", () => {
  it("M10-T4-AC8: a draft name with @everyone or <@123> adds no mentions to the pick message", async () => {
    const f = await setup("ac8", TRI, [1, 2]);
    await env.DB.prepare("UPDATE drafts SET cube_name = ? WHERE id = ?")
      .bind("@everyone <@123> @here", f.draftId)
      .run();

    const message = only(await pickAndRead(f, 0), "messages");

    expect(kindOf(message)).toBe("pick 1/1");
    for (const text of ["@everyone", "<@123>", "@here"]) {
      expect(message.content).not.toContain(text);
    }
    expect(message.allowed_mentions).toEqual({
      parse: [],
      users: f.players.map(discordIdOf),
    });
    expectChannelMessage(message, f.draftId, f.players.map(discordIdOf));
  });
});

describe("M10-T4 each message once", () => {
  it("M10-T4-AC9: two parallel picks that complete the same pick send one message", async () => {
    // Seat 0 has decided; seats 1 and 2 decide at the same time.
    const f = await setup("ac9parallel", TRI, [0]);
    const hook = hookOf(f);
    const before = (await messagesFor(hook)).length;
    const state = stateOf(f, f.log);
    const { spy, arrived } = pickBarrier(2);
    const testEnv = { ...env, DB: spy.db };

    const responses = await Promise.all(
      [1, 2].map((seatNo) =>
        callApp(pickRequest(f, seatNo, nextPick(state, seatNo)), {}, testEnv),
      ),
    );

    expect(arrived(), "both picks reached the commit together").toBe(2);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(decisionsOf(await currentState(f))).toEqual([1, 1, 1]);
    const message = only(await newMessagesSince(hook, before), "messages");
    expectPickDone(message, f, 1, 1);
  });

  it("M10-T4-AC9: a double tap (409) sends no other message", async () => {
    const f = await setup("ac9double", TRI, [1, 2]);
    const hook = hookOf(f);
    const body = nextPick(stateOf(f, f.log), 0);

    const before = (await messagesFor(hook)).length;
    const first = await callApp(pickRequest(f, 0, body));
    expect(first.status).toBe(200);
    expectPickDone(
      only(await newMessagesSince(hook, before), "first tap"),
      f,
      1,
      1,
    );

    const recorder = discordRecorder();
    const afterFirst = (await messagesFor(hook)).length;
    const second = await callApp(pickRequest(f, 0, body), recorder.deps);
    expect(second.status).toBe(409);
    expect(await newMessagesSince(hook, afterFirst)).toEqual([]);
    expect(recorder.executeWebhookCalls()).toEqual([]);
  });

  it("M10-T4-AC9: two identical taps in parallel: one 200, one 409, one message", async () => {
    const f = await setup("ac9doubleparallel", TRI, [1, 2]);
    const hook = hookOf(f);
    const before = (await messagesFor(hook)).length;
    const body = nextPick(stateOf(f, f.log), 0);
    const { spy } = pickBarrier(2);
    const testEnv = { ...env, DB: spy.db };

    const responses = await Promise.all([
      callApp(pickRequest(f, 0, body), {}, testEnv),
      callApp(pickRequest(f, 0, body), {}, testEnv),
    ]);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await dbLog(f)).toHaveLength(f.log.length + 1);
    expectPickDone(
      only(await newMessagesSince(hook, before), "messages"),
      f,
      1,
      1,
    );
  });

  it("M10-T4-AC9: a whole draft sends packs × (D−1) pick messages, packs − 1 round messages and one «draft finito», in order", async () => {
    const cases: [string, DraftConfig, string[]][] = [
      // D = 3.
      [
        "ac9wholep1",
        DUO,
        ["pick 1/1", "pick 2/1", "round 2", "pick 1/2", "pick 2/2", "done"],
      ],
      // D = 2: one pick message per round.
      ["ac9wholep2", TRI_P2_SHORT, ["pick 1/1", "round 2", "pick 1/2", "done"]],
    ];
    for (const [tag, config, expected] of cases) {
      const f = await setup(tag, config, []);
      const hook = hookOf(f);
      const before = (await messagesFor(hook)).length;
      const total =
        (config.players * config.packsPerPlayer * config.packSize) /
        config.picksPerPass;

      // M10-T26-AC2: the last decision of every pack is forced and made by
      // the server, so fewer calls than decisions play the whole draft.
      let calls = 0;
      while ((await currentState(f)).status !== "done") {
        expect(calls, `${tag}: calls`).toBeLessThan(total);
        const seatNo = lastReadySeat(await currentState(f));
        const res = await postPick(f, seatNo);
        calls += 1;
        expect(res.status, `${tag}: call ${String(calls)}`).toBe(200);
      }
      expect(calls, `${tag}: manual decisions`).toBe(
        total - config.players * config.packsPerPlayer,
      );

      expect(await draftStatus(f.draftId), tag).toBe("done");
      const sent = await newMessagesSince(hook, before);
      const kinds = sent.map(kindOf);
      expect(kinds, tag).toEqual(expected);
      const d = config.packSize / config.picksPerPass;
      const packs = config.packsPerPlayer;
      expect(
        kinds.filter((k) => k.startsWith("pick ")),
        tag,
      ).toHaveLength(packs * (d - 1));
      expect(
        kinds.filter((k) => k.startsWith("round ")),
        tag,
      ).toHaveLength(packs - 1);
      expect(
        kinds.filter((k) => k === "done"),
        tag,
      ).toHaveLength(1);
      for (const message of sent) {
        expect(message.content, tag).not.toContain("tocca a te");
      }
    }
  });
});

// ---- D1 reads of the notices -------------------------------------------------------

// Tables named after FROM or JOIN in a statement.
function tablesRead(sql: string): string[] {
  return [...sql.matchAll(/\b(?:from|join)\s+["`[]?(\w+)/gi)].map((m) =>
    (m[1] ?? "").toLowerCase(),
  );
}

function isSelect(sql: string): boolean {
  return /^\s*select\b/i.test(sql);
}

// The columns between SELECT and the first FROM.
function selectList(sql: string): string {
  const match = /^\s*select\b([\s\S]*?)\bfrom\b/i.exec(sql);
  return match?.[1] ?? "";
}

type ReadLog = { sql: string; tables: string[] }[];

function readsOf(spy: D1Spy): ReadLog {
  return spy.calls
    .filter((call) => isSelect(call.sql))
    .map((call) => ({ sql: call.sql, tables: tablesRead(call.sql) }));
}

function readTables(reads: ReadLog): string[] {
  return [...new Set(reads.flatMap((r) => r.tables))].sort();
}

function firstRead(reads: ReadLog, table: string): number {
  return reads.findIndex((r) => r.tables.includes(table));
}

async function draftRow(draftId: string): Promise<Draft> {
  const [row] = await drizzle(env.DB)
    .select()
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .limit(1);
  if (row === undefined) {
    throw new Error("no draft row");
  }
  return row;
}

// Runs the notices of the last decision of the seeded log the way the pick
// does after the commit: the default sink of the group's channel over the
// fakes, with a D1 spy given both to the sink's env and to
// committedPickNotices. Returns the spy and the new channel messages.
async function notifyLastDecision(
  f: Fixture,
): Promise<{ spy: D1Spy; sent: StoredMessage[] }> {
  expect(
    committedPickNotices,
    "committedPickNotices exported by src/notify/draft-events.ts",
  ).toBeTypeOf("function");
  const last = f.log.at(-1);
  if (last === undefined) {
    throw new Error("empty log");
  }
  const decision = { seatNo: last.seatNo, seatPickNo: last.seatPickNo };
  const draft = await draftRow(f.draftId);
  const before =
    f.webhookId === null ? 0 : (await messagesFor(f.webhookId)).length;
  const spy = spyD1(env.DB);
  const sink = discordDraftEvents(createExternalFetch)({ ...env, DB: spy.db });
  await sink(draft, () => committedPickNotices(spy.db, draft, decision));
  const sent =
    f.webhookId === null ? [] : await newMessagesSince(f.webhookId, before);
  return { spy, sent };
}

const OTHER_PICK_COLUMNS = [
  "card_idx",
  "slot",
  "round",
  "pick_no",
  "pack_origin_seat",
  "created_at",
];

function expectReducedPicksReads(reads: ReadLog): void {
  const picksReads = reads.filter((r) => r.tables.includes("picks"));
  expect(picksReads.length, "reads of picks").toBeGreaterThan(0);
  for (const { sql } of picksReads) {
    const columns = selectList(sql);
    expect(columns, sql).toMatch(/\bseat_no\b/);
    expect(columns, sql).toMatch(/\bseat_pick_no\b/);
    for (const column of OTHER_PICK_COLUMNS) {
      expect(columns, `${column} in ${sql}`).not.toMatch(
        new RegExp(`\\b${column}\\b`),
      );
    }
  }
}

describe("M10-T4 D1 reads after a pick", () => {
  it("M10-T4-AC11: without a working channel only the group's channel is read, and nothing is sent", async () => {
    // Seat 0's decision completes pick 1: it would send a message.
    const none = await setup("ac11nochannel", TRI, [1, 2, 0], {
      channel: false,
    });
    const invalid = await setup("ac11invalid", TRI, [1, 2, 0]);
    await setWebhookStatus(invalid.groupId, "invalid");

    for (const f of [none, invalid]) {
      const { spy, sent } = await notifyLastDecision(f);
      const reads = readsOf(spy);
      expect(readTables(reads), f.tag).toEqual(["groups"]);
      expect(
        spy.calls.filter((c) => !isSelect(c.sql)),
        `${f.tag}: writes`,
      ).toEqual([]);
      expect(sent, f.tag).toEqual([]);
    }
  });

  it("M10-T4-AC11: a pick without a message reads the channel and only seat_no and seat_pick_no of the picks, not the players", async () => {
    // Seat 1's first decision: decisions [0, 1, 0], no wave completed.
    const f = await setup("ac11quiet", TRI, [1]);

    const { spy, sent } = await notifyLastDecision(f);

    const reads = readsOf(spy);
    expect(readTables(reads)).toEqual(["groups", "picks"]);
    expectReducedPicksReads(reads);
    expect(firstRead(reads, "groups")).toBeLessThan(firstRead(reads, "picks"));
    expect(sent).toEqual([]);
  });

  it("M10-T4-AC11: a pick with a message also reads the players, after the channel and the picks; never cube_cards", async () => {
    const f = await setup("ac11message", TRI, [1, 2, 0]);

    const { spy, sent } = await notifyLastDecision(f);

    const reads = readsOf(spy);
    expect(readTables(reads).filter((t) => t !== "users")).toEqual([
      "draft_players",
      "groups",
      "picks",
    ]);
    expectReducedPicksReads(reads);
    const groups = firstRead(reads, "groups");
    const picksAt = firstRead(reads, "picks");
    const playersAt = firstRead(reads, "draft_players");
    expect(groups).toBeLessThan(picksAt);
    expect(picksAt).toBeLessThan(playersAt);
    expect(spy.calls.some((c) => /cube_cards/i.test(c.sql))).toBe(false);
    expectPickDone(only(sent, "messages"), f, 1, 1);
  });

  it("M10-T4-AC11: a whole pick through the API never reads cube_cards for the notices", async () => {
    // The pick itself reads the cube (replay and the answer's cards); the
    // notices must not add reads: the cube_cards reads are the same as for
    // the same pick in a group without a channel.
    const withChannel = await setup("ac11apiwith", TRI, [1, 2]);
    const withoutChannel = await setup("ac11apiwithout", TRI, [1, 2], {
      channel: false,
    });
    const cubeReads = async (f: Fixture): Promise<number> => {
      const spy = spyD1(env.DB);
      const state = stateOf(f, f.log);
      const res = await callApp(
        pickRequest(f, 0, nextPick(state, 0)),
        {},
        { ...env, DB: spy.db },
      );
      expect(res.status, f.tag).toBe(200);
      return spy.calls.filter((c) => tablesRead(c.sql).includes("cube_cards"))
        .length;
    };

    const without = await cubeReads(withoutChannel);
    const before = (await messagesFor(hookOf(withChannel))).length;
    const withReads = await cubeReads(withChannel);

    expect(
      only(await newMessagesSince(hookOf(withChannel), before), "messages"),
    ).toBeDefined();
    expect(withReads).toBe(without);
  });
});
