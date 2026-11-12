import {
  applyPick,
  buildPacks,
  infoBar,
  packFor,
  replay,
  tableView,
  type DraftConfig,
  type DraftState,
  type EngineResult,
  type InfoBar,
  type PickRecord,
  type ReplayInput,
  type TableView,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp, type AppDeps } from "../src/app";
import type { CardCatalog } from "../src/catalog/catalog";
import type { ExternalFetch } from "../src/externals";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";
import { isDraftsUpdate, isPicksInsert, spyD1 } from "./helpers/d1-spy";
import {
  FIRST_CARD_IDX,
  foundIdxs,
  insertGroup,
  insertPickRows,
  readPickRows,
  seedDraft,
  testCube,
  toPickRecord,
  type DraftStatus,
  type PickRow,
  type SeedCard,
} from "./helpers/draft-seed";

// Acceptance tests for M4-T2: the draft API (design: Motore del draft > Pick:
// procedura del server; API dell'app; Permessi e sicurezza; D-016, D-030,
// D-033, D-034, D-036, D-040).
//
// - GET /api/drafts/:id/pack (player): exactly {pack: null} without a head
//   pack (also when done), else {seatPickNo, pack: {round, pickNo,
//   picksPerPass, cards: CardView[]}}, cards in engine pack order, CardView =
//   {cardIdx, name, manaCost, typeLine, cmc, colors (array), imageUrl,
//   backImageUrl} from cube_cards.
// - POST /api/drafts/:id/picks (player), strict body {seatPickNo, cardIdxs}:
//   200 with the same shape as /pack, from the new state (since D-059 and
//   DEV-015, M10-T9-AC11: {pack: null, picked, queued}). The rows go into
//   picks in ONE batch() with the conditional update to done (status done +
//   finished_at when the pick count is players × packs × size, counted in
//   SQL, so it holds with parallel picks).
// - GET /api/drafts/:id/table (member): tableView fields + me: {seatNo, info:
//   InfoBar} | null + now. Only numbers, no card.
// - Errors: 401; 404 {error: "not_found"} for a missing draft or a non-member;
//   409 draft_not_started (setup, lobby); 403 not_a_player (pack, picks);
//   400 invalid_request (bad body, unknown key); 400 invalid_request with
//   code CARD_NOT_IN_PACK or WRONG_PICK_COUNT; 409 stale_pick (engine or
//   UNIQUE), 409 no_pack, 409 draft_done, each with its engine code.
//
// Drafts are seeded with SQL (helpers/draft-seed.ts). Expected values come
// from the engine (replay, applyPick, tableView, infoBar) on the same found
// card indices. D1 is isolated per file, not per test (D-019): every test
// uses its own user names.

// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;

/** 3 players, 2 packs of 5 cards, pick 1. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

/** 2 players, 2 packs of 6 cards, pick 2. */
const DUO2: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

// 40 cube rows, 5 of them not found: 35 found cards, more than both configs
// need (30 and 24), so some found cards stay out of the packs.
const CUBE_ROWS = 40;
const NOT_FOUND_POSITIONS = [1, 8, 15, 22, 39];

