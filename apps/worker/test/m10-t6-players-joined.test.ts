import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  callApi,
  loginAs,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";
import { insertGroup, seedDraft, testCube } from "./helpers/draft-seed";

// Acceptance tests for M10-T6 AC2-AC9, AC13, AC14: the players of a draft
// are the joined members (D-050; design: Motore del draft > Avvio step 1,
// Modello dati > drafts; A-009, A-019, A-020, A-046, A-047, D-039, DEV-013).
//
// - PATCH /api/drafts/:id with `players` in the body: 400 invalid_request
//   (strict schema), nothing saved, also next to valid fields (AC2).
// - A new draft: Pick 1, 15 x 3, the admin plays; config.players is null
//   until the start. drafts.players holds a placeholder (2) that is never
//   read (DEV-013) (AC3).
// - POST /join: 409 draft_full when 8 members already joined (A-046); a
//   repeat join answers 200 (AC6).
// - POST /start, after 404, 403, draft_started and draft_not_open:
//   409 cube_not_imported; then 409 wrong_player_count {joined, min: 2,
//   max: 8} when the joined are outside 2..8; then 409 cube_too_small
//   {players, required, available, missing} when N x packs x size found
//   cards are not there; then seed and seats, with drafts.players = N (AC4,
//   AC5, AC7).
// - PATCH status "lobby" (setup -> lobby): 409 cube_too_small {players: 2,
//   required, available, missing} when the cube is not enough for 2 (A-047)
//   (AC8).
// - GET /api/drafts/:id: cubeCheck {players, required, available, missing,
//   enough} for max(joined, 2) before the start and drafts.players after
//   it; maxPlayers = min(8, floor(found / cards per player)) (AC9).
//
// The cube is seeded with SQL: found rows have image_url, the imported cube
// has cube_synced_at (D-036). D1 is isolated per file, not per test (D-019):
// every test uses its own user names, and every query is filtered by draft.

type DraftStatus = "setup" | "lobby" | "running" | "done";

type CubeCheck = {
  players: number;
  required: number;
  available: number;
  missing: number;
  enough: boolean;
};

type DraftView = {
  id: string;
  groupId: string;
  adminUserId: string;
  adminPlays: boolean;
  status: DraftStatus;
  config: {
    players: number | null;
    packsPerPlayer: number;
    packSize: number;
    picksPerPass: number;
  };
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    cardCount: number;
  };
  cubeCheck: CubeCheck;
  maxPlayers: number;
  createdAt: number;
};

type DraftPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  seatNo: number | null;
  joinedAt: number;
};

type PlayersResponse = { players: DraftPlayer[] };

type DraftRow = {
  id: string;
  group_id: string;
  admin_user_id: string;
  admin_plays: number;
  status: string;
  cubecobra_id: string | null;
  cube_name: string | null;
  cube_synced_at: number | null;
  players: number;
  packs_per_player: number;
  pack_size: number;
  picks_per_pass: number;
  seed: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
};

type PlayerRow = {
  draft_id: string;
  user_id: string;
  seat_no: number | null;
  joined_at: number;
  last_reminder_at: number | null;
};

type PackCard = { cardIdx: number };

type PackBody =
  | { pack: null }
  | {
      seatPickNo: number;
      pack: { picksPerPass: number; cards: PackCard[] };
    };

type TableBody = {
  status: "running" | "done";
  seats: { seatNo: number }[];
};

type PoolBody = { cards: PackCard[] };

type PackConfig = {
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
};

// D-050: the joined members a draft starts with.
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
// DEV-013: drafts.players of a draft that has not started.
const PLACEHOLDER_PLAYERS = 2;
// Small drafts: 1 pack of 5 cards, pick 1 = 5 cards a player.
const SMALL: PackConfig = { packsPerPlayer: 1, packSize: 5, picksPerPass: 1 };
const SMALL_CARDS = SMALL.packsPerPlayer * SMALL.packSize;
const SEED_PATTERN = /^[0-9a-f]{32}$/;

// ---- API ------------------------------------------------------------------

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

function join(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/join"), { method: "POST" });
}

function leave(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/join"), { method: "DELETE" });
}

function start(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/start"), { method: "POST" });
}

function patch(
  user: TestUser,
  draftId: string,
  options: Omit<ApiRequestOptions, "cookie" | "method">,
): Promise<Response> {
  return call(user, draftPath(draftId), { ...options, method: "PATCH" });
}

async function okJson<T>(res: Response, label: string): Promise<T> {
  const text = await res.text();
  expect(res.status, `${label}: ${text}`).toBe(200);
  return JSON.parse(text) as T;
}

async function patchOk(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<DraftView> {
  return okJson<DraftView>(
    await patch(user, draftId, { json: body }),
    `PATCH ${JSON.stringify(body)}`,
  );
}

async function getView(user: TestUser, draftId: string): Promise<DraftView> {
  return okJson<DraftView>(await call(user, draftPath(draftId)), "GET draft");
}

async function joinOk(
  user: TestUser,
  draftId: string,
): Promise<PlayersResponse> {
  return okJson<PlayersResponse>(
    await join(user, draftId),
    `join ${user.username}`,
  );
}

async function leaveOk(user: TestUser, draftId: string): Promise<void> {
  await okJson<PlayersResponse>(
    await leave(user, draftId),
    `leave ${user.username}`,
  );
}

async function startOk(user: TestUser, draftId: string): Promise<DraftView> {
  return okJson<DraftView>(await start(user, draftId), "start");
}

async function expectJsonError(
  res: Response,
  status: number,
  body: Record<string, unknown>,
  label?: string,
): Promise<void> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(status);
  expect(JSON.parse(text), label).toEqual(body);
}

