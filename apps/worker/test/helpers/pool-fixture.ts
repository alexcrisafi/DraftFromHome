// Fixtures for the end-of-draft tests (M6-T1 pool, M6-T2 pools, M6-T3 deck):
// a draft seeded with SQL (helpers/draft-seed.ts) and a pick log played with
// the engine, plus the expected card data of a pool from the engine
// (`pool(state, seat)` mapped to the cube_cards rows, D-042).
//
// D1 is isolated per file, not per test (D-019): every fixture uses its own
// tag in the user names, and the draft ids are fresh UUIDs.
import {
  applyPick,
  pool,
  replay,
  type DraftConfig,
  type DraftState,
  type EngineResult,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import {
  callApi,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./auth";
import {
  foundIdxs,
  insertGroup,
  readPickRows,
  seedDraft,
  testCube,
  toPickRecord,
  type DraftStatus,
  type SeedCard,
} from "./draft-seed";

// The card data of /pool, /pools and /pack (D-040, D-042).
export type CardView = {
  cardIdx: number;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

export type ErrorBody = { error: string; code?: string };

/** 3 players, 2 packs of 5 cards, pick 1: 10 cards per pool. */
export const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

/** 2 players, 2 packs of 6 cards, pick 2: 12 cards per pool. */
export const DUO2: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

/** 2 players, 5 packs of 20 cards, pick 1: 100 cards per pool (D-042). */
export const BIG: DraftConfig = {
  players: 2,
  packsPerPlayer: 5,
  packSize: 20,
  picksPerPass: 1,
};

// Default cube: 40 rows, 5 not found, so 35 found cards; TRI and DUO2 need
// 30 and 24, so some found cards stay out of every pool.
const DEFAULT_CUBE_ROWS = 40;
const DEFAULT_NOT_FOUND = [1, 8, 15, 22, 39];

// A draft with its players by seat, the admin, a member without a seat that
// is not the admin, and an outsider (member of another group only).
export type PoolFixture = {
  tag: string;
  config: DraftConfig;
  status: DraftStatus;
  // players[seatNo] sits at seatNo.
  players: TestUser[];
  admin: TestUser;
  adminPlays: boolean;
  member: TestUser;
  outsider: TestUser;
  groupId: string;
  draftId: string;
  cards: SeedCard[];
  idxs: number[];
  seed: string;
  startedAt: number;
};

export type PoolSetupOptions = {
  status?: DraftStatus;
  // Decisions written to picks before the test (played with the engine).
  // Ignored in setup and lobby. Default: all of them when done, else 0.
  decisions?: number;
  // true: the admin has a seat (seat 1). false: the admin is a group member
  // without a seat (admin_plays 0). Default true.
  adminPlays?: boolean;
  cubeRows?: number;
  notFound?: readonly number[];
  // New name of the cube row at position i (to make duplicate names).
  rename?: (card: SeedCard, i: number) => string;
};

// ---- Engine ----------------------------------------------------------------

export function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`engine error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at index ${String(index)}`);
  }
  return item;
}

export function totalDecisions(config: DraftConfig): number {
  return (
    (config.players * config.packsPerPlayer * config.packSize) /
    config.picksPerPass
  );
}

type EngineInputs = Pick<PoolFixture, "config" | "idxs" | "seed" | "startedAt">;

