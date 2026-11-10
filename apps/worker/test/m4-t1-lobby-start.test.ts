import { assignSeats } from "@mtg-draft/engine";
import { buildCubeJson } from "@mtg-draft/fakes";
import {
  discordAvatarUrl,
  parseCubeJson,
  type CompactCard,
} from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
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

// Acceptance tests for M4-T1 AC1, AC3, AC4: lobby and start (design: Motore
// del draft > Avvio, API dell'app, Permessi e sicurezza; A-020, D-027,
// D-029, D-036, D-037, D-039, D-050, DEV-007, DEV-013). AC2 (joined =
// players, A-005) was replaced by D-050: the players are the joined
// members, see M10-T6. AC5 (the «draft iniziato» message) is in its own
// file.
//
// - POST /api/drafts/:id/join (member): 404 not_found (missing draft, not a
//   member); 409 draft_started (running, done); 409 draft_not_open (setup);
//   409 draft_full (8 joined, caller not joined, A-046). A repeat join
//   answers 200. Answer 200 {players}.
// - DELETE /api/drafts/:id/join (member): allowed in setup and lobby; repeat
//   answers 200; 409 draft_started after the start. Answer 200 {players}.
// - GET /api/drafts/:id/players (member, DEV-007): {players: [{userId,
//   username, displayName, avatar, seatNo, joinedAt}]}, ordered by joined_at
//   then userId before the start, by seat_no after the start.
// - POST /api/drafts/:id/start (admin). Check order (DEV-013): 404, 403
//   forbidden, 409 draft_started, 409 draft_not_open (setup), 409
//   cube_not_imported, 409 wrong_player_count {joined, min: 2, max: 8}, 409
//   cube_too_small {players, required, available, missing} for the joined
//   count N. Then: seed = 16 random bytes in lowercase hex; seats = engine
//   assignSeats(joined user ids, seed); drafts.players = N; admin_plays =
//   admin is among the joined (A-020); status running; started_at now. One
//   batch that acts as a compare-and-swap: of two parallel starts one
//   answers 200, the other 409 draft_started or draft_changed. Answer 200
//   DraftView (M3-T2).
// - draft_players has UNIQUE (draft_id, seat_no) (migration 0002, D-029).
// - After the start, POST /api/drafts/:id/import answers 409 draft_started.
//
// The cube is seeded with SQL: found rows have image_url, the imported cube
// has cube_synced_at (D-036). The lobby opens with PATCH status "lobby".
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names, and every query is filtered by draft.

// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;
// Config of the drafts in this file: 1 pack of 5 cards a player. Most tests
// start with PLAYERS joined: 3 x 1 x 5 = 15 cards needed, 20 found.
const PLAYERS = 3;
// D-050, A-046: the most members that can join.
const MAX_PLAYERS = 8;
const PACKS_PER_PLAYER = 1;
const PACK_SIZE = 5;
const PICKS_PER_PASS = 1;
const FOUND_CARDS = 20;
const NOT_FOUND_CARDS = 3;
const SEED_PATTERN = /^[0-9a-f]{32}$/;

type DraftStatus = "setup" | "lobby" | "running" | "done";

type DraftView = {
  id: string;
  groupId: string;
  adminUserId: string;
  adminPlays: boolean;
  status: DraftStatus;
  config: {
    // D-050: null until the start, then the joined count.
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
  cubeCheck: {
    players: number;
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  maxPlayers: number;
  createdAt: number;
};

type DraftPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  seatNo: number | null;
  joinedAt: number;
};

type PlayersResponse = { players: DraftPlayer[] };

type GroupView = { id: string };
type InviteView = { token: string };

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
  // DEV-015 (M10-T9, D-059).
  open_pick_no: number | null;
  opened_at: number | null;
  // DEV-021 (M10-T26).
  deadline_at: number | null;
};

type CubeCardRow = Record<string, unknown>;

// A group with an owner, an admin (a member who is not the owner), three
// more members and an outsider. `draft` is in the lobby (or in setup) with
// an imported cube of FOUND_CARDS found cards and NOT_FOUND_CARDS rows
// without image.
type Table = {
  owner: TestUser;
  admin: TestUser;
  m1: TestUser;
  m2: TestUser;
  m3: TestUser;
  outsider: TestUser;
  groupId: string;
  draftId: string;
};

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