// ---- D1 -------------------------------------------------------------------

async function draftRow(draftId: string): Promise<DraftRow> {
  const row = await env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
  if (row === null) {
    throw new Error(`draft ${draftId} missing`);
  }
  return row;
}

async function playerRows(draftId: string): Promise<PlayerRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM draft_players WHERE draft_id = ? ORDER BY user_id",
  )
    .bind(draftId)
    .all<PlayerRow>();
  return results;
}

async function seatRows(
  draftId: string,
): Promise<{ user_id: string; seat_no: number | null }[]> {
  const { results } = await env.DB.prepare(
    "SELECT user_id, seat_no FROM draft_players WHERE draft_id = ? ORDER BY seat_no, user_id",
  )
    .bind(draftId)
    .all<{ user_id: string; seat_no: number | null }>();
  return results;
}

// Inserts `count` cube_cards rows from card_idx `from`. Found cards have an
// image_url; not found cards keep it NULL (D-036).
async function seedCubeCards(
  draftId: string,
  count: number,
  options: { from?: number; found?: boolean } = {},
): Promise<void> {
  const from = options.from ?? 0;
  const found = options.found ?? true;
  const insert = env.DB.prepare(
    "INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, name, colors, image_url) VALUES (?, ?, ?, ?, '[]', ?)",
  );
  const statements = Array.from({ length: count }, (_, i) => {
    const idx = from + i;
    return insert.bind(
      draftId,
      idx,
      `scryfall-${String(idx)}`,
      `Card ${String(idx)}`,
      found
        ? `https://cards.scryfall.io/normal/front/a/b/${String(idx)}.jpg`
        : null,
    );
  });
  if (statements.length > 0) {
    await env.DB.batch(statements);
  }
}

// Imported cube: found rows, rows without image, and cube_synced_at, like
// the end of an import (M3-T3).
async function seedImportedCube(
  draftId: string,
  found: number,
  notFound = 0,
): Promise<void> {
  await seedCubeCards(draftId, found);
  await seedCubeCards(draftId, notFound, { from: found, found: false });
  await env.DB.prepare(
    "UPDATE drafts SET cubecobra_id = ?, cube_name = ?, cube_synced_at = ? WHERE id = ?",
  )
    .bind("m10-t6-test-cube", "M10-T6 Test Cube", Date.now() - 60_000, draftId)
    .run();
}

// Leaves only the first `found` rows of the cube with an image.
async function shrinkFoundCards(draftId: string, found: number): Promise<void> {
  await env.DB.prepare(
    "UPDATE cube_cards SET image_url = NULL WHERE draft_id = ? AND card_idx >= ?",
  )
    .bind(draftId, found)
    .run();
}

// A player row written directly, for states the API cannot reach.
async function insertPlayerRow(draftId: string, userId: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at) VALUES (?, ?, NULL, ?)",
  )
    .bind(draftId, userId, Date.now())
    .run();
}

// ---- Tables ---------------------------------------------------------------

// A group whose owner is the admin of the drafts, with `count` more members
// (m[0]..m[count-1]) and an outsider.
type Table = {
  admin: TestUser;
  m: TestUser[];
  outsider: TestUser;
  groupId: string;
};

async function setupTable(prefix: string, count: number): Promise<Table> {
  const admin = await loginAs(`${prefix}_admin`);
  const m: TestUser[] = [];
  for (let i = 0; i < count; i += 1) {
    m.push(await loginAs(`${prefix}_m${String(i)}`));
  }
  const outsider = await loginAs(`${prefix}_out`);
  const groupId = await insertGroup(
    env.DB,
    `${prefix} Cube`,
    admin.userId,
    m.map((user) => user.userId),
  );
  return { admin, m, outsider, groupId };
}

function member(table: Table, i: number): TestUser {
  const user = table.m[i];
  if (user === undefined) {
    throw new Error(`member ${String(i)} missing`);
  }
  return user;
}

async function createDraft(admin: TestUser, groupId: string): Promise<string> {
  const res = await call(
    admin,
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
    { method: "POST" },
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as DraftView).id;
}

// A new draft with `config`, an imported cube of `found` found cards (and
// `notFound` rows without image), in the lobby unless `lobby` is false.
async function readyDraft(
  table: Table,
  options: {
    config?: PackConfig;
    found: number;
    notFound?: number;
    lobby?: boolean;
  },
): Promise<string> {
  const draftId = await createDraft(table.admin, table.groupId);
  await patchOk(table.admin, draftId, options.config ?? SMALL);
  await seedImportedCube(draftId, options.found, options.notFound ?? 0);
  if (options.lobby ?? true) {
    const view = await patchOk(table.admin, draftId, { status: "lobby" });
    expect(view.status).toBe("lobby");
  }
  return draftId;
}