export function replayInput(
  f: EngineInputs,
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

export function stateOf(
  f: EngineInputs,
  picks: readonly PickRecord[],
): DraftState {
  return expectOk(replay(replayInput(f, picks)));
}

export async function dbLog(f: PoolFixture): Promise<PickRecord[]> {
  return (await readPickRows(env.DB, f.draftId)).map(toPickRecord);
}

export async function dbState(f: PoolFixture): Promise<DraftState> {
  return stateOf(f, await dbLog(f));
}

// The cards of the seat's head pack.
export function head(state: DraftState, seatNo: number): readonly number[] {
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
// from the end of the head pack, one second apart from startedAt. Replays
// only once per decision on the growing log, so a 200-card draft stays fast.
export function playLog(f: EngineInputs, decisions: number): PickRecord[] {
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

// The engine pool of the seat, in pick order.
export function enginePool(state: DraftState, seatNo: number): number[] {
  return expectOk(pool(state, seatNo));
}

// ---- Expected card data -------------------------------------------------------

export function cardView(card: SeedCard): CardView {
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

export function cardByIdx(f: PoolFixture, cardIdx: number): SeedCard {
  const card = f.cards.find((c) => c.cardIdx === cardIdx);
  if (card === undefined) {
    throw new Error(`no cube card ${String(cardIdx)}`);
  }
  return card;
}

// What /pool must answer for the seat: the engine pool mapped to cube_cards.
export function expectedPoolCards(
  f: PoolFixture,
  state: DraftState,
  seatNo: number,
): CardView[] {
  return enginePool(state, seatNo).map((cardIdx) =>
    cardView(cardByIdx(f, cardIdx)),
  );
}

// What /pool.txt must answer for the seat (A-006, A-024).
export function expectedPoolText(
  f: PoolFixture,
  state: DraftState,
  seatNo: number,
): string {
  return enginePool(state, seatNo)
    .map((cardIdx) => `1 ${cardByIdx(f, cardIdx).name}\n`)
    .join("");
}

// ---- Setup ---------------------------------------------------------------------

export async function setupPoolDraft(
  prefix: string,
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  const status = options.status ?? "running";
  const started = status === "running" || status === "done";
  const adminPlays = options.adminPlays ?? true;

  // Logged in in name order; seats are given in reverse order, so seat
  // order is not login or name order.
  const logged: TestUser[] = [];
  for (let i = 0; i < config.players; i += 1) {
    logged.push(await loginAs(`${prefix}_${tag}_p${String(i)}`));
  }
  const players = [...logged].reverse();
  const member = await loginAs(`${prefix}_${tag}_member`);
  const outsider = await loginAs(`${prefix}_${tag}_outsider`);
  const admin = adminPlays
    ? at(players, 1)
    : await loginAs(`${prefix}_${tag}_admin`);
  const groupId = await insertGroup(
    env.DB,
    `M6 ${prefix} ${tag}`,
    member.userId,
    [...players.map((p) => p.userId), ...(adminPlays ? [] : [admin.userId])],
  );
  // The outsider is a member of another group only.
  const other = await loginAs(`${prefix}_${tag}_other_owner`);
  await insertGroup(env.DB, `M6 ${prefix} ${tag} other`, other.userId, [
    outsider.userId,
  ]);

  const base = testCube(
    `${prefix}${tag}`,
    options.cubeRows ?? DEFAULT_CUBE_ROWS,
    options.notFound ?? DEFAULT_NOT_FOUND,
  );
  const { rename } = options;
  const cards =
    rename === undefined
      ? base
      : base.map((card, i) => ({ ...card, name: rename(card, i) }));
  const seed = `${prefix}-${tag}-seed`;
  const startedAt = Date.now() - 3_600_000;
  const fixture: PoolFixture = {
    tag,
    config,
    status,
    players,
    admin,
    adminPlays,
    member,
    outsider,
    groupId,
    draftId: "",
    cards,
    idxs: foundIdxs(cards),
    seed,
    startedAt,
  };
  const decisions =
    options.decisions ?? (status === "done" ? totalDecisions(config) : 0);
  const picks = started ? playLog(fixture, decisions) : [];
  const seeded = await seedDraft(env.DB, {
    groupId,
    adminId: admin.userId,
    status,
    config,
    cards,
    // seedDraft sets admin_plays from this list (A-020: plays = has a seat).
    seats: status === "setup" ? [] : players.map((p) => p.userId),
    seed,
    startedAt,
    picks,
  });
  fixture.draftId = seeded.draftId;
  return fixture;
}

// ---- API -------------------------------------------------------------------------

export function draftPath(draftId: string, suffix = ""): string {
  return `/api/drafts/${encodeURIComponent(draftId)}${suffix}`;
}

export function call(
  user: TestUser,
  path: string,
  options: Omit<ApiRequestOptions, "cookie"> = {},
): Promise<Response> {
  return callApi(path, { ...options, cookie: user.cookie });
}

export async function okJson<T>(res: Response, label?: string): Promise<T> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(200);
  return JSON.parse(text) as T;
}

export async function expectJsonError(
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