function getPlayers(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/players"));
}

function start(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/start"), { method: "POST" });
}

function getDraft(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId));
}

async function patchOk(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<DraftView> {
  const res = await call(user, draftPath(draftId), {
    method: "PATCH",
    json: body,
  });
  expect(res.status, JSON.stringify(body)).toBe(200);
  return (await res.json()) as DraftView;
}

async function joinOk(
  user: TestUser,
  draftId: string,
): Promise<PlayersResponse> {
  const res = await join(user, draftId);
  expect(res.status, `join ${user.username}`).toBe(200);
  return (await res.json()) as PlayersResponse;
}

async function expectJsonError(
  res: Response,
  status: number,
  body: Record<string, unknown>,
  label?: string,
): Promise<void> {
  expect(res.status, label).toBe(status);
  expect(await res.json(), label).toEqual(body);
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

async function createGroup(owner: TestUser, name: string): Promise<string> {
  const res = await call(owner, "/api/groups", {
    method: "POST",
    json: { name },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as GroupView).id;
}

async function joinGroup(
  owner: TestUser,
  groupId: string,
  members: readonly TestUser[],
): Promise<void> {
  const res = await call(
    owner,
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
    { method: "POST" },
  );
  expect(res.status).toBe(201);
  const invite = (await res.json()) as InviteView;
  for (const member of members) {
    const joined = await call(
      member,
      `/api/invites/${encodeURIComponent(invite.token)}/join`,
      { method: "POST" },
    );
    expect(joined.status).toBe(200);
  }
}

// A new draft of the admin, with the config of this file and an imported
// cube; in the lobby unless `lobby` is false.
async function createReadyDraft(
  admin: TestUser,
  groupId: string,
  options: { lobby?: boolean } = {},
): Promise<string> {
  const res = await call(
    admin,
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
    { method: "POST" },
  );
  expect(res.status).toBe(201);
  const draftId = ((await res.json()) as DraftView).id;
  await patchOk(admin, draftId, {
    packsPerPlayer: PACKS_PER_PLAYER,
    packSize: PACK_SIZE,
    picksPerPass: PICKS_PER_PASS,
  });
  await seedImportedCube(draftId, FOUND_CARDS, NOT_FOUND_CARDS);
  if (options.lobby ?? true) {
    const view = await patchOk(admin, draftId, { status: "lobby" });
    expect(view.status).toBe("lobby");
  }
  return draftId;
}

async function setupTable(
  prefix: string,
  options: { lobby?: boolean } = {},
): Promise<Table> {
  const owner = await loginAs(`${prefix}_owner`);
  const admin = await loginAs(`${prefix}_admin`);
  const m1 = await loginAs(`${prefix}_m1`);
  const m2 = await loginAs(`${prefix}_m2`);
  const m3 = await loginAs(`${prefix}_m3`);
  const outsider = await loginAs(`${prefix}_outsider`);
  const groupId = await createGroup(owner, `${prefix} Cube`);
  await joinGroup(owner, groupId, [admin, m1, m2, m3]);
  const draftId = await createReadyDraft(admin, groupId, options);
  return { owner, admin, m1, m2, m3, outsider, groupId, draftId };
}

// ---- D1 -------------------------------------------------------------------

async function draftRow(draftId: string): Promise<DraftRow | null> {
  return env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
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

async function cubeRows(draftId: string): Promise<CubeCardRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM cube_cards WHERE draft_id = ? ORDER BY card_idx",
  )
    .bind(draftId)
    .all<CubeCardRow>();
  return results;
}

// Expected /players list from D1: joined players with their user data,
// ordered by joined_at then user id (before the start) or by seat.
async function expectedPlayers(
  draftId: string,
  order: "joined" | "seat",
): Promise<DraftPlayer[]> {
  const orderBy =
    order === "joined" ? "dp.joined_at, dp.user_id" : "dp.seat_no, dp.user_id";
  const { results } = await env.DB.prepare(
    `SELECT dp.user_id, u.username, u.display_name, u.avatar, u.discord_id,
       dp.seat_no, dp.joined_at
     FROM draft_players dp JOIN users u ON u.id = dp.user_id
     WHERE dp.draft_id = ? ORDER BY ${orderBy}`,
  )
    .bind(draftId)
    .all<{
      user_id: string;
      username: string;
      display_name: string | null;
      avatar: string | null;
      discord_id: string;
      seat_no: number | null;
      joined_at: number;
    }>();
  return results.map((row) => ({
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarUrl: discordAvatarUrl(row.discord_id, row.avatar),
    seatNo: row.seat_no,
    joinedAt: row.joined_at,
  }));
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
  notFound: number,
): Promise<void> {
  await seedCubeCards(draftId, found);
  await seedCubeCards(draftId, notFound, { from: found, found: false });
  await env.DB.prepare(
    "UPDATE drafts SET cubecobra_id = ?, cube_name = ?, cube_synced_at = ? WHERE id = ?",
  )
    .bind("m4-t1-test-cube", "M4-T1 Test Cube", Date.now() - 60_000, draftId)
    .run();
}

// A player row written directly, for states the API cannot reach.
async function insertPlayerRow(
  draftId: string,
  userId: string,
  seatNo: number | null,
): Promise<D1Result> {
  return env.DB.prepare(
    "INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at) VALUES (?, ?, ?, ?)",
  )
    .bind(draftId, userId, seatNo, Date.now())
    .run();
}

// Seats the engine gives to `userIds` with `seed`, as D1 rows by seat.
function engineSeats(
  userIds: readonly string[],
  seed: string,
): { user_id: string; seat_no: number }[] {
  const seats = assignSeats(userIds, seed);
  if (!seats.ok) {
    throw new Error(`assignSeats: ${JSON.stringify(seats.error)}`);
  }
  return seats.value.map((seat) => ({
    user_id: seat.userId,
    seat_no: seat.seatNo,
  }));
}

// Checks a started draft in D1: seed, status, started_at in the window,
// admin_plays, and seats equal to the engine's for the joined users.
async function expectStarted(
  draftId: string,
  joined: readonly TestUser[],
  adminPlays: boolean,
  window: { before: number; after: number },
): Promise<DraftRow> {
  const row = await draftRow(draftId);
  if (row === null) {
    throw new Error(`draft ${draftId} missing`);
  }
  expect(row.status).toBe("running");
  expect(row.seed).toMatch(SEED_PATTERN);
  expect(row.started_at).not.toBeNull();
  expectRecent(row.started_at ?? 0, window.before, window.after);
  expect(row.finished_at).toBeNull();
  expect(row.admin_plays).toBe(adminPlays ? 1 : 0);
  expect(await seatRows(draftId)).toEqual(
    engineSeats(
      joined.map((user) => user.userId),
      row.seed ?? "",
    ),
  );
  return row;
}

// ---- Import after the start (AC4) -----------------------------------------

function fixtureCards(count: number): CompactCard[] {
  const parsed = parseCubeJson(JSON.parse(JSON.stringify(buildCubeJson())));
  if (!parsed.ok) {
    throw new Error(`fixture cube: ${JSON.stringify(parsed.error)}`);
  }
  return parsed.value.cards.slice(0, count);
}

type ImportSpy = { externalCalls: string[]; lookups: number; deps: AppDeps };

// Records any external request or catalog lookup; both fail, since a
// started draft must not reach them.
function importSpy(): ImportSpy {
  const spy: ImportSpy = {
    externalCalls: [],
    lookups: 0,
    deps: {},
  };
  const externalFetch = (): ExternalFetch => (input) => {
    spy.externalCalls.push(
      String(input instanceof Request ? input.url : input),
    );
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

function postImport(
  user: TestUser,
  draftId: string,
  body: unknown,
  deps: AppDeps,
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/import"), {
      method: "POST",
      cookie: user.cookie,
      json: body,
    }),
    deps,
  );
}

// ---- Tests ----------------------------------------------------------------

describe("M4-T1 lobby", () => {
  it("M4-T1-AC1: a member joins and leaves the lobby before the start", async () => {
    const t = await setupTable("m4t1_ac1_join");

    // Join: one row without seat, joined now.
    const before = Date.now();
    const joined = await joinOk(t.m1, t.draftId);
    const after = Date.now();
    const rows = await playerRows(t.draftId);
    expect(rows).toEqual([
      {
        draft_id: t.draftId,
        user_id: t.m1.userId,
        seat_no: null,
        joined_at: expect.any(Number),
        last_reminder_at: null,
        // DEV-015 (M10-T9, D-059): no open pack timer.
        open_pick_no: null,
        opened_at: null,
        // DEV-021 (M10-T26): no deadline either.
        deadline_at: null,
      },
    ]);
    const joinedAt = rows[0]?.joined_at ?? 0;
    expectRecent(joinedAt, before, after);
    expect(joined).toEqual({
      players: await expectedPlayers(t.draftId, "joined"),
    });
    expect(joined.players).toEqual([
      expect.objectContaining({
        userId: t.m1.userId,
        username: t.m1.username,
        seatNo: null,
        joinedAt,
      }),
    ]);

    // A repeat join is not an error and changes nothing.
    expect(await joinOk(t.m1, t.draftId)).toEqual(joined);
    expect(await playerRows(t.draftId)).toEqual(rows);

    // The admin joins too; any member sees both, by joined_at then id.
    await joinOk(t.admin, t.draftId);
    const two = await expectedPlayers(t.draftId, "joined");
    expect(two.map((p) => p.userId).sort()).toEqual(
      [t.admin.userId, t.m1.userId].sort(),
    );
    const seen = await getPlayers(t.owner, t.draftId);
    expect(seen.status).toBe(200);
    expect(await seen.json()).toEqual({ players: two });

    // Leave: the row goes away and the answer lists who is left.
    const left = await leave(t.m1, t.draftId);
    expect(left.status).toBe(200);
    const afterLeave = await expectedPlayers(t.draftId, "joined");
    expect(afterLeave.map((p) => p.userId)).toEqual([t.admin.userId]);
    expect(await left.json()).toEqual({ players: afterLeave });
    expect((await playerRows(t.draftId)).map((r) => r.user_id)).toEqual([
      t.admin.userId,
    ]);

    // A repeat leave is not an error.
    const again = await leave(t.m1, t.draftId);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ players: afterLeave });

    const seenAfter = await getPlayers(t.m2, t.draftId);
    expect(seenAfter.status).toBe(200);
    expect(await seenAfter.json()).toEqual({ players: afterLeave });

    // The draft is still in the lobby, without seed.
    const row = await draftRow(t.draftId);
    expect(row?.status).toBe("lobby");
    expect(row?.seed).toBeNull();
  });

  it("M4-T1-AC1: leaving is allowed in setup too", async () => {
    const t = await setupTable("m4t1_ac1_setup", { lobby: false });
    expect((await draftRow(t.draftId))?.status).toBe("setup");

    // Nobody joined: 200 with an empty list.
    const empty = await leave(t.m1, t.draftId);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ players: [] });

    // A row left from the lobby (written directly) is removed.
    await insertPlayerRow(t.draftId, t.m2.userId, null);
    const res = await leave(t.m2, t.draftId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ players: [] });
    expect(await playerRows(t.draftId)).toEqual([]);

    const players = await getPlayers(t.m1, t.draftId);
    expect(players.status).toBe(200);
    expect(await players.json()).toEqual({ players: [] });
  });

  it("M4-T1-AC1: a non-member gets 404 on join, leave, players and start", async () => {
    const t = await setupTable("m4t1_ac1_404");
    await joinOk(t.m1, t.draftId);
    const rowsBefore = await playerRows(t.draftId);
    const draftBefore = await draftRow(t.draftId);

    const calls: [string, (user: TestUser, id: string) => Promise<Response>][] =
      [
        ["join", join],
        ["leave", leave],
        ["players", getPlayers],
        ["start", start],
      ];
    for (const [label, send] of calls) {
      await expectJsonError(
        await send(t.outsider, t.draftId),
        404,
        { error: "not_found" },
        `outsider ${label}`,
      );
      // A missing draft answers the same, also to the admin.
      await expectJsonError(
        await send(t.admin, crypto.randomUUID()),
        404,
        { error: "not_found" },
        `missing draft ${label}`,
      );
    }

    expect(await playerRows(t.draftId)).toEqual(rowsBefore);
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
  });

  it("M4-T1-AC1: join answers 409 draft_not_open in setup and draft_full when the lobby is full", async () => {
    const setup = await setupTable("m4t1_ac1_open", { lobby: false });
    await expectJsonError(await join(setup.m1, setup.draftId), 409, {
      error: "draft_not_open",
    });
    expect(await playerRows(setup.draftId)).toEqual([]);

    // D-050, A-046: the lobby is full with 8 joined.
    const t = await setupTable("m4t1_ac1_full");
    const extra: TestUser[] = [];
    for (let i = 0; i < 4; i += 1) {
      extra.push(await loginAs(`m4t1_ac1_full_x${String(i)}`));
    }
    await joinGroup(t.owner, t.groupId, extra);
    const eight = [t.owner, t.admin, t.m1, t.m2, ...extra];
    expect(eight).toHaveLength(MAX_PLAYERS);
    for (const user of eight) {
      await joinOk(user, t.draftId);
    }
    const rows = await playerRows(t.draftId);
    expect(rows).toHaveLength(MAX_PLAYERS);

    await expectJsonError(await join(t.m3, t.draftId), 409, {
      error: "draft_full",
    });
    expect(await playerRows(t.draftId)).toEqual(rows);

    // Who already joined can repeat the join.
    const again = await joinOk(t.m1, t.draftId);
    expect(again).toEqual({
      players: await expectedPlayers(t.draftId, "joined"),
    });
    expect(await playerRows(t.draftId)).toEqual(rows);
  });
});