async function joinAll(
  users: readonly TestUser[],
  draftId: string,
): Promise<void> {
  for (const user of users) {
    await joinOk(user, draftId);
  }
}

// Expects the draft still in the lobby with nothing written by a start.
async function expectNotStarted(
  draftId: string,
  draftBefore: DraftRow,
  rowsBefore: PlayerRow[],
  label: string,
): Promise<void> {
  const row = await draftRow(draftId);
  expect(row, label).toEqual(draftBefore);
  expect(row.status, label).toBe("lobby");
  expect(row.seed, label).toBeNull();
  expect(row.started_at, label).toBeNull();
  const rows = await playerRows(draftId);
  expect(rows, label).toEqual(rowsBefore);
  expect(
    rows.every((r) => r.seat_no === null),
    label,
  ).toBe(true);
}

// ---- AC2 ------------------------------------------------------------------

describe("M10-T6 configuration without players", () => {
  it("M10-T6-AC2: a PATCH with players is 400 invalid_request and changes nothing, also next to valid fields", async () => {
    const t = await setupTable("m10t6_ac2", 2);
    const draftId = await createDraft(t.admin, t.groupId);
    await seedImportedCube(draftId, 200);

    const bodies: [string, unknown][] = [
      ["players 2", { players: 2 }],
      ["players 4", { players: 4 }],
      ["players 8", { players: 8 }],
      ["players 0", { players: 0 }],
      ["players 99", { players: 99 }],
      ['players "4"', { players: "4" }],
      ["players null", { players: null }],
      ["players next to packSize", { players: 2, packSize: 5 }],
      [
        "players next to a full valid config",
        { players: 3, packsPerPlayer: 1, packSize: 5, picksPerPass: 1 },
      ],
      ["players next to adminPlays", { players: 2, adminPlays: false }],
      ["players next to status lobby", { players: 2, status: "lobby" }],
    ];

    for (const status of ["setup", "lobby"] as const) {
      if (status === "lobby") {
        await patchOk(t.admin, draftId, { status: "lobby" });
      }
      const before = await draftRow(draftId);
      expect(before.status).toBe(status);
      for (const [label, body] of bodies) {
        await expectJsonError(
          await patch(t.admin, draftId, { json: body }),
          400,
          { error: "invalid_request" },
          `${status}: ${label}`,
        );
        expect(await draftRow(draftId), `${status}: ${label}`).toEqual(before);
      }
    }

    // The other fields work as before (A-009, D-023).
    const small = await patchOk(t.admin, draftId, SMALL);
    expect(small.config).toEqual({ players: null, ...SMALL });
    const pickTwo = await patchOk(t.admin, draftId, {
      picksPerPass: 2,
      packSize: 14,
      packsPerPlayer: 3,
    });
    expect(pickTwo.config).toEqual({
      players: null,
      packsPerPlayer: 3,
      packSize: 14,
      picksPerPass: 2,
    });
    const off = await patchOk(t.admin, draftId, { adminPlays: false });
    expect(off.adminPlays).toBe(false);
    const row = await draftRow(draftId);
    expect(row).toMatchObject({
      packs_per_player: 3,
      pack_size: 14,
      picks_per_pass: 2,
      admin_plays: 0,
      status: "lobby",
    });
    await expectJsonError(
      await patch(t.admin, draftId, { json: { packSize: 21 } }),
      400,
      { error: "invalid_request" },
      "packSize out of limits",
    );
    await expectJsonError(
      await patch(t.admin, draftId, { json: { packSize: 15 } }),
      400,
      { error: "invalid_request", code: "PACK_SIZE_NOT_MULTIPLE" },
      "not multiple",
    );
    expect(await draftRow(draftId)).toEqual(row);
  });
});

// ---- AC3 ------------------------------------------------------------------