type CardView = {
  cardIdx: number;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

type PackBody =
  | { pack: null }
  | {
      seatPickNo: number;
      pack: {
        round: number;
        pickNo: number;
        picksPerPass: number;
        cards: CardView[];
      };
    };

// D-059 (M10-T9-AC28): every seat of /table also has the deadline of its
// open pack, null when no timer is open; M10-T26-AC3: and its total time
// durationMs, null with it.
type TableBody = Omit<TableView, "seats"> & {
  seats: (TableView["seats"][number] & {
    deadline: number | null;
    durationMs: number | null;
  })[];
  me: { seatNo: number; info: InfoBar } | null;
  now: number;
};

type ErrorBody = { error: string; code?: string };

// A draft with its players by seat, a member without a seat, and an outsider
// (logged in, member of another group only).
type Fixture = {
  tag: string;
  config: DraftConfig;
  // players[seatNo] sits at seatNo.
  players: TestUser[];
  member: TestUser;
  outsider: TestUser;
  groupId: string;
  draftId: string;
  cards: SeedCard[];
  idxs: number[];
  seed: string;
  startedAt: number;
};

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

function replayInput(f: Fixture, picks: readonly PickRecord[]): ReplayInput {
  return {
    config: f.config,
    cardIdxs: f.idxs,
    seed: f.seed,
    startedAt: f.startedAt,
    picks,
  };
}

function stateOf(f: Fixture, picks: readonly PickRecord[]): DraftState {
  return expectOk(replay(replayInput(f, picks)));
}

async function dbLog(f: Fixture): Promise<PickRecord[]> {
  return (await readPickRows(env.DB, f.draftId)).map(toPickRecord);
}

async function dbState(f: Fixture): Promise<DraftState> {
  return stateOf(f, await dbLog(f));
}

function head(state: DraftState, seatNo: number): readonly number[] {
  const pack = at(state.seats, seatNo).queue[0];
  if (pack === undefined) {
    throw new Error(`seat ${String(seatNo)} has no pack`);
  }
  return pack.cards;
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

// `decisions` decisions played with the engine: balanced seats, cards taken
// from the end of the head pack, one second apart from startedAt.
function playLog(f: Fixture, decisions: number): PickRecord[] {
  let picks: PickRecord[] = [];
  for (let k = 0; k < decisions; k += 1) {
    const state = stateOf(f, picks);
    if (state.status === "done") {
      throw new Error(`draft done after ${String(k)} decisions`);
    }
    const seatNo = balancedSeat(state);
    const cards = head(state, seatNo);
    const n = f.config.picksPerPass;
    const outcome = expectOk(
      applyPick(
        replayInput(f, picks),
        {
          seatNo,
          seatPickNo: at(state.seats, seatNo).decisions + 1,
          cardIdxs: cards.slice(-n).reverse(),
        },
        f.startedAt + 1000 * (k + 1),
      ),
    );
    picks = [...picks, ...outcome.rows];
  }
  return picks;
}

function totalDecisions(config: DraftConfig): number {
  return (
    (config.players * config.packsPerPlayer * config.packSize) /
    config.picksPerPass
  );
}

// ---- Expected bodies ---------------------------------------------------------

function cardView(card: SeedCard): CardView {
  return {
    cardIdx: card.cardIdx,
    name: card.name,
    manaCost: card.manaCost,
    typeLine: card.typeLine,
    cmc: card.cmc,
    colors: card.colors,
    imageUrl: card.imageUrl,
    backImageUrl: card.backImageUrl,
  };
}

function cardByIdx(f: Fixture, cardIdx: number): SeedCard {
  const card = f.cards.find((c) => c.cardIdx === cardIdx);
  if (card === undefined) {
    throw new Error(`no cube card ${String(cardIdx)}`);
  }
  return card;
}

// What /pack (and a 200 /picks) must answer for the seat in `state`.
function expectedPack(f: Fixture, state: DraftState, seatNo: number): PackBody {
  const seat = at(state.seats, seatNo);
  const pack = seat.queue[0];
  if (pack === undefined) {
    return { pack: null };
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

// D-059/DEV-015 (M10-T9-AC10): with a pack, /pack also has openedAt,
// deadline and now, and durationMs (M10-T26-AC3). M4-T2 checks the rest; the timer fields are tested in
// m10-t9-timer-api.test.ts.
function withoutTimer(body: PackBody): PackBody {
  const copy: Record<string, unknown> = { ...body };
  delete copy.openedAt;
  delete copy.deadline;
  delete copy.durationMs;
  delete copy.now;
  return copy as PackBody;
}

// D-059/DEV-015 (M10-T9-AC11): a 200 POST /picks no longer carries the next
// pack: it says which decision was taken and how many packs wait.
function expectedPicked(state: DraftState, seatNo: number, seatPickNo: number) {
  return {
    pack: null,
    picked: { seatPickNo, autopicked: false },
    queued: at(state.seats, seatNo).queue.length,
  };
}

// /table without `now`. D-059 (M10-T9-AC28): each seat also has `deadline`,
// the value in `deadlines` for a seat with its pack open, null otherwise,
// and durationMs (M10-T26-AC3), the value in `durations` with a deadline.
function expectedTable(
  state: DraftState,
  seatNo: number | null,
  deadlines: ReadonlyMap<number, number> = new Map(),
  durations: ReadonlyMap<number, number> = new Map(),
): Omit<TableBody, "now"> {
  const view = tableView(state);
  return {
    ...view,
    seats: view.seats.map((seat) => ({
      ...seat,
      deadline: deadlines.get(seat.seatNo) ?? null,
      durationMs: durations.get(seat.seatNo) ?? null,
    })),
    me:
      seatNo === null
        ? null
        : { seatNo, info: expectOk(infoBar(state, seatNo)) },
  };
}

// ---- Setup ---------------------------------------------------------------------

type SetupOptions = {
  status?: DraftStatus;
  // Decisions written to picks before the test (played with the engine).
  decisions?: number;
  seed?: string;
};

async function setup(
  tag: string,
  config: DraftConfig,
  options: SetupOptions = {},
): Promise<Fixture> {
  // Logged in in name order; seats are given in reverse order, so seat
  // order is not login or name order.
  const logged: TestUser[] = [];
  for (let i = 0; i < config.players; i += 1) {
    logged.push(await loginAs(`m4t2_${tag}_p${String(i)}`));
  }
  const players = [...logged].reverse();
  const member = await loginAs(`m4t2_${tag}_member`);
  const outsider = await loginAs(`m4t2_${tag}_outsider`);
  const admin = at(players, 0);
  const groupId = await insertGroup(
    env.DB,
    `M4-T2 ${tag}`,
    member.userId,
    players.map((p) => p.userId),
  );
  // The outsider is a member of another group only.
  const other = await loginAs(`m4t2_${tag}_other_owner`);
  await insertGroup(env.DB, `M4-T2 ${tag} other`, other.userId, [
    outsider.userId,
  ]);

  const cards = testCube(tag, CUBE_ROWS, NOT_FOUND_POSITIONS);
  const status = options.status ?? "running";
  const started = status === "running" || status === "done";
  const seed = options.seed ?? `m4t2-${tag}-seed`;
  const startedAt = Date.now() - 3_600_000;
  const fixture: Fixture = {
    tag,
    config,
    players,
    member,
    outsider,
    groupId,
    draftId: "",
    cards,
    idxs: foundIdxs(cards),
    seed,
    startedAt,
  };
  const picks = started ? playLog(fixture, options.decisions ?? 0) : [];
  const seeded = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status,
    config,
    cards,
    seats: status === "setup" ? [] : players.map((p) => p.userId),
    seed,
    startedAt,
    picks,
  });
  fixture.draftId = seeded.draftId;
  return fixture;
}

// ---- API -------------------------------------------------------------------------

function draftPath(draftId: string, suffix = ""): string {
  return `/api/drafts/${encodeURIComponent(draftId)}${suffix}`;
}

function call(
  user: TestUser,
  path: string,
  options: Omit<ApiRequestOptions, "cookie"> = {},
): Promise<Response> {
  return callApi(path, { ...options, cookie: user.cookie });
}

function getPack(
  user: TestUser,
  draftId: string,
  query = "",
): Promise<Response> {
  return call(user, draftPath(draftId, `/pack${query}`));
}

function getTable(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/table"));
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

// POST /picks through a D1 spy.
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

async function okJson<T>(res: Response, label?: string): Promise<T> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(200);
  return JSON.parse(text) as T;
}

async function expectJsonError(
  res: Response,
  status: number,
  body: ErrorBody,
  label?: string,
): Promise<void> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(status);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label ?? ""}: body is not JSON: ${text}`);
  }
  expect(parsed, label).toEqual(body);
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

// ---- D1 ---------------------------------------------------------------------

type DraftRow = {
  status: string;
  finished_at: number | null;
} & Record<string, unknown>;

async function draftRow(draftId: string): Promise<DraftRow> {
  const row = await env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
  if (row === null) {
    throw new Error(`draft ${draftId} missing`);
  }
  return row;
}

async function pickCount(draftId: string): Promise<number> {
  return (await readPickRows(env.DB, draftId)).length;
}

// A picks row without id and created_at, to compare with engine rows.
function rowFields(row: PickRow) {
  return {
    draft_id: row.draft_id,
    seat_no: row.seat_no,
    seat_pick_no: row.seat_pick_no,
    slot: row.slot,
    round: row.round,
    pack_origin_seat: row.pack_origin_seat,
    pick_no: row.pick_no,
    card_idx: row.card_idx,
  };
}

function recordFields(draftId: string, rec: PickRecord) {
  return {
    draft_id: draftId,
    seat_no: rec.seatNo,
    seat_pick_no: rec.seatPickNo,
    slot: rec.slot,
    round: rec.round,
    pack_origin_seat: rec.packOriginSeat,
    pick_no: rec.pickNo,
    card_idx: rec.cardIdx,
  };
}

// ---- JSON walk ----------------------------------------------------------------

function walkJson(
  value: unknown,
  visit: { key?: (key: string) => void; number?: (n: number) => void },
): void {
  if (typeof value === "number") {
    visit.number?.(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      walkJson(item, visit);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      visit.key?.(key);
      walkJson(item, visit);
    }
  }
}

function numbersIn(value: unknown): number[] {
  const numbers: number[] = [];
  walkJson(value, { number: (n) => numbers.push(n) });
  return numbers;
}

// Checks that none of `cards` (by index or by name) is in the body.
function expectNoCards(
  body: unknown,
  cards: readonly SeedCard[],
  label: string,
): void {
  const text = JSON.stringify(body);
  const numbers = new Set(numbersIn(body));
  for (const card of cards) {
    expect(text, `${label}: name ${card.name}`).not.toContain(card.name);
    expect(numbers.has(card.cardIdx), `${label}: index ${card.cardIdx}`).toBe(
      false,
    );
  }
}

// ---- Tests ----------------------------------------------------------------------

describe("M4-T2 GET /pack", () => {
  it("M4-T2-AC1: each player gets the head of their own queue with card data and the expected seat_pick_no", async () => {
    const f = await setup("ac1_pack", TRI);
    // Seat 0 picks, then seat 2: seat 0 now holds seat 2's pack (pick 2),
    // seat 1 has two packs queued, seat 2 waits.
    const p0 = playOne(f, [], 0, 2);
    const log = playOne(f, p0, 2, 0);
    await insertPickRows(env.DB, f.draftId, log);
    const state = await dbState(f);
    expect(at(state.seats, 0).queue).toHaveLength(1);
    expect(at(state.seats, 1).queue).toHaveLength(2);
    expect(at(state.seats, 2).queue).toHaveLength(0);

    const notFound = f.cards.filter((card) => card.imageUrl === null);
    for (let seatNo = 0; seatNo < TRI.players; seatNo += 1) {
      const body = await okJson<PackBody>(
        await getPack(at(f.players, seatNo), f.draftId),
        `seat ${String(seatNo)}`,
      );
      expect(withoutTimer(body), `seat ${String(seatNo)}`).toEqual(
        expectedPack(f, state, seatNo),
      );
      expectNoCards(body, notFound, `seat ${String(seatNo)} not found`);
    }

    // Spot checks on the shape, independent of the helper.
    const seat0 = await okJson<PackBody>(
      await getPack(at(f.players, 0), f.draftId),
    );
    if (seat0.pack === null) {
      throw new Error("seat 0 should hold a pack");
    }
    expect(seat0).toMatchObject({
      seatPickNo: 2,
      pack: { round: 1, pickNo: 2, picksPerPass: 1 },
    });
    expect(seat0.pack.cards.map((c) => c.cardIdx)).toEqual([...head(state, 0)]);
    expect(seat0.pack.cards).toHaveLength(TRI.packSize - 1);

    // The waiting seat gets exactly {pack: null}.
    const waiting = await getPack(at(f.players, 2), f.draftId);
    expect(waiting.status).toBe(200);
    expect(await waiting.json()).toStrictEqual({ pack: null });
  });

  it("M4-T2-AC1: in a done draft every player gets {pack: null}, the table says done and picks answer 409 draft_done", async () => {
    const f = await setup("ac1_done", DUO2, {
      status: "done",
      decisions: totalDecisions(DUO2),
    });
    const state = await dbState(f);
    expect(state.status).toBe("done");

    for (const player of f.players) {
      const res = await getPack(player, f.draftId);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ pack: null });

      await expectJsonError(
        await postPick(player, f.draftId, {
          seatPickNo: totalDecisions(DUO2) / DUO2.players + 1,
          cardIdxs: [at(f.idxs, 0), at(f.idxs, 1)],
        }),
        409,
        { error: "draft_done", code: "DRAFT_DONE" },
      );
    }
    const table = await okJson<TableBody>(
      await getTable(at(f.players, 1), f.draftId),
    );
    expect(table.status).toBe("done");
    expect({ ...table, now: 0 }).toEqual({
      ...expectedTable(state, 1),
      now: 0,
    });
    expect(await pickCount(f.draftId)).toBe(
      totalDecisions(DUO2) * DUO2.picksPerPass,
    );
  });

  it("M4-T2-AC1: table, pack and picks answer 409 draft_not_started in setup and lobby", async () => {
    for (const status of ["setup", "lobby"] as const) {
      const f = await setup(`ac1_${status}`, TRI, { status });
      const users =
        status === "lobby" ? [f.member, at(f.players, 0)] : [f.member];
      for (const user of users) {
        const label = `${status} ${user.username}`;
        await expectJsonError(
          await getTable(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${label} table`,
        );
        await expectJsonError(
          await getPack(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${label} pack`,
        );
        await expectJsonError(
          await postPick(user, f.draftId, {
            seatPickNo: 1,
            cardIdxs: [at(f.idxs, 0)],
          }),
          409,
          { error: "draft_not_started" },
          `${label} picks`,
        );
      }
      expect(await pickCount(f.draftId)).toBe(0);
    }
  });

  it("M4-T2-AC1: a member without a seat gets 403 not_a_player; no session gets 401; a missing draft 404", async () => {
    const f = await setup("ac1_403", TRI);
    const state = await dbState(f);

    await expectJsonError(await getPack(f.member, f.draftId), 403, {
      error: "not_a_player",
    });
    await expectJsonError(
      await postPick(f.member, f.draftId, {
        seatPickNo: 1,
        cardIdxs: [at(head(state, 0), 0)],
      }),
      403,
      { error: "not_a_player" },
    );

    for (const [path, method] of [
      ["/pack", "GET"],
      ["/table", "GET"],
      ["/picks", "POST"],
    ] as const) {
      const anonymous = await callApi(draftPath(f.draftId, path), {
        method,
        ...(method === "POST"
          ? { json: { seatPickNo: 1, cardIdxs: [at(head(state, 0), 0)] } }
          : {}),
      });
      await expectJsonError(
        anonymous,
        401,
        { error: "unauthorized" },
        `anonymous ${path}`,
      );
      const missing = await call(
        at(f.players, 0),
        draftPath(crypto.randomUUID(), path),
        {
          method,
          ...(method === "POST"
            ? { json: { seatPickNo: 1, cardIdxs: [at(head(state, 0), 0)] } }
            : {}),
        },
      );
      await expectJsonError(
        missing,
        404,
        { error: "not_found" },
        `missing ${path}`,
      );
    }
    expect(await pickCount(f.draftId)).toBe(0);
  });
});

// One decision of `seatNo` on top of `log`, taking the card at `position` of
// its head pack (pick 1 only).
function playOne(
  f: Fixture,
  log: readonly PickRecord[],
  seatNo: number,
  position: number,
): PickRecord[] {
  const state = stateOf(f, log);
  const outcome = expectOk(
    applyPick(
      replayInput(f, log),
      {
        seatNo,
        seatPickNo: at(state.seats, seatNo).decisions + 1,
        cardIdxs: [at(head(state, seatNo), position)],
      },
      f.startedAt + 1000 * (log.length + 1),
    ),
  );
  return [...log, ...outcome.rows];
}

describe("M4-T2 POST /picks", () => {
  it("M4-T2-AC2: a whole pick-2 draft through the API: each pick answers the new seat state and writes its rows in one batch", async () => {
    const f = await setup("ac2_full", DUO2);
    const total = totalDecisions(DUO2);
    const served = new Set<number>();

    // M10-T26-AC2 (A-078): the last decision of every pack is forced and
    // the server takes it itself, in its own batch, before answering. So
    // the loop runs while the draft is running and plays only manual picks.
    let k = 0;
    let manual = 0;
    for (;;) {
      const log = await dbLog(f);
      const state = stateOf(f, log);
      if (state.status === "done") {
        break;
      }
      expect(k, "a decision left to play").toBeLessThan(total);
      const seatNo = balancedSeat(state);
      const player = at(f.players, seatNo);

      const packBody = await okJson<PackBody>(
        await getPack(player, f.draftId),
        `pack ${String(k)}`,
      );
      expect(withoutTimer(packBody)).toEqual(expectedPack(f, state, seatNo));
      if (packBody.pack === null) {
        throw new Error(`seat ${String(seatNo)} should hold a pack`);
      }
      const shown = packBody.pack.cards.map((card) => card.cardIdx);
      expect(shown.length, "a forced pack is never served").toBeGreaterThan(
        DUO2.picksPerPass,
      );
      shown.forEach((idx) => served.add(idx));
      // Varying choice: two cards counted from a moving offset.
      const first = k % (shown.length - 1);
      const cardIdxs = [at(shown, first + 1), at(shown, first)];
      const request = { seatPickNo: packBody.seatPickNo, cardIdxs };
      const outcome = expectOk(
        applyPick(replayInput(f, log), { seatNo, ...request }, 0),
      );

      const spy = spyD1(env.DB);
      const before = Date.now();
      const res = await postPickVia(spy.db, player, f.draftId, request);
      const after = Date.now();
      const body = await okJson<unknown>(res, `pick ${String(k)}`);
      const afterLog = await dbLog(f);
      const afterState = stateOf(f, afterLog);
      // queued counts the packs after the forced picks.
      expect(body, `pick ${String(k)}`).toStrictEqual(
        expectedPicked(afterState, seatNo, request.seatPickNo),
      );

      // The new rows: first the manual decision as the engine built it,
      // then only forced decisions (their pack had picksPerPass cards).
      const rows = await readPickRows(env.DB, f.draftId);
      const added = rows.slice(log.length);
      const own = added.slice(0, DUO2.picksPerPass);
      expect(own.map(rowFields)).toEqual(
        outcome.rows.map((rec) => recordFields(f.draftId, rec)),
      );
      expect(own.map((row) => row.slot)).toEqual([0, 1]);
      const forcedRows = added.slice(DUO2.picksPerPass);
      expect(forcedRows.length % DUO2.picksPerPass).toBe(0);
      for (let i = 0; i < forcedRows.length; i += DUO2.picksPerPass) {
        const prefix = rows
          .slice(0, log.length + DUO2.picksPerPass + i)
          .map(toPickRecord);
        const decision = at(forcedRows, i);
        const pack = at(stateOf(f, prefix).seats, decision.seat_no).queue[0];
        expect(pack?.cards.length, "forced: the pack's last cards").toBe(
          DUO2.picksPerPass,
        );
      }
      for (const row of added) {
        expectRecent(row.created_at, before, after);
      }

      // Every insert into picks ran inside a batch() call: one for the
      // manual decision and one per forced decision.
      const inserts = spy.calls.filter((c) => isPicksInsert(c.sql));
      expect(inserts.length, `pick ${String(k)} inserts`).toBeGreaterThan(0);
      expect(inserts.every((c) => c.batch !== null)).toBe(true);
      const batchIds = new Set(inserts.map((c) => c.batch));
      expect(batchIds.size, `pick ${String(k)} batches`).toBe(
        1 + forcedRows.length / DUO2.picksPerPass,
      );

      const draft = await draftRow(f.draftId);
      if (afterState.status === "done") {
        const lastBatch = inserts.at(-1)?.batch ?? -1;
        const sqls = spy.batches[lastBatch] ?? [];
        expect(
          sqls.some(isDraftsUpdate),
          "done update in the last decision's batch",
        ).toBe(true);
        expect(draft.status).toBe("done");
        expect(draft.finished_at).not.toBeNull();
        expectRecent(draft.finished_at ?? 0, before, after);
      } else {
        expect(draft.status).toBe("running");
        expect(draft.finished_at).toBeNull();
      }
      k += 1 + forcedRows.length / DUO2.picksPerPass;
      manual += 1;
    }
    expect(k).toBe(total);
    // 2 rounds × 2 players: one forced decision per pack.
    expect(manual).toBe(total - DUO2.players * DUO2.packsPerPlayer);

    // Not found cards were never served.
    for (const card of f.cards.filter((c) => c.imageUrl === null)) {
      expect(served.has(card.cardIdx)).toBe(false);
    }
    expect(await pickCount(f.draftId)).toBe(total * DUO2.picksPerPass);

    // After the last pick: no pack, and further picks are 409 draft_done.
    for (const player of f.players) {
      const res = await getPack(player, f.draftId);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ pack: null });
      await expectJsonError(
        await postPick(player, f.draftId, {
          seatPickNo: total / DUO2.players + 1,
          cardIdxs: [at(f.idxs, 0), at(f.idxs, 1)],
        }),
        409,
        { error: "draft_done", code: "DRAFT_DONE" },
      );
    }
    expect(await pickCount(f.draftId)).toBe(total * DUO2.picksPerPass);
  });

  it("M4-T2-AC2: when the last two picks race, the draft still becomes done (pick count in SQL)", async () => {
    const total = totalDecisions(TRI);
    const f = await setup("ac2_race", TRI, { decisions: total - 2 });
    const log = await dbLog(f);
    const state = stateOf(f, log);
    const lit = state.seats.flatMap((seat, seatNo) =>
      seat.queue.length === 1 && seat.queue[0]?.cards.length === 1
        ? [seatNo]
        : [],
    );
    expect(lit, "two seats hold the two last cards").toHaveLength(2);
    const [x, y] = [at(lit, 0), at(lit, 1)];

    // Y's last pick lands right before X's batch, as if both were sent at
    // the same time: X's handler read the log without it.
    const yRows = expectOk(
      applyPick(
        replayInput(f, log),
        {
          seatNo: y,
          seatPickNo: at(state.seats, y).decisions + 1,
          cardIdxs: [...head(state, y)],
        },
        Date.now(),
      ),
    ).rows;
    let injected = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls, real) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          await insertPickRows(real, f.draftId, yRows);
        }
      },
    });

    const before = Date.now();
    const res = await postPickVia(spy.db, at(f.players, x), f.draftId, {
      seatPickNo: at(state.seats, x).decisions + 1,
      cardIdxs: [...head(state, x)],
    });
    const after = Date.now();
    // D-059/DEV-015 (M10-T9-AC11): the PickedBody, nothing left in queue.
    expect(await okJson<unknown>(res)).toStrictEqual({
      pack: null,
      picked: {
        seatPickNo: at(state.seats, x).decisions + 1,
        autopicked: false,
      },
      queued: 0,
    });
    expect(injected).toBe(true);

    expect(await pickCount(f.draftId)).toBe(total);
    expect((await dbState(f)).status).toBe("done");
    const draft = await draftRow(f.draftId);
    expect(draft.status).toBe("done");
    expect(draft.finished_at).not.toBeNull();
    expectRecent(draft.finished_at ?? 0, before, after);
  });

  it("M4-T2-AC3: two parallel picks with the same seat_pick_no: one 200, one 409 stale_pick, one pick in D1", async () => {
    const f = await setup("ac3_parallel", DUO2);
    const state = await dbState(f);

    // Identical requests (double tap), then different cards.
    const attempts: [number, number[], number[]][] = [
      [0, [at(head(state, 0), 0), at(head(state, 0), 1)], []],
      [
        1,
        [at(head(state, 1), 0), at(head(state, 1), 1)],
        [at(head(state, 1), 2), at(head(state, 1), 3)],
      ],
    ];
    for (const [seatNo, cardsA, cardsB] of attempts) {
      const player = at(f.players, seatNo);
      const bodyA = { seatPickNo: 1, cardIdxs: cardsA };
      const bodyB = {
        seatPickNo: 1,
        cardIdxs: cardsB.length > 0 ? cardsB : cardsA,
      };
      const responses = await Promise.all([
        postPick(player, f.draftId, bodyA),
        postPick(player, f.draftId, bodyB),
      ]);
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses, `seat ${String(seatNo)}`).toEqual([200, 409]);
      const loser = responses.find((r) => r.status === 409);
      expect(await loser?.json()).toEqual({
        error: "stale_pick",
        code: "STALE_PICK",
      });

      const rows = (await readPickRows(env.DB, f.draftId)).filter(
        (row) => row.seat_no === seatNo && row.seat_pick_no === 1,
      );
      expect(rows.map((row) => row.slot)).toEqual([0, 1]);
      const stored = rows.map((row) => row.card_idx);
      expect([cardsA, bodyB.cardIdxs]).toContainEqual(stored);
    }
    expect(await pickCount(f.draftId)).toBe(2 * DUO2.picksPerPass);
    // The log is still valid.
    expect((await dbState(f)).status).toBe("running");
  });

  it("M4-T2-AC3: a UNIQUE violation in the batch answers 409 stale_pick and stores none of the request's rows", async () => {
    const f = await setup("ac3_unique", DUO2);
    const state = await dbState(f);
    const cards = head(state, 0);
    // A competing write of the same decision: slot 1 only, so a non-atomic
    // write would keep the handler's slot 0.
    const competing: PickRecord = {
      seatNo: 0,
      seatPickNo: 1,
      slot: 1,
      round: 1,
      packOriginSeat: 0,
      pickNo: 1,
      cardIdx: at(cards, 5),
      createdAt: Date.now(),
    };
    let injected = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls, real) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          await insertPickRows(real, f.draftId, [competing]);
        }
      },
    });

    await expectJsonError(
      await postPickVia(spy.db, at(f.players, 0), f.draftId, {
        seatPickNo: 1,
        cardIdxs: [at(cards, 0), at(cards, 1)],
      }),
      409,
      { error: "stale_pick", code: "STALE_PICK" },
    );
    expect(injected).toBe(true);
    const rows = await readPickRows(env.DB, f.draftId);
    expect(rows.map(rowFields)).toEqual([recordFields(f.draftId, competing)]);
    expect((await draftRow(f.draftId)).status).toBe("running");
  });

  it("M4-T2-AC4: cards outside the head pack answer 400 CARD_NOT_IN_PACK and write nothing", async () => {
    const f = await setup("ac4_cards", DUO2);
    const state = await dbState(f);
    const mine = head(state, 0);
    const other = head(state, 1);
    const packs = expectOk(buildPacks(DUO2, f.idxs, f.seed));
    const round2 = packFor(packs, 2, 0) ?? [];
    expect(round2.length).toBeGreaterThan(0);
    const notFound = at(
      f.cards.filter((card) => card.imageUrl === null),
      0,
    ).cardIdx;
    // card_idx values with no cube_cards row (the cube has gaps).
    const gap = FIRST_CARD_IDX + 2;
    expect(f.cards.some((card) => card.cardIdx === gap)).toBe(false);
    const before = await getPack(at(f.players, 0), f.draftId);
    const packBefore = await okJson<PackBody>(before);

    const a = at(mine, 0);
    const cases: [string, number[]][] = [
      ["other seat's head card", [a, at(other, 0)]],
      ["two cards of the other seat", [at(other, 0), at(other, 1)]],
      ["later-round card", [a, at(round2, 0)]],
      ["card_idx in a gap of the cube", [a, gap]],
      ["not found card", [a, notFound]],
      ["nonexistent card_idx", [a, 999_999]],
      ["repeated card", [a, a]],
    ];
    for (const [label, cardIdxs] of cases) {
      await expectJsonError(
        await postPick(at(f.players, 0), f.draftId, {
          seatPickNo: 1,
          cardIdxs,
        }),
        400,
        { error: "invalid_request", code: "CARD_NOT_IN_PACK" },
        label,
      );
    }
    expect(await pickCount(f.draftId)).toBe(0);
    expect(
      withoutTimer(
        await okJson<PackBody>(await getPack(at(f.players, 0), f.draftId)),
      ),
    ).toEqual(withoutTimer(packBefore));
  });

  it("M4-T2-AC4: a wrong number of cards answers 400 WRONG_PICK_COUNT and writes nothing", async () => {
    const f = await setup("ac4_count", DUO2);
    const mine = head(await dbState(f), 0);
    const cases: [string, number[]][] = [
      ["no card", []],
      ["one card with pick 2", [at(mine, 0)]],
      ["three cards with pick 2", [at(mine, 0), at(mine, 1), at(mine, 2)]],
    ];
    for (const [label, cardIdxs] of cases) {
      await expectJsonError(
        await postPick(at(f.players, 0), f.draftId, {
          seatPickNo: 1,
          cardIdxs,
        }),
        400,
        { error: "invalid_request", code: "WRONG_PICK_COUNT" },
        label,
      );
    }
    expect(await pickCount(f.draftId)).toBe(0);
  });

  it("M4-T2-AC4: a stale seat_pick_no answers 409 STALE_PICK even with wrong cards; no pack answers 409 NO_PACK", async () => {
    const f = await setup("ac4_stale", TRI);
    // Seat 0 picks, then seat 1 from its own pack: seat 0 waits (expects
    // 2), seat 1 holds seat 0's pack (expects 2), seat 2 has two packs
    // (expects 1).
    const log = playOne(f, playOne(f, [], 0, 0), 1, 0);
    await insertPickRows(env.DB, f.draftId, log);
    const state = await dbState(f);
    expect(at(state.seats, 0).queue).toHaveLength(0);
    expect(at(state.seats, 1).decisions).toBe(1);
    expect(at(state.seats, 1).queue).toHaveLength(1);
    expect(at(state.seats, 2).queue).toHaveLength(2);
    const count = log.length;

    const seat1Card = at(head(state, 1), 0);
    const seat2Card = at(head(state, 2), 0);
    const stale: [number, string, unknown][] = [
      [1, "seat 1, expected − 1", { seatPickNo: 1, cardIdxs: [seat1Card] }],
      [1, "seat 1, expected + 1", { seatPickNo: 3, cardIdxs: [seat1Card] }],
      [
        1,
        "seat 1, stale with another seat's card",
        { seatPickNo: 1, cardIdxs: [seat2Card] },
      ],
      [1, "seat 1, stale with no card", { seatPickNo: 3, cardIdxs: [] }],
      [
        1,
        "seat 1, stale with too many cards",
        { seatPickNo: 1, cardIdxs: [seat1Card, seat2Card] },
      ],
      [
        0,
        "seat 0 without pack, expected − 1",
        { seatPickNo: 1, cardIdxs: [seat2Card] },
      ],
      [
        0,
        "seat 0 without pack, expected + 1",
        { seatPickNo: 3, cardIdxs: [seat2Card] },
      ],
      [2, "seat 2, expected + 1", { seatPickNo: 2, cardIdxs: [seat2Card] }],
    ];
    for (const [seatNo, label, body] of stale) {
      await expectJsonError(
        await postPick(at(f.players, seatNo), f.draftId, body),
        409,
        { error: "stale_pick", code: "STALE_PICK" },
        label,
      );
    }

    await expectJsonError(
      await postPick(at(f.players, 0), f.draftId, {
        seatPickNo: 2,
        cardIdxs: [seat2Card],
      }),
      409,
      { error: "no_pack", code: "NO_PACK" },
      "seat 0 without pack, expected seat_pick_no",
    );
    expect(await pickCount(f.draftId)).toBe(count);
  });

  it("M4-T2-AC4: malformed bodies and unknown keys answer 400 invalid_request and write nothing", async () => {
    const f = await setup("ac4_body", DUO2);
    const mine = head(await dbState(f), 0);
    const cards = [at(mine, 0), at(mine, 1)];
    const player = at(f.players, 0);
    const path = draftPath(f.draftId, "/picks");

    await expectJsonError(
      await call(player, path, { method: "POST", rawBody: "{not json" }),
      400,
      { error: "invalid_request" },
      "malformed JSON",
    );
    const bodies: [string, unknown][] = [
      ["null", null],
      ["array", [1, cards]],
      ["empty object", {}],
      ["missing cardIdxs", { seatPickNo: 1 }],
      ["missing seatPickNo", { cardIdxs: cards }],
      ["string seatPickNo", { seatPickNo: "1", cardIdxs: cards }],
      ["cardIdxs not an array", { seatPickNo: 1, cardIdxs: at(cards, 0) }],
      ["string card indices", { seatPickNo: 1, cardIdxs: cards.map(String) }],
      ["unknown key", { seatPickNo: 1, cardIdxs: cards, note: "x" }],
    ];
    for (const [label, body] of bodies) {
      await expectJsonError(
        await postPick(player, f.draftId, body),
        400,
        { error: "invalid_request" },
        label,
      );
    }
    expect(await pickCount(f.draftId)).toBe(0);
  });
});

describe("M4-T2 GET /table", () => {
  it("M4-T2-AC5: /table has the engine table view and info bar, and no card names or indices", async () => {
    // 17 decisions: round 1 (15) is over, two picks into round 2.
    const f = await setup("ac5_table", TRI, { decisions: 17 });
    const state = await dbState(f);
    expect(state.round).toBe(2);
    const view = tableView(state);
    expect(view.seats.some((seat) => seat.lit)).toBe(true);
    const maxIdx = Math.max(...f.cards.map((card) => card.cardIdx));

    const viewers: [TestUser, number | null][] = [
      ...f.players.map((p, seatNo): [TestUser, number] => [p, seatNo]),
      [f.member, null],
    ];
    for (const [user, seatNo] of viewers) {
      const label = `${user.username} table`;
      const before = Date.now();
      const body = await okJson<TableBody>(
        await getTable(user, f.draftId),
        label,
      );
      const after = Date.now();
      expectRecent(body.now, before, after);
      expect(body, label).toEqual({
        ...expectedTable(state, seatNo),
        now: body.now,
      });
      if (seatNo === null) {
        expect(body.me).toBeNull();
      }

      // No card name, found or not.
      const text = JSON.stringify(body);
      for (const card of f.cards) {
        expect(text, `${label}: ${card.name}`).not.toContain(card.name);
      }
      // No key about cards other than the two counters.
      walkJson(body, {
        key: (key) => {
          if (/card/i.test(key)) {
            expect(["cardsTaken", "cardsInHand"], label).toContain(key);
          }
        },
      });
      // No number in the card index range.
      for (const n of numbersIn(body)) {
        expect(
          n >= FIRST_CARD_IDX && n <= maxIdx,
          `${label}: number ${String(n)}`,
        ).toBe(false);
      }
    }
  });
});

describe("M4-T2 privacy", () => {
  it("M4-T2-AC6: no API lets a player read another player's pack", async () => {
    const f = await setup("ac6_private", TRI);
    const [a, b] = [at(f.players, 0), at(f.players, 1)];
    const state = await dbState(f);
    const bCards = head(state, 1).map((idx) => cardByIdx(f, idx));
    const aCards = head(state, 0);
    const bPackBefore = await okJson<PackBody>(await getPack(b, f.draftId));
    expect(withoutTimer(bPackBefore)).toEqual(expectedPack(f, state, 1));

    // A's own pack, whatever the query string says.
    const own = await okJson<PackBody>(await getPack(a, f.draftId));
    expect(withoutTimer(own)).toEqual(expectedPack(f, state, 0));
    for (const query of [
      "?seatNo=1",
      `?userId=${encodeURIComponent(b.userId)}`,
      `?seatNo=1&userId=${encodeURIComponent(b.userId)}&seat=1`,
    ]) {
      expect(
        withoutTimer(
          await okJson<PackBody>(await getPack(a, f.draftId, query)),
        ),
        query,
      ).toEqual(withoutTimer(own));
    }

    // Extra keys in the pick body are rejected, nothing written.
    for (const extra of [{ seatNo: 1 }, { userId: b.userId }]) {
      await expectJsonError(
        await postPick(a, f.draftId, {
          seatPickNo: 1,
          cardIdxs: [at(aCards, 0)],
          ...extra,
        }),
        400,
        { error: "invalid_request" },
        JSON.stringify(Object.keys(extra)),
      );
    }
    expect(await pickCount(f.draftId)).toBe(0);

    // Picking from B's pack: 400 with only error and code, B unchanged.
    await expectJsonError(
      await postPick(a, f.draftId, {
        seatPickNo: 1,
        cardIdxs: [at(bCards, 0).cardIdx],
      }),
      400,
      { error: "invalid_request", code: "CARD_NOT_IN_PACK" },
    );
    expect(await pickCount(f.draftId)).toBe(0);
    expect(
      withoutTimer(await okJson<PackBody>(await getPack(b, f.draftId))),
    ).toEqual(withoutTimer(bPackBefore));

    // A's responses never carry B's cards.
    const bodies: [string, unknown][] = [
      ["pack", own],
      ["table", await okJson(await getTable(a, f.draftId))],
      [
        "players",
        await okJson(await call(a, draftPath(f.draftId, "/players"))),
      ],
      ["draft", await okJson(await call(a, draftPath(f.draftId)))],
      [
        "picks",
        await okJson(
          await postPick(a, f.draftId, {
            seatPickNo: 1,
            cardIdxs: [at(aCards, 0)],
          }),
        ),
      ],
    ];
    for (const [label, body] of bodies) {
      expectNoCards(body, bCards, `A ${label}`);
    }
    // A's pack went behind B's head: B still sees the same head.
    expect(
      withoutTimer(await okJson<PackBody>(await getPack(b, f.draftId))),
    ).toEqual(withoutTimer(bPackBefore));

    // A member without a seat reads no pack and picks nothing.
    await expectJsonError(await getPack(f.member, f.draftId), 403, {
      error: "not_a_player",
    });
    await expectJsonError(
      await getPack(f.member, f.draftId, "?seatNo=1"),
      403,
      { error: "not_a_player" },
    );
    await expectJsonError(
      await postPick(f.member, f.draftId, {
        seatPickNo: 1,
        cardIdxs: [at(bCards, 0).cardIdx],
      }),
      403,
      { error: "not_a_player" },
    );
    expect(await pickCount(f.draftId)).toBe(1);
  });
});

// ---- AC7 ------------------------------------------------------------------------

type Spy = { externalCalls: number; lookups: number; deps: AppDeps };

// Records any external request or catalog lookup; both fail.
function externalSpy(): Spy {
  const spy: Spy = { externalCalls: 0, lookups: 0, deps: {} };
  const externalFetch = (): ExternalFetch => () => {
    spy.externalCalls += 1;
    return Promise.resolve(new Response("unexpected", { status: 500 }));
  };
  const catalog = (): CardCatalog => ({
    lookup: () => {
      spy.lookups += 1;
      return Promise.reject(new Error("unexpected catalog lookup"));
    },
  });
  spy.deps = { externalFetch, catalog };
  return spy;
}

const DRAFT_ROUTE = /^\/api\/drafts\/:id(\/|$)/;

describe("M4-T2 non-members", () => {
  it("M4-T2-AC7: every /api/drafts/:id endpoint answers 404 to a user outside the group", async () => {
    const f = await setup("ac7_outsider", TRI, { decisions: 2 });
    const state = await dbState(f);
    const seat = balancedSeat(state);
    const validPick = {
      seatPickNo: at(state.seats, seat).decisions + 1,
      cardIdxs: [at(head(state, seat), 0)],
    };

    // Each endpoint with a body that is valid for it.
    const endpoints: { method: string; path: string; json?: unknown }[] = [
      { method: "GET", path: "/api/drafts/:id" },
      { method: "PATCH", path: "/api/drafts/:id", json: { adminPlays: true } },
      { method: "DELETE", path: "/api/drafts/:id" },
      { method: "POST", path: "/api/drafts/:id/invites" },
      { method: "POST", path: "/api/drafts/:id/import", json: {} },
      { method: "POST", path: "/api/drafts/:id/join" },
      { method: "DELETE", path: "/api/drafts/:id/join" },
      { method: "GET", path: "/api/drafts/:id/players" },
      // M10-T38 (D-096).
      {
        method: "POST",
        path: "/api/drafts/:id/players",
        json: { userId: f.member.userId },
      },
      { method: "DELETE", path: "/api/drafts/:id/players/:userId" },
      { method: "POST", path: "/api/drafts/:id/start" },
      { method: "GET", path: "/api/drafts/:id/table" },
      { method: "GET", path: "/api/drafts/:id/pack" },
      { method: "POST", path: "/api/drafts/:id/picks", json: validPick },
      { method: "GET", path: "/api/drafts/:id/pool" },
      { method: "GET", path: "/api/drafts/:id/pool.txt" },
      { method: "GET", path: "/api/drafts/:id/pools" },
      { method: "GET", path: "/api/drafts/:id/deck" },
      {
        method: "PUT",
        path: "/api/drafts/:id/deck",
        json: { main: [], basics: {} },
      },
      // M7-T2, M7-T3 (D-043).
      { method: "GET", path: "/api/drafts/:id/matches" },
      { method: "GET", path: "/api/drafts/:id/standings" },
      // M8-T2 (D-046).
      { method: "GET", path: "/api/drafts/:id/replay" },
      // M10-T9 (D-059, DEV-015).
      {
        method: "POST",
        path: "/api/drafts/:id/autopick",
        json: { seatPickNo: validPick.seatPickNo },
      },
    ];

    // The list covers every route of the app under /api/drafts/:id, so a
    // new endpoint must be added here.
    const routes = new Set(
      createApp()
        .routes.filter(
          (route) => route.method !== "ALL" && DRAFT_ROUTE.test(route.path),
        )
        .map((route) => `${route.method} ${route.path}`),
    );
    const listed = new Set(endpoints.map((e) => `${e.method} ${e.path}`));
    expect([...routes].sort()).toEqual([...listed].sort());

    const draftBefore = await draftRow(f.draftId);
    const picksBefore = await readPickRows(env.DB, f.draftId);
    const spy = externalSpy();
    for (const endpoint of endpoints) {
      const path = endpoint.path
        .replace(":id", encodeURIComponent(f.draftId))
        .replace(":userId", encodeURIComponent(f.member.userId));
      const res = await callApp(
        apiRequest(path, {
          method: endpoint.method,
          cookie: f.outsider.cookie,
          ...("json" in endpoint ? { json: endpoint.json } : {}),
        }),
        spy.deps,
      );
      await expectJsonError(
        res,
        404,
        { error: "not_found" },
        `${endpoint.method} ${endpoint.path}`,
      );
    }

    expect(spy.lookups).toBe(0);
    expect(spy.externalCalls).toBe(0);
    expect(await readPickRows(env.DB, f.draftId)).toEqual(picksBefore);
    expect(await draftRow(f.draftId)).toEqual(draftBefore);
  });
});