describe("M4-T1 start checks", () => {
  it("M4-T1-AC3: start answers 403 to a member who is not the admin and 409 draft_not_open in setup", async () => {
    const t = await setupTable("m4t1_ac2_admin");
    await joinOk(t.admin, t.draftId);
    await joinOk(t.m1, t.draftId);
    await joinOk(t.m2, t.draftId);
    const draftBefore = await draftRow(t.draftId);
    const rowsBefore = await playerRows(t.draftId);

    // Everything else is ready: only the role is wrong.
    for (const user of [t.m1, t.owner]) {
      await expectJsonError(
        await start(user, t.draftId),
        403,
        { error: "forbidden" },
        user.username,
      );
    }
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
    expect(await playerRows(t.draftId)).toEqual(rowsBefore);

    const setup = await setupTable("m4t1_ac2_setup", { lobby: false });
    const setupBefore = await draftRow(setup.draftId);
    await expectJsonError(await start(setup.admin, setup.draftId), 409, {
      error: "draft_not_open",
    });
    expect(await draftRow(setup.draftId)).toEqual(setupBefore);
  });

  it("M4-T1-AC3: start checks the imported cube, then the joined count, then the cube size (DEV-013)", async () => {
    const t = await setupTable("m4t1_ac3_order");
    // One joined: a wrong count.
    await joinOk(t.admin, t.draftId);

    // Cube not imported (a new import started after the lobby opened): it
    // comes before the count.
    await env.DB.prepare("UPDATE drafts SET cube_synced_at = NULL WHERE id = ?")
      .bind(t.draftId)
      .run();
    let draftBefore = await draftRow(t.draftId);
    let rowsBefore = await playerRows(t.draftId);
    await expectJsonError(
      await start(t.admin, t.draftId),
      409,
      { error: "cube_not_imported" },
      "not imported",
    );
    expect(await draftRow(t.draftId)).toEqual(draftBefore);

    // Imported again, and too small for the new pack size: the count still
    // comes first.
    await env.DB.prepare("UPDATE drafts SET cube_synced_at = ? WHERE id = ?")
      .bind(Date.now() - 1_000, t.draftId)
      .run();
    await patchOk(t.admin, t.draftId, { packSize: 10 });
    draftBefore = await draftRow(t.draftId);
    await expectJsonError(
      await start(t.admin, t.draftId),
      409,
      { error: "wrong_player_count", joined: 1, min: 2, max: MAX_PLAYERS },
      "count before cube",
    );
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
    expect(await playerRows(t.draftId)).toEqual(rowsBefore);

    // PLAYERS joined: 3 x 1 x 10 = 30 cards needed, 20 found (rows without
    // image do not count).
    await joinOk(t.m1, t.draftId);
    await joinOk(t.m2, t.draftId);
    draftBefore = await draftRow(t.draftId);
    rowsBefore = await playerRows(t.draftId);
    await expectJsonError(
      await start(t.admin, t.draftId),
      409,
      {
        error: "cube_too_small",
        players: PLAYERS,
        required: PLAYERS * PACKS_PER_PLAYER * 10,
        available: FOUND_CARDS,
        missing: PLAYERS * PACKS_PER_PLAYER * 10 - FOUND_CARDS,
      },
      "too small",
    );
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
    expect(await playerRows(t.draftId)).toEqual(rowsBefore);
  });
});