describe("M10-T6 new draft", () => {
  it("M10-T6-AC3: a new draft has Pick 1, 15 x 3, the admin plays and config.players null until the start", async () => {
    const t = await setupTable("m10t6_ac3", 3);
    const res = await call(
      t.admin,
      `/api/groups/${encodeURIComponent(t.groupId)}/drafts`,
      { method: "POST" },
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as DraftView;
    expect(created.status).toBe("setup");
    expect(created.adminPlays).toBe(true);
    expect(created.config).toEqual({
      players: null,
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
    });
    expect(await getView(member(t, 0), created.id)).toEqual(created);

    // DEV-013: drafts.players is NOT NULL and holds a placeholder.
    const row = await draftRow(created.id);
    expect(row).toMatchObject({
      status: "setup",
      admin_plays: 1,
      players: PLACEHOLDER_PLAYERS,
      packs_per_player: 3,
      pack_size: 15,
      picks_per_pass: 1,
      seed: null,
    });

    // Still null in the lobby, with members joined.
    await seedImportedCube(created.id, 4 * 45);
    const lobby = await patchOk(t.admin, created.id, { status: "lobby" });
    expect(lobby.config.players).toBeNull();
    await joinAll([t.admin, member(t, 0), member(t, 1)], created.id);
    expect((await getView(member(t, 2), created.id)).config.players).toBeNull();

    // After the start: the number of joined members.
    const started = await startOk(t.admin, created.id);
    expect(started.config).toEqual({
      players: 3,
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
    });
    expect((await getView(member(t, 2), created.id)).config.players).toBe(3);
  });
});

// ---- AC4 ------------------------------------------------------------------

describe("M10-T6 start with the joined members", () => {
  it("M10-T6-AC4: drafts.players becomes N, seats are 0..N-1 and the admin has a seat only when joined", async () => {
    const t = await setupTable("m10t6_ac4", 8);

    // A: adminPlays off in the config, but the admin joins: 3 players.
    const a = await readyDraft(t, { found: 8 * SMALL_CARDS });
    await patchOk(t.admin, a, { adminPlays: false });
    const joinedA = [member(t, 1), t.admin, member(t, 0)];
    await joinAll(joinedA, a);
    const viewA = await startOk(t.admin, a);
    expect(viewA.status).toBe("running");
    expect(viewA.adminPlays).toBe(true);
    expect(viewA.config.players).toBe(3);
    const rowA = await draftRow(a);
    expect(rowA.players).toBe(3);
    expect(rowA.admin_plays).toBe(1);
    expect(rowA.seed).toMatch(SEED_PATTERN);
    const seatsA = await seatRows(a);
    expect(seatsA.map((s) => s.seat_no)).toEqual([0, 1, 2]);
    expect(seatsA.map((s) => s.user_id).sort()).toEqual(
      joinedA.map((u) => u.userId).sort(),
    );

    // B: adminPlays on by default, the admin does not join: 2 players, no
    // seat for the admin.
    const b = await readyDraft(t, { found: 8 * SMALL_CARDS });
    expect((await draftRow(b)).admin_plays).toBe(1);
    await joinAll([member(t, 2), member(t, 3)], b);
    const viewB = await startOk(t.admin, b);
    expect(viewB).toMatchObject({ status: "running", adminPlays: false });
    expect(viewB.config.players).toBe(2);
    const rowB = await draftRow(b);
    expect(rowB.players).toBe(2);
    expect(rowB.admin_plays).toBe(0);
    const seatsB = await seatRows(b);
    expect(seatsB.map((s) => s.seat_no)).toEqual([0, 1]);
    expect(seatsB.map((s) => s.user_id)).not.toContain(t.admin.userId);

    // C: the admin and 7 members: 8 players, seats 0..7.
    const c = await readyDraft(t, { found: 8 * SMALL_CARDS });
    const joinedC = [t.admin, ...t.m.slice(0, 7)];
    await joinAll(joinedC, c);
    const viewC = await startOk(t.admin, c);
    expect(viewC.config.players).toBe(8);
    expect(viewC.adminPlays).toBe(true);
    const rowC = await draftRow(c);
    expect(rowC.players).toBe(8);
    expect(rowC.admin_plays).toBe(1);
    const seatsC = await seatRows(c);
    expect(seatsC.map((s) => s.seat_no)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(seatsC.map((s) => s.user_id).sort()).toEqual(
      joinedC.map((u) => u.userId).sort(),
    );
    // The view after the start matches the GET.
    expect(await getView(member(t, 7), c)).toEqual(viewC);
  });
});

// ---- AC5 ------------------------------------------------------------------

describe("M10-T6 wrong player count", () => {
  it("M10-T6-AC5: a start with fewer than 2 joined is 409 wrong_player_count and the draft stays in the lobby", async () => {
    const t = await setupTable("m10t6_ac5_few", 2);
    // The cube is enough for 8: only the count is wrong.
    const draftId = await readyDraft(t, { found: 8 * SMALL_CARDS });

    let draftBefore = await draftRow(draftId);
    let rowsBefore = await playerRows(draftId);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 0, min: MIN_PLAYERS, max: 8 },
      "0 joined",
    );
    await expectNotStarted(draftId, draftBefore, rowsBefore, "0 joined");

    await joinOk(t.admin, draftId);
    draftBefore = await draftRow(draftId);
    rowsBefore = await playerRows(draftId);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 1, min: MIN_PLAYERS, max: 8 },
      "1 joined",
    );
    await expectNotStarted(draftId, draftBefore, rowsBefore, "1 joined");

    // Control: with 2 joined it starts.
    await joinOk(member(t, 0), draftId);
    const view = await startOk(t.admin, draftId);
    expect(view.config.players).toBe(2);
  });

  it("M10-T6-AC5: more than 8 rows in draft_players (seeded in D1) is 409 wrong_player_count", async () => {
    const t = await setupTable("m10t6_ac5_many", 10);
    // The cube is enough for 10: only the count is wrong.
    const draftId = await readyDraft(t, { found: 10 * SMALL_CARDS });
    for (const user of t.m.slice(0, 9)) {
      await insertPlayerRow(draftId, user.userId);
    }
    const draftBefore = await draftRow(draftId);
    const rowsBefore = await playerRows(draftId);
    expect(rowsBefore).toHaveLength(9);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 9, min: MIN_PLAYERS, max: 8 },
      "9 rows",
    );
    await expectNotStarted(draftId, draftBefore, rowsBefore, "9 rows");

    await insertPlayerRow(draftId, member(t, 9).userId);
    const rowsTen = await playerRows(draftId);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 10, min: MIN_PLAYERS, max: 8 },
      "10 rows",
    );
    await expectNotStarted(draftId, draftBefore, rowsTen, "10 rows");
  });
});