describe("M4-T1 start", () => {
  it("M4-T1-AC3: a valid start saves the seed, seats from assignSeats, running and started_at", async () => {
    const t = await setupTable("m4t1_ac3_start");

    // Draft A: adminPlays false in the config, but the admin joins (A-020).
    await patchOk(t.admin, t.draftId, { adminPlays: false });
    for (const user of [t.m2, t.admin, t.m1]) {
      await joinOk(user, t.draftId);
    }
    const joinedBefore = await playerRows(t.draftId);
    const before = Date.now();
    const res = await start(t.admin, t.draftId);
    const after = Date.now();
    expect(res.status).toBe(200);
    const view = (await res.json()) as DraftView;
    expect(view.status).toBe("running");
    expect(view.adminPlays).toBe(true);
    const got = await getDraft(t.m1, t.draftId);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(view);

    await expectStarted(t.draftId, [t.m2, t.admin, t.m1], true, {
      before,
      after,
    });
    // Every joined row got a seat 0..players-1; joined_at did not change.
    const seats = await seatRows(t.draftId);
    expect(seats.map((s) => s.seat_no)).toEqual([0, 1, 2]);
    expect(
      (await playerRows(t.draftId)).map((row) => ({
        ...row,
        seat_no: null,
      })),
    ).toEqual(joinedBefore);

    // /players now lists the seats in order.
    const players = await getPlayers(t.m3, t.draftId);
    expect(players.status).toBe(200);
    const bySeat = await expectedPlayers(t.draftId, "seat");
    expect(bySeat.map((p) => p.seatNo)).toEqual([0, 1, 2]);
    expect(await players.json()).toEqual({ players: bySeat });

    // Draft B: adminPlays true by default (A-019), but the admin does not
    // join: admin_plays becomes false.
    const draftB = await createReadyDraft(t.admin, t.groupId);
    expect((await draftRow(draftB))?.admin_plays).toBe(1);
    for (const user of [t.m3, t.m1, t.m2]) {
      await joinOk(user, draftB);
    }
    const beforeB = Date.now();
    const resB = await start(t.admin, draftB);
    const afterB = Date.now();
    expect(resB.status).toBe(200);
    const viewB = (await resB.json()) as DraftView;
    expect(viewB).toMatchObject({ status: "running", adminPlays: false });
    const rowB = await expectStarted(draftB, [t.m3, t.m1, t.m2], false, {
      before: beforeB,
      after: afterB,
    });

    // Each start makes its own seed.
    expect(rowB.seed).not.toBe((await draftRow(t.draftId))?.seed);
  });

  it("M4-T1-AC3: two parallel starts give one 200 and one 409 and seats match the saved seed", async () => {
    const t = await setupTable("m4t1_ac3_race");
    const joined = [t.admin, t.m1, t.m2];
    for (const user of joined) {
      await joinOk(user, t.draftId);
    }

    const before = Date.now();
    const responses = await Promise.all([
      start(t.admin, t.draftId),
      start(t.admin, t.draftId),
    ]);
    const after = Date.now();

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = responses.find((res) => res.status === 409);
    const body = (await loser?.json()) as { error: string };
    expect(["draft_started", "draft_changed"]).toContain(body.error);
    expect(Object.keys(body)).toEqual(["error"]);

    await expectStarted(t.draftId, joined, true, { before, after });
    const seats = await seatRows(t.draftId);
    expect(seats).toHaveLength(joined.length);
    expect(seats.map((s) => s.seat_no)).toEqual([0, 1, 2]);
  });

  it("M4-T1-AC3: draft_players has UNIQUE(draft_id, seat_no)", async () => {
    const t = await setupTable("m4t1_ac3_unique");
    const other = await createReadyDraft(t.admin, t.groupId);

    await insertPlayerRow(t.draftId, t.m1.userId, 0);
    await expect(insertPlayerRow(t.draftId, t.m2.userId, 0)).rejects.toThrow(
      /UNIQUE constraint failed: draft_players\.draft_id, draft_players\.seat_no/,
    );

    // Positive controls: another seat in the same draft, the same seat in
    // another draft, and several players without a seat.
    await expect(
      insertPlayerRow(t.draftId, t.m2.userId, 1),
    ).resolves.toMatchObject({ success: true });
    await expect(insertPlayerRow(other, t.m2.userId, 0)).resolves.toMatchObject(
      { success: true },
    );
    await expect(
      insertPlayerRow(other, t.m1.userId, null),
    ).resolves.toMatchObject({ success: true });
    await expect(
      insertPlayerRow(other, t.m3.userId, null),
    ).resolves.toMatchObject({ success: true });

    expect(await seatRows(t.draftId)).toEqual([
      { user_id: t.m1.userId, seat_no: 0 },
      { user_id: t.m2.userId, seat_no: 1 },
    ]);
  });
});

describe("M4-T1 after the start", () => {
  it("M4-T1-AC4: after the start the import answers 409 draft_started and cube_cards do not change", async () => {
    const t = await setupTable("m4t1_ac4_import");
    for (const user of [t.admin, t.m1, t.m2]) {
      await joinOk(user, t.draftId);
    }
    const started = await start(t.admin, t.draftId);
    expect(started.status).toBe(200);

    const cubeBefore = await cubeRows(t.draftId);
    expect(cubeBefore).toHaveLength(FOUND_CARDS + NOT_FOUND_CARDS);
    const draftBefore = await draftRow(t.draftId);
    const spy = importSpy();

    await expectJsonError(
      await postImport(
        t.admin,
        t.draftId,
        {
          cubecobraId: "m4t1-late-cube",
          cubeName: "Late Cube",
          cards: fixtureCards(10),
        },
        spy.deps,
      ),
      409,
      { error: "draft_started" },
      "first call",
    );
    await expectJsonError(
      await postImport(t.admin, t.draftId, {}, spy.deps),
      409,
      { error: "draft_started" },
      "next call",
    );

    expect(spy.externalCalls).toEqual([]);
    expect(spy.lookups).toBe(0);
    expect(await cubeRows(t.draftId)).toEqual(cubeBefore);
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
  });

  it("M4-T1-AC4: after the start join, leave and start answer 409 draft_started", async () => {
    const t = await setupTable("m4t1_ac4_locked");
    for (const user of [t.admin, t.m1, t.m2]) {
      await joinOk(user, t.draftId);
    }
    expect((await start(t.admin, t.draftId)).status).toBe(200);
    const draftBefore = await draftRow(t.draftId);
    const rowsBefore = await playerRows(t.draftId);

    await expectJsonError(
      await join(t.m3, t.draftId),
      409,
      { error: "draft_started" },
      "join",
    );
    await expectJsonError(
      await leave(t.m1, t.draftId),
      409,
      { error: "draft_started" },
      "leave",
    );
    await expectJsonError(
      await start(t.admin, t.draftId),
      409,
      { error: "draft_started" },
      "start again",
    );
    expect(await draftRow(t.draftId)).toEqual(draftBefore);
    expect(await playerRows(t.draftId)).toEqual(rowsBefore);

    // Same in done.
    await env.DB.prepare(
      "UPDATE drafts SET status = 'done', finished_at = ? WHERE id = ?",
    )
      .bind(Date.now(), t.draftId)
      .run();
    for (const [label, res] of [
      ["join (done)", await join(t.m3, t.draftId)],
      ["leave (done)", await leave(t.m1, t.draftId)],
      ["start (done)", await start(t.admin, t.draftId)],
    ] as const) {
      await expectJsonError(res, 409, { error: "draft_started" }, label);
    }
    expect(await playerRows(t.draftId)).toEqual(rowsBefore);
  });
});