// ---- AC6 ------------------------------------------------------------------

describe("M10-T6 lobby cap", () => {
  it("M10-T6-AC6: the ninth join is 409 draft_full and writes nothing; a repeat join is 200", async () => {
    const t = await setupTable("m10t6_ac6_full", 9);
    const draftId = await readyDraft(t, { found: 8 * SMALL_CARDS });
    const eight = t.m.slice(0, 8);
    await joinAll(eight, draftId);
    const rows = await playerRows(draftId);
    expect(rows).toHaveLength(MAX_PLAYERS);
    const draftBefore = await draftRow(draftId);

    await expectJsonError(await join(member(t, 8), draftId), 409, {
      error: "draft_full",
    });
    // The admin is the ninth too.
    await expectJsonError(await join(t.admin, draftId), 409, {
      error: "draft_full",
    });
    expect(await playerRows(draftId)).toEqual(rows);
    expect(await draftRow(draftId)).toEqual(draftBefore);

    // Who already joined can repeat the join.
    const again = await joinOk(member(t, 0), draftId);
    expect(again.players).toHaveLength(MAX_PLAYERS);
    expect(await playerRows(draftId)).toEqual(rows);

    // A place frees up: the ninth member gets in.
    await leaveOk(member(t, 7), draftId);
    const joined = await joinOk(member(t, 8), draftId);
    expect(joined.players.map((p) => p.userId)).toContain(member(t, 8).userId);
    expect(await playerRows(draftId)).toHaveLength(MAX_PLAYERS);
  });

  it("M10-T6-AC6: two parallel joins for the eighth place let only one in", async () => {
    const t = await setupTable("m10t6_ac6_race", 9);
    const draftId = await readyDraft(t, { found: 8 * SMALL_CARDS });
    await joinAll(t.m.slice(0, 7), draftId);
    expect(await playerRows(draftId)).toHaveLength(7);

    const contenders = [member(t, 7), member(t, 8)];
    const responses = await Promise.all(
      contenders.map((user) => join(user, draftId)),
    );
    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loserIndex = responses.findIndex((res) => res.status === 409);
    const loserRes = responses[loserIndex];
    expect(await loserRes?.json()).toEqual({ error: "draft_full" });

    const rows = await playerRows(draftId);
    expect(rows).toHaveLength(MAX_PLAYERS);
    const ids = rows.map((r) => r.user_id);
    const winner = contenders[1 - loserIndex];
    const loser = contenders[loserIndex];
    expect(ids).toContain(winner?.userId);
    expect(ids).not.toContain(loser?.userId);
  });
});

// ---- AC7 ------------------------------------------------------------------

describe("M10-T6 cube check at the start", () => {
  it("M10-T6-AC7: the start checks the cube for the real joined count: 409 cube_too_small with players, required, available, missing", async () => {
    const t = await setupTable("m10t6_ac7_size", 3);
    // 12 found cards: enough for 2 (10), not for 3 (15). Not found rows do
    // not count.
    const draftId = await readyDraft(t, { found: 12, notFound: 20 });
    await joinAll([t.admin, member(t, 0), member(t, 1)], draftId);
    const draftBefore = await draftRow(draftId);
    const rowsBefore = await playerRows(draftId);

    await expectJsonError(await start(t.admin, draftId), 409, {
      error: "cube_too_small",
      players: 3,
      required: 15,
      available: 12,
      missing: 3,
    });
    await expectNotStarted(draftId, draftBefore, rowsBefore, "3 joined");

    // 15 x 3: 4 joined need 4 x 3 x 15 = 180 with the default config.
    await patchOk(t.admin, draftId, {
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
    });
    await joinOk(member(t, 2), draftId);
    const fourBefore = await draftRow(draftId);
    const fourRows = await playerRows(draftId);
    await expectJsonError(await start(t.admin, draftId), 409, {
      error: "cube_too_small",
      players: 4,
      required: 180,
      available: 12,
      missing: 168,
    });
    await expectNotStarted(draftId, fourBefore, fourRows, "4 joined");

    // Back to 5 cards a player with 2 joined: 10 <= 12, it starts.
    await patchOk(t.admin, draftId, SMALL);
    await leaveOk(member(t, 1), draftId);
    await leaveOk(member(t, 2), draftId);
    const view = await startOk(t.admin, draftId);
    expect(view.config.players).toBe(2);
    expect((await draftRow(draftId)).players).toBe(2);
  });

  it("M10-T6-AC7: exactly N x packs x size found cards are enough", async () => {
    const t = await setupTable("m10t6_ac7_exact", 3);
    const draftId = await readyDraft(t, {
      found: 3 * SMALL_CARDS,
      notFound: 2,
    });
    await joinAll([member(t, 0), member(t, 1), member(t, 2)], draftId);
    const view = await startOk(t.admin, draftId);
    expect(view.config.players).toBe(3);
    expect(view.cubeCheck).toEqual({
      players: 3,
      required: 15,
      available: 15,
      missing: 0,
      enough: true,
    });
  });

  it("M10-T6-AC7: check order is imported cube, then joined count, then found cards (DEV-013)", async () => {
    const t = await setupTable("m10t6_ac7_order", 10);
    const draftId = await readyDraft(t, { found: 8 * SMALL_CARDS });
    await joinOk(t.admin, draftId);

    // 403 and draft_not_open come first (unchanged, M4-T1).
    await expectJsonError(
      await start(member(t, 0), draftId),
      403,
      { error: "forbidden" },
      "not the admin",
    );

    // 1. Cube not imported (a new import started), 1 joined, too few cards.
    await shrinkFoundCards(draftId, 3);
    await env.DB.prepare("UPDATE drafts SET cube_synced_at = NULL WHERE id = ?")
      .bind(draftId)
      .run();
    let before = await draftRow(draftId);
    let rows = await playerRows(draftId);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "cube_not_imported" },
      "not imported first",
    );
    await expectNotStarted(draftId, before, rows, "not imported");

    // 2. Imported, 1 joined, 3 found cards: the count comes before the cube.
    await env.DB.prepare("UPDATE drafts SET cube_synced_at = ? WHERE id = ?")
      .bind(Date.now() - 1_000, draftId)
      .run();
    before = await draftRow(draftId);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 1, min: MIN_PLAYERS, max: 8 },
      "count before cube (1)",
    );
    await expectNotStarted(draftId, before, rows, "count before cube (1)");

    // 9 rows and 3 found cards: still the count first.
    for (const user of t.m.slice(0, 8)) {
      await insertPlayerRow(draftId, user.userId);
    }
    rows = await playerRows(draftId);
    expect(rows).toHaveLength(9);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      { error: "wrong_player_count", joined: 9, min: MIN_PLAYERS, max: 8 },
      "count before cube (9)",
    );
    await expectNotStarted(draftId, before, rows, "count before cube (9)");

    // 3. A valid count with 3 found cards: cube_too_small for that count.
    await env.DB.prepare(
      "DELETE FROM draft_players WHERE draft_id = ? AND user_id NOT IN (?, ?)",
    )
      .bind(draftId, t.admin.userId, member(t, 0).userId)
      .run();
    rows = await playerRows(draftId);
    expect(rows).toHaveLength(2);
    await expectJsonError(
      await start(t.admin, draftId),
      409,
      {
        error: "cube_too_small",
        players: 2,
        required: 10,
        available: 3,
        missing: 7,
      },
      "cube last",
    );
    await expectNotStarted(draftId, before, rows, "cube last");
  });
});

// ---- AC8 ------------------------------------------------------------------

describe("M10-T6 open the lobby", () => {
  it("M10-T6-AC8: setup -> lobby needs an imported cube enough for 2 players, otherwise 409 cube_too_small with players 2", async () => {
    const t = await setupTable("m10t6_ac8", 1);

    // Not imported.
    const none = await createDraft(t.admin, t.groupId);
    const noneBefore = await draftRow(none);
    await expectJsonError(
      await patch(t.admin, none, { json: { status: "lobby" } }),
      409,
      { error: "cube_not_imported" },
      "not imported",
    );
    expect(await draftRow(none)).toEqual(noneBefore);

    // Default 15 x 3: 2 x 45 = 90 cards; 89 found (and rows without image).
    const short = await createDraft(t.admin, t.groupId);
    await seedImportedCube(short, 89, 10);
    const shortBefore = await draftRow(short);
    await expectJsonError(
      await patch(t.admin, short, { json: { status: "lobby" } }),
      409,
      {
        error: "cube_too_small",
        players: 2,
        required: 90,
        available: 89,
        missing: 1,
      },
      "89 found",
    );
    expect(await draftRow(short)).toEqual(shortBefore);

    // The check uses the merged config: 1 x 5 in the same body is enough.
    const merged = await patchOk(t.admin, short, {
      ...SMALL,
      status: "lobby",
    });
    expect(merged.status).toBe("lobby");

    // Exactly 90 found: enough for 2, the lobby opens (not enough for 8:
    // the warning for 8 is only information, A-047).
    const exact = await createDraft(t.admin, t.groupId);
    await seedImportedCube(exact, 90);
    const opened = await patchOk(t.admin, exact, { status: "lobby" });
    expect(opened.status).toBe("lobby");
    expect(opened.cubeCheck).toEqual({
      players: 2,
      required: 90,
      available: 90,
      missing: 0,
      enough: true,
    });
    expect(opened.maxPlayers).toBe(2);
    expect((await draftRow(exact)).status).toBe("lobby");
  });
});

// ---- AC9 ------------------------------------------------------------------

describe("M10-T6 cube check in the view", () => {
  it("M10-T6-AC9: cubeCheck counts max(joined, 2) before the start and drafts.players after it; maxPlayers is 0..8", async () => {
    const t = await setupTable("m10t6_ac9", 5);
    const draftId = await createDraft(t.admin, t.groupId);
    await patchOk(t.admin, draftId, SMALL);

    // Setup, no cube: for 2 players, nothing available.
    let view = await getView(t.admin, draftId);
    expect(view.cubeCheck).toEqual({
      players: 2,
      required: 10,
      available: 0,
      missing: 10,
      enough: false,
    });
    expect(view.maxPlayers).toBe(0);

    // 23 found cards (5 not found): enough for 4 players.
    await seedImportedCube(draftId, 23, 5);
    view = await getView(t.admin, draftId);
    expect(view.cubeCheck).toEqual({
      players: 2,
      required: 10,
      available: 23,
      missing: 0,
      enough: true,
    });
    expect(view.maxPlayers).toBe(4);

    // Lobby with 1 joined: still for 2.
    await patchOk(t.admin, draftId, { status: "lobby" });
    await joinOk(t.admin, draftId);
    view = await getView(member(t, 0), draftId);
    expect(view.cubeCheck).toEqual({
      players: 2,
      required: 10,
      available: 23,
      missing: 0,
      enough: true,
    });

    // 3 joined: for 3.
    await joinAll([member(t, 0), member(t, 1)], draftId);
    view = await getView(member(t, 4), draftId);
    expect(view.cubeCheck).toEqual({
      players: 3,
      required: 15,
      available: 23,
      missing: 0,
      enough: true,
    });
    expect(view.maxPlayers).toBe(4);
    // The PATCH answer counts the same.
    expect(
      (await patchOk(t.admin, draftId, { adminPlays: true })).cubeCheck,
    ).toEqual(view.cubeCheck);

    // 5 joined: 25 needed, 2 missing.
    await joinAll([member(t, 2), member(t, 3)], draftId);
    view = await getView(t.admin, draftId);
    expect(view.cubeCheck).toEqual({
      players: 5,
      required: 25,
      available: 23,
      missing: 2,
      enough: false,
    });
    expect(view.maxPlayers).toBe(4);

    // A leave lowers it again.
    await leaveOk(member(t, 3), draftId);
    view = await getView(t.admin, draftId);
    expect(view.cubeCheck.players).toBe(4);
    expect(view.cubeCheck.enough).toBe(true);

    // After the start: drafts.players (4).
    const started = await startOk(t.admin, draftId);
    expect(started.cubeCheck).toEqual({
      players: 4,
      required: 20,
      available: 23,
      missing: 0,
      enough: true,
    });
    expect(started.maxPlayers).toBe(4);
    expect(await getView(member(t, 4), draftId)).toEqual(started);

    // Many cards: maxPlayers stops at 8.
    const big = await createDraft(t.admin, t.groupId);
    await patchOk(t.admin, big, SMALL);
    await seedImportedCube(big, 100);
    expect((await getView(t.admin, big)).maxPlayers).toBe(8);
  });

  it("M10-T6-AC9: after the start cubeCheck uses drafts.players, not the rows of draft_players", async () => {
    const t = await setupTable("m10t6_ac9_after", 3);
    const players = [t.admin, member(t, 0), member(t, 1)];
    const { draftId } = await seedDraft(env.DB, {
      groupId: t.groupId,
      adminId: t.admin.userId,
      status: "running",
      config: { players: 3, ...SMALL },
      cards: testCube("m10t6ac9after", 20, [1, 4]),
      seats: players.map((p) => p.userId),
    });
    // A row of draft_players more than drafts.players (written directly).
    await env.DB.prepare(
      "INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at) VALUES (?, ?, NULL, ?)",
    )
      .bind(draftId, member(t, 2).userId, Date.now())
      .run();
    const view = await getView(member(t, 0), draftId);
    expect(view.config.players).toBe(3);
    expect(view.cubeCheck).toEqual({
      players: 3,
      required: 15,
      available: 18,
      missing: 0,
      enough: true,
    });
    expect(view.maxPlayers).toBe(3);
  });
});

// ---- AC13 -----------------------------------------------------------------

describe("M10-T6 drafts saved before the change", () => {
  it("M10-T6-AC13: a setup draft with players 6 saved opens the lobby, takes up to 8 and starts with 3", async () => {
    const t = await setupTable("m10t6_ac13_setup", 9);
    const draftId = await createDraft(t.admin, t.groupId);
    await patchOk(t.admin, draftId, SMALL);
    // 15 found cards: enough for 3 (15), not for the saved 6 (30).
    await seedImportedCube(draftId, 15);
    await env.DB.prepare("UPDATE drafts SET players = 6 WHERE id = ?")
      .bind(draftId)
      .run();

    let view = await getView(t.admin, draftId);
    expect(view.config.players).toBeNull();
    expect(view.cubeCheck.players).toBe(2);
    expect(view.cubeCheck.enough).toBe(true);

    // The lobby opens: the check is for 2, not for the saved 6.
    view = await patchOk(t.admin, draftId, { status: "lobby" });
    expect(view.status).toBe("lobby");

    // Up to 8 join, more than the saved 6; the ninth is draft_full.
    await joinAll(t.m.slice(0, 8), draftId);
    expect(await playerRows(draftId)).toHaveLength(8);
    await expectJsonError(await join(member(t, 8), draftId), 409, {
      error: "draft_full",
    });

    // Down to 3 and start: drafts.players becomes 3.
    for (const user of t.m.slice(3, 8)) {
      await leaveOk(user, draftId);
    }
    const started = await startOk(t.admin, draftId);
    expect(started.config.players).toBe(3);
    const row = await draftRow(draftId);
    expect(row.players).toBe(3);
    expect(row.admin_plays).toBe(0);
    expect((await seatRows(draftId)).map((s) => s.seat_no)).toEqual([0, 1, 2]);
  });

  it("M10-T6-AC13: a lobby draft with players 6 saved starts with the 2 joined", async () => {
    const t = await setupTable("m10t6_ac13_lobby", 2);
    const { draftId } = await seedDraft(env.DB, {
      groupId: t.groupId,
      adminId: t.admin.userId,
      status: "lobby",
      config: { players: 6, ...SMALL },
      cards: testCube("m10t6ac13lobby", 12, [3]),
      seats: [],
    });
    const view = await getView(t.admin, draftId);
    expect(view.config.players).toBeNull();
    expect(view.cubeCheck).toEqual({
      players: 2,
      required: 10,
      available: 11,
      missing: 0,
      enough: true,
    });

    await joinAll([member(t, 0), member(t, 1)], draftId);
    const started = await startOk(t.admin, draftId);
    expect(started.config.players).toBe(2);
    expect((await draftRow(draftId)).players).toBe(2);
  });

  it("M10-T6-AC13: running and done drafts keep their players", async () => {
    const t = await setupTable("m10t6_ac13_started", 6);
    for (const [status, count] of [
      ["running", 6],
      ["done", 4],
    ] as const) {
      const players = [t.admin, ...t.m.slice(0, count - 1)];
      const { draftId } = await seedDraft(env.DB, {
        groupId: t.groupId,
        adminId: t.admin.userId,
        status,
        config: { players: count, ...SMALL },
        cards: testCube(`m10t6ac13${status}`, 40),
        seats: players.map((p) => p.userId),
      });
      const before = await draftRow(draftId);
      const seatsBefore = await seatRows(draftId);

      const view = await getView(member(t, 0), draftId);
      expect(view.status, status).toBe(status);
      expect(view.config, status).toEqual({ players: count, ...SMALL });
      expect(view.cubeCheck, status).toEqual({
        players: count,
        required: count * SMALL_CARDS,
        available: 40,
        missing: 0,
        enough: true,
      });

      // Nothing the API can do changes them.
      await expectJsonError(
        await join(member(t, 5), draftId),
        409,
        { error: "draft_started" },
        `${status} join`,
      );
      await expectJsonError(
        await patch(t.admin, draftId, { json: { packSize: 6 } }),
        409,
        { error: "draft_started" },
        `${status} patch`,
      );
      await expectJsonError(
        await start(t.admin, draftId),
        409,
        { error: "draft_started" },
        `${status} start`,
      );
      expect(await draftRow(draftId), status).toEqual(before);
      expect(await seatRows(draftId), status).toEqual(seatsBefore);
    }
  });
});

// ---- AC14 -----------------------------------------------------------------

async function getPack(user: TestUser, draftId: string): Promise<PackBody> {
  return okJson<PackBody>(
    await call(user, draftPath(draftId, "/pack")),
    "pack",
  );
}

async function getTable(user: TestUser, draftId: string): Promise<TableBody> {
  return okJson<TableBody>(
    await call(user, draftPath(draftId, "/table")),
    "table",
  );
}

describe("M10-T6 a draft for two", () => {
  it("M10-T6-AC14: a draft with 2 joined starts and is played to the end through the API", async () => {
    const t = await setupTable("m10t6_ac14", 2);
    // 2 packs of 5 cards, pick 1: 10 cards a player, 20 for the table.
    const config: PackConfig = {
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    };
    const cardsEach = config.packsPerPlayer * config.packSize;
    const draftId = await readyDraft(t, { config, found: 22, notFound: 3 });
    const players = [t.admin, member(t, 0)];
    await joinAll(players, draftId);

    const started = await startOk(t.admin, draftId);
    expect(started.config).toEqual({ players: 2, ...config });
    const table = await getTable(member(t, 0), draftId);
    expect(table.status).toBe("running");
    expect(table.seats.map((s) => s.seatNo)).toEqual([0, 1]);

    // Every sweep each seat with a pack picks its first card.
    const maxSweeps = 2 * cardsEach + 1;
    for (let sweep = 0; ; sweep += 1) {
      if ((await getTable(t.admin, draftId)).status === "done") {
        break;
      }
      expect(sweep, "the draft did not finish").toBeLessThan(maxSweeps);
      let picked = false;
      for (const player of players) {
        const current = await getPack(player, draftId);
        if (current.pack === null) {
          continue;
        }
        const first = current.pack.cards[0];
        expect(first).toBeDefined();
        await okJson<PackBody>(
          await call(player, draftPath(draftId, "/picks"), {
            method: "POST",
            json: {
              seatPickNo: current.seatPickNo,
              cardIdxs: [first?.cardIdx],
            },
          }),
          "pick",
        );
        picked = true;
      }
      expect(picked, "no seat has a pack").toBe(true);
    }

    const row = await draftRow(draftId);
    expect(row.status).toBe("done");
    expect(row.players).toBe(2);
    expect(row.finished_at).not.toBeNull();
    const done = await getTable(t.admin, draftId);
    expect(done.seats).toHaveLength(2);

    const pools: number[][] = [];
    for (const player of players) {
      const pool = await okJson<PoolBody>(
        await call(player, draftPath(draftId, "/pool")),
        "pool",
      );
      expect(pool.cards, player.username).toHaveLength(cardsEach);
      pools.push(pool.cards.map((card) => card.cardIdx));
    }
    // No card in two pools.
    expect(new Set(pools.flat()).size).toBe(2 * cardsEach);
  });
});
