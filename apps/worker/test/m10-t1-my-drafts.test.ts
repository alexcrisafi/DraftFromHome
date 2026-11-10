import type { DraftConfig, InfoBar, TableView } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  callApi,
  callApp,
  apiRequest,
  expiredSessionCookie,
  loginAs,
  type TestUser,
} from "./helpers/auth";
import { spyD1 } from "./helpers/d1-spy";
import {
  FIRST_CARD_IDX,
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
  type SeedCard,
} from "./helpers/draft-seed";

// Acceptance tests for M10-T1, worker side: GET /api/me/drafts, the drafts of
// the home (D-052, DEV-010, DEV-011, A-038, A-039; design: Permessi e
// sicurezza).
//
// Contract:
// - Session required: 401 {error: "unauthorized"} without one.
// - 200 with a JSON array (like GET /api/groups) of
//     {id, groupId, groupName, name, cubeName, status, state}
//   (`name`: the draft name, null without one, DEV-016)
//   status: "lobby" | "running" | "done"; state:
//     {kind: "pick", packs}            running, caller's queue not empty
//     {kind: "waiting", from}          running, caller's queue empty; from =
//                                      {username, displayName} of the holder
//                                      of the nearest pack that will reach
//                                      the caller, or null (A-039)
//     {kind: "lobby"}                  lobby, caller joined
//     {kind: "deck"}                   done, no deck saved by the caller,
//                                      finished less than 14 days ago
//   Nothing else: not the drafts where the caller is only admin, not setup,
//   not other groups (A-038).
// - Order: pick, waiting, lobby, deck; inside each kind started_at desc.
// - Queries (AC5): the endpoint reads D1 with ONE db.batch of raw SQL. The
//   statements are exported for the query-plan guard:
//
//     // apps/worker/src/drafts/home-store.ts
//     export const HOME_STATEMENTS: Readonly<Record<string, string>>
//
//   run in that order in the batch, with numbered parameters only:
//   ?1 = caller's user id, ?2 = the smallest finished_at still shown
//   (now − 14 days). A statement may use only ?1.
//
// Running drafts are seeded with SQL (helpers/draft-seed.ts) at fixed seats
// and played through the real POST /api/drafts/:id/picks. D1 is isolated per
// file, not per test (D-019): every test uses its own user names.

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DONE_WINDOW_MS = 14 * DAY_MS;
const SEED_CUBE_NAME = "M4-T2 Test Cube"; // cube_name written by seedDraft

type HolderView = { username: string; displayName: string | null };

type HomeState =
  | { kind: "pick"; packs: number }
  | { kind: "waiting"; from: HolderView | null }
  | { kind: "lobby" }
  | { kind: "deck" };

type HomeDraft = {
  id: string;
  groupId: string;
  groupName: string;
  // DEV-016: the draft name chosen by the admin, null without one.
  name: string | null;
  cubeName: string | null;
  status: "lobby" | "running" | "done";
  state: HomeState;
};

type TableBody = TableView & {
  me: { seatNo: number; info: InfoBar } | null;
  now: number;
};

type PackBody =
  | { pack: null }
  | {
      seatPickNo: number;
      pack: { round: number; cards: { cardIdx: number }[] };
    };

/** 2 players, 1 pack of 2, pick 1: the smallest running draft. */
const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 2,
  picksPerPass: 1,
};

/** 3 players, 2 packs of 5, pick 1. */
const TRI: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

/** 4 players, 2 packs of 3, pick 1: D = 3. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 2,
  packSize: 3,
  picksPerPass: 1,
};

// ---- API -------------------------------------------------------------------

async function myDrafts(user: TestUser): Promise<HomeDraft[]> {
  const res = await callApi("/api/me/drafts", { cookie: user.cookie });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as HomeDraft[];
}

async function homeItem(user: TestUser, draftId: string): Promise<HomeDraft> {
  const item = (await myDrafts(user)).find((d) => d.id === draftId);
  if (item === undefined) {
    throw new Error(`draft ${draftId} not in the home of ${user.username}`);
  }
  return item;
}

async function getTable(user: TestUser, draftId: string): Promise<TableBody> {
  const res = await callApi(`/api/drafts/${draftId}/table`, {
    cookie: user.cookie,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as TableBody;
}

/** The player takes the first picksPerPass cards of the head pack. */
async function pick(
  user: TestUser,
  draftId: string,
  picksPerPass = 1,
): Promise<void> {
  const res = await callApi(`/api/drafts/${draftId}/pack`, {
    cookie: user.cookie,
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as PackBody;
  if (body.pack === null) {
    throw new Error(`${user.username} has no pack in ${draftId}`);
  }
  const posted = await callApi(`/api/drafts/${draftId}/picks`, {
    method: "POST",
    cookie: user.cookie,
    json: {
      seatPickNo: body.seatPickNo,
      cardIdxs: body.pack.cards
        .slice(0, picksPerPass)
        .map((card) => card.cardIdx),
    },
  });
  expect(posted.status, await posted.clone().text()).toBe(200);
}

async function holderOf(user: TestUser): Promise<HolderView> {
  const row = await env.DB.prepare(
    "SELECT username, display_name FROM users WHERE id = ?",
  )
    .bind(user.userId)
    .first<{ username: string; display_name: string | null }>();
  if (row === null) {
    throw new Error(`no user ${user.userId}`);
  }
  return { username: row.username, displayName: row.display_name };
}

async function users(prefix: string, count: number): Promise<TestUser[]> {
  const list: TestUser[] = [];
  for (let i = 0; i < count; i += 1) {
    list.push(await loginAs(`${prefix}_${String(i)}`));
  }
  return list;
}

type DraftSeed = {
  groupId: string;
  admin: TestUser;
  status: DraftStatus;
  config: DraftConfig;
  seats: readonly TestUser[];
  tag: string;
  startedAt?: number;
  finishedAt?: number;
};

async function draft(seed: DraftSeed): Promise<string> {
  const { config } = seed;
  const needed = config.players * config.packsPerPlayer * config.packSize;
  const { draftId } = await seedDraft(env.DB, {
    groupId: seed.groupId,
    adminId: seed.admin.userId,
    status: seed.status,
    config,
    cards: testCube(seed.tag, needed + 4),
    seats: seed.seats.map((u) => u.userId),
    startedAt: seed.startedAt,
    finishedAt: seed.finishedAt,
  });
  return draftId;
}

async function saveDeckRow(draftId: string, user: TestUser): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', ?)",
  )
    .bind(draftId, user.userId, Date.now())
    .run();
}

/** Every object key of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
  }
  return [];
}

/** Every number of a JSON value, at any depth. */
function numbersOf(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.flatMap(numbersOf);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(numbersOf);
  }
  return typeof value === "number" ? [value] : [];
}

// ---- AC1 -------------------------------------------------------------------

describe("M10-T1 GET /api/me/drafts: which drafts", () => {
  it("M10-T1-AC1: lists running drafts with a seat, joined lobbies and recent done drafts without the caller's deck, in home order; 401 without a session", async () => {
    const [me, rival, other, stranger, idle] = await users("m10ac1", 5);
    if (!me || !rival || !other || !stranger || !idle) {
      throw new Error("users");
    }
    const alpha = await insertGroup(env.DB, "M10 Alpha", me.userId, [
      rival.userId,
      other.userId,
      idle.userId,
    ]);
    const beta = await insertGroup(env.DB, "M10 Beta", other.userId, [
      me.userId,
      rival.userId,
    ]);
    const gamma = await insertGroup(env.DB, "M10 Gamma", stranger.userId, [
      rival.userId,
    ]);
    const now = Date.now();

    // Included.
    const pickNew = await draft({
      groupId: alpha,
      admin: me,
      status: "running",
      config: DUO,
      seats: [rival, me],
      tag: "ac1picknew",
      startedAt: now - 1 * HOUR_MS,
    });
    const pickOld = await draft({
      groupId: beta,
      admin: other,
      status: "running",
      config: DUO,
      seats: [me, other],
      tag: "ac1pickold",
      startedAt: now - 3 * HOUR_MS,
    });
    const waiting = await draft({
      groupId: alpha,
      admin: rival,
      status: "running",
      config: DUO,
      seats: [me, rival],
      tag: "ac1wait",
      startedAt: now - 2 * HOUR_MS,
    });
    await pick(me, waiting);
    const lobby = await draft({
      groupId: alpha,
      admin: rival,
      status: "lobby",
      config: DUO,
      seats: [rival, me],
      tag: "ac1lobby",
    });
    const recentDone = await draft({
      groupId: beta,
      admin: other,
      status: "done",
      config: DUO,
      seats: [other, me],
      tag: "ac1done",
      startedAt: now - 13 * DAY_MS - HOUR_MS,
      finishedAt: now - 13 * DAY_MS,
    });
    // Another player's deck does not hide the draft from the caller.
    await saveDeckRow(recentDone, other);

    // Excluded.
    await draft({
      groupId: alpha,
      admin: me,
      status: "running",
      config: DUO,
      seats: [rival, other],
      tag: "ac1adminonly",
    });
    await draft({
      groupId: alpha,
      admin: rival,
      status: "lobby",
      config: DUO,
      seats: [rival],
      tag: "ac1lobbynotjoined",
    });
    await draft({
      groupId: alpha,
      admin: me,
      status: "setup",
      config: DUO,
      seats: [me],
      tag: "ac1setup",
    });
    const withDeck = await draft({
      groupId: alpha,
      admin: me,
      status: "done",
      config: DUO,
      seats: [me, rival],
      tag: "ac1deck",
      startedAt: now - DAY_MS - HOUR_MS,
      finishedAt: now - DAY_MS,
    });
    await saveDeckRow(withDeck, me);
    await draft({
      groupId: alpha,
      admin: me,
      status: "done",
      config: DUO,
      seats: [me, rival],
      tag: "ac1old",
      startedAt: now - 15 * DAY_MS - HOUR_MS,
      finishedAt: now - 15 * DAY_MS,
    });
    await draft({
      groupId: gamma,
      admin: stranger,
      status: "running",
      config: DUO,
      seats: [rival, stranger],
      tag: "ac1gamma",
    });

    expect(await myDrafts(me)).toStrictEqual([
      {
        id: pickNew,
        groupId: alpha,
        groupName: "M10 Alpha",
        // DEV-016: seeded drafts have no name.
        name: null,
        cubeName: SEED_CUBE_NAME,
        status: "running",
        state: { kind: "pick", packs: 1 },
      },
      {
        id: pickOld,
        groupId: beta,
        groupName: "M10 Beta",
        // DEV-016: seeded drafts have no name.
        name: null,
        cubeName: SEED_CUBE_NAME,
        status: "running",
        state: { kind: "pick", packs: 1 },
      },
      {
        id: waiting,
        groupId: alpha,
        groupName: "M10 Alpha",
        // DEV-016: seeded drafts have no name.
        name: null,
        cubeName: SEED_CUBE_NAME,
        status: "running",
        state: { kind: "waiting", from: await holderOf(rival) },
      },
      {
        id: lobby,
        groupId: alpha,
        groupName: "M10 Alpha",
        // DEV-016: seeded drafts have no name.
        name: null,
        cubeName: SEED_CUBE_NAME,
        status: "lobby",
        state: { kind: "lobby" },
      },
      {
        id: recentDone,
        groupId: beta,
        groupName: "M10 Beta",
        // DEV-016: seeded drafts have no name.
        name: null,
        cubeName: SEED_CUBE_NAME,
        status: "done",
        state: { kind: "deck" },
      },
    ]);

    // A member with no draft of their own gets an empty list.
    expect(await myDrafts(idle)).toStrictEqual([]);

    // Without a session, or with an expired one: 401.
    const anonymous = await callApi("/api/me/drafts");
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toStrictEqual({ error: "unauthorized" });
    const expired = await callApi("/api/me/drafts", {
      cookie: await expiredSessionCookie(me.userId),
    });
    expect(expired.status).toBe(401);
  });
});

// ---- AC2 -------------------------------------------------------------------

describe("M10-T1 GET /api/me/drafts: packs", () => {
  it("M10-T1-AC2: packs equals packsInQueue of GET /table at the start, after the other seats' picks and across the barrier", async () => {
    const seats = await users("m10ac2", 3);
    const [s0, me, s2] = seats;
    if (!s0 || !me || !s2) {
      throw new Error("users");
    }
    const groupId = await insertGroup(env.DB, "M10 AC2", s0.userId, [
      me.userId,
      s2.userId,
    ]);
    const draftId = await draft({
      groupId,
      admin: s0,
      status: "running",
      config: TRI,
      seats,
      tag: "ac2",
    });

    let maxQueue = 0;
    let sawWaiting = false;
    let sawRound2 = false;

    const caller: TestUser = me;
    async function compare(step: string): Promise<boolean> {
      const table = await getTable(caller, draftId);
      const item = await homeItem(caller, draftId);
      if (table.status === "done") {
        expect(item.status, step).toBe("done");
        // A real finish creates the matches, so the caller has matches to
        // play (D-090, M10-T32): 2 for 3 players.
        expect(item.state, step).toStrictEqual({
          kind: "matches",
          pending: 2,
          opponent: null,
        });
        return false;
      }
      const queue = table.me?.info.packsInQueue;
      if (queue === undefined) {
        throw new Error("the caller has no seat");
      }
      maxQueue = Math.max(maxQueue, queue);
      sawWaiting ||= queue === 0;
      sawRound2 ||= table.round === 2;
      expect(item.status, step).toBe("running");
      if (queue > 0) {
        expect(item.state, step).toStrictEqual({ kind: "pick", packs: queue });
      } else {
        expect(item.state.kind, step).toBe("waiting");
      }
      return true;
    }

    // Start: the own pack only.
    expect(await homeItem(me, draftId)).toMatchObject({
      status: "running",
      state: { kind: "pick", packs: 1 },
    });
    // Round 1 passes to seat + 1: seat 0's pick lands on the caller.
    await pick(s0, draftId);
    expect((await homeItem(me, draftId)).state).toStrictEqual({
      kind: "pick",
      packs: 2,
    });

    // The rest of the draft: the first lit seat of a rotating order.
    const orders = [
      [0, 2, 1],
      [2, 0, 1],
      [1, 0, 2],
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0],
    ];
    for (let step = 0; await compare(`step ${String(step)}`); step += 1) {
      if (step > 40) {
        throw new Error("the draft did not finish");
      }
      const table = await getTable(me, draftId);
      const order = orders[step % orders.length] ?? [0, 1, 2];
      const seatNo = order.find((s) => table.seats[s]?.lit === true);
      const player = seatNo === undefined ? undefined : seats[seatNo];
      if (player === undefined) {
        throw new Error("no lit seat");
      }
      await pick(player, draftId);
    }

    // The walk covered the cases the AC names.
    expect(maxQueue).toBeGreaterThanOrEqual(2);
    expect(sawWaiting).toBe(true);
    expect(sawRound2).toBe(true);
  });
});

// ---- AC3 -------------------------------------------------------------------

describe("M10-T1 GET /api/me/drafts: waiting for", () => {
  it("M10-T1-AC3: with an empty queue, from is the holder of the nearest pack that will reach the caller, null when none can", async () => {
    // Seats 0..3; the caller sits at 0. D = 3: a pack visits 3 seats.
    const seats = await users("m10ac3", 4);
    const [me, s1, s2, s3] = seats;
    if (!me || !s1 || !s2 || !s3) {
      throw new Error("users");
    }
    const groupId = await insertGroup(env.DB, "M10 AC3", me.userId, [
      s1.userId,
      s2.userId,
      s3.userId,
    ]);
    const draftId = await draft({
      groupId,
      admin: me,
      status: "running",
      config: QUAD,
      seats,
      tag: "ac3",
    });
    const queues = async () =>
      (await getTable(me, draftId)).seats.map((s) => s.queueLength);

    // Round 1 (to seat + 1). p<o> is the pack of seat o.
    await pick(me, draftId); // p0 → seat 1
    await pick(s3, draftId); // p3 → seat 0
    await pick(me, draftId); // p3 → seat 1 (one decision left)
    // Seat 3 holds nothing; p2 at seat 2 reaches seat 0 at its 3rd decision.
    expect(await queues()).toStrictEqual([0, 3, 1, 0]);
    expect((await homeItem(me, draftId)).state).toStrictEqual({
      kind: "waiting",
      from: await holderOf(s2),
    });

    await pick(s2, draftId); // p2 → seat 3
    expect((await homeItem(me, draftId)).state).toStrictEqual({
      kind: "waiting",
      from: await holderOf(s3),
    });

    // M10-T26-AC2 (A-078): p2 reaches seat 0 with its last card, which the
    // server picks at once: the caller finished round 1 with this call.
    await pick(s3, draftId); // p2 → seat 0, forced: empty
    // p0, p1, p3 are at seat 1 and empty before seat 0: the barrier.
    expect(await queues()).toStrictEqual([0, 3, 0, 0]);
    expect(await homeItem(me, draftId)).toMatchObject({
      status: "running",
      state: { kind: "waiting", from: null },
    });

    await pick(s1, draftId); // p1 → seat 2
    await pick(s1, draftId); // p0 → seat 2; p3 (1 card) forced: empty
    await pick(s2, draftId); // p1 → seat 3, forced there; p0 forced: empty
    // p1's last card at seat 3 is forced too: round 2 starts.
    expect(await queues()).toStrictEqual([1, 1, 1, 1]);

    // Round 2 (to seat − 1): the nearest pack upstream is at seat 1.
    await pick(me, draftId); // q0 → seat 3
    expect((await homeItem(me, draftId)).state).toStrictEqual({
      kind: "waiting",
      from: await holderOf(s1),
    });
  });
});

// ---- AC4 -------------------------------------------------------------------

describe("M10-T1 GET /api/me/drafts: privacy", () => {
  it("M10-T1-AC4: no cards, card indices or other seats' data, only the holder's name", async () => {
    const seats = await users("m10ac4", 4);
    const [me, s1, s2, s3] = seats;
    if (!me || !s1 || !s2 || !s3) {
      throw new Error("users");
    }
    const groupId = await insertGroup(env.DB, "M10 AC4", me.userId, [
      s1.userId,
      s2.userId,
      s3.userId,
    ]);
    const tags = ["ac4wait", "ac4pick", "ac4done", "ac4lobby"];
    const [waitTag, pickTag, doneTag, lobbyTag] = tags;
    if (!waitTag || !pickTag || !doneTag || !lobbyTag) {
      throw new Error("tags");
    }
    // Waiting for seat 2 (same moves as AC3), cards taken by everyone.
    const waiting = await draft({
      groupId,
      admin: me,
      status: "running",
      config: QUAD,
      seats,
      tag: waitTag,
    });
    await pick(me, waiting);
    await pick(s3, waiting);
    await pick(me, waiting);
    const picking = await draft({
      groupId,
      admin: s1,
      status: "running",
      config: QUAD,
      seats: [s1, me, s2, s3],
      tag: pickTag,
    });
    await pick(s1, picking);
    await draft({
      groupId,
      admin: s2,
      status: "done",
      config: DUO,
      seats: [s2, me],
      tag: doneTag,
    });
    await draft({
      groupId,
      admin: s3,
      status: "lobby",
      config: DUO,
      seats: [s3, me],
      tag: lobbyTag,
    });

    const res = await callApi("/api/me/drafts", { cookie: me.cookie });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as HomeDraft[];
    expect(body).toHaveLength(4);

    // Exact shapes: nothing beyond the contract.
    for (const item of body) {
      expect(Object.keys(item).sort()).toStrictEqual(
        // DEV-016: `name` too.
        [
          "cubeName",
          "groupId",
          "groupName",
          "id",
          "name",
          "state",
          "status",
        ].sort(),
      );
      const stateKeys = Object.keys(item.state).sort();
      if (item.state.kind === "pick") {
        expect(stateKeys).toStrictEqual(["kind", "packs"]);
      } else if (item.state.kind === "waiting") {
        expect(stateKeys).toStrictEqual(["from", "kind"]);
        if (item.state.from !== null) {
          expect(Object.keys(item.state.from).sort()).toStrictEqual([
            "displayName",
            "username",
          ]);
        }
      } else {
        expect(stateKeys).toStrictEqual(["kind"]);
      }
    }
    expect((await homeItem(me, waiting)).state).toStrictEqual({
      kind: "waiting",
      from: await holderOf(s2),
    });

    // No card: names, indices, card keys or pools.
    const cards: SeedCard[] = tags.flatMap((tag) => testCube(tag, 40));
    for (const card of cards) {
      expect(text).not.toContain(card.name);
      expect(text).not.toContain(card.scryfallId);
    }
    expect(text).not.toContain("Relic");
    const keys = keysOf(body);
    for (const banned of ["cardIdx", "cardIdxs", "cards", "pool", "seatNo"]) {
      expect(keys).not.toContain(banned);
    }
    const maxIdx = Math.max(...cards.map((c) => c.cardIdx));
    expect(
      numbersOf(body).filter((n) => n >= FIRST_CARD_IDX && n <= maxIdx),
    ).toStrictEqual([]);

    // Other players: only the holder's name, no ids, no other names.
    const holder = await holderOf(s2);
    expect(text).toContain(JSON.stringify(holder.username));
    for (const user of seats) {
      expect(text).not.toContain(user.userId);
    }
    for (const user of [s1, s3]) {
      const view = await holderOf(user);
      expect(text).not.toContain(view.username);
      if (view.displayName !== null) {
        expect(text).not.toContain(view.displayName);
      }
    }
  });
});

// ---- AC5 -------------------------------------------------------------------

type PlanRow = { id: number; parent: number; detail: string };

const NOISE_ROWS = 1200;
const GUARDED_TABLES = ["picks", "cube_cards", "draft_players"] as const;

// Not aliases: keywords that may follow a table name.
const SQL_WORDS = new Set([
  "where",
  "join",
  "left",
  "inner",
  "cross",
  "on",
  "using",
  "group",
  "order",
  "limit",
  "union",
  "as",
  "indexed",
  "not",
  "natural",
]);

async function homeStatements(): Promise<Readonly<Record<string, string>>> {
  // Dynamic import: the other tests of the file fail on the missing route,
  // not on this module, until M10-T1 is implemented.
  const store = await import("../src/drafts/home-store");
  return store.HOME_STATEMENTS;
}

/** The bindings of a statement: ?1 user id, ?2 window start. */
function bindingsFor(sql: string, userId: string, since: number): unknown[] {
  if (/\?(?!\d)/.test(sql)) {
    throw new Error(`HOME_STATEMENTS must use numbered parameters: ${sql}`);
  }
  const used = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
  return [userId, since].slice(0, Math.max(0, ...used));
}

/** The table names and aliases of the guarded tables in `sql`. */
function guardedNames(sql: string): Set<string> {
  const names = new Set<string>(GUARDED_TABLES);
  const pattern = new RegExp(
    `\\b(?:${GUARDED_TABLES.join("|")})\\s+(?:as\\s+)?([a-z_][a-z0-9_]*)`,
    "gi",
  );
  for (const match of sql.matchAll(pattern)) {
    const alias = match[1]?.toLowerCase();
    if (alias !== undefined && !SQL_WORDS.has(alias)) {
      names.add(alias);
    }
  }
  return names;
}

// Another group's running draft with NOISE_ROWS cube cards, picks and
// players (NOISE_ROWS other users).
async function seedNoise(): Promise<void> {
  const owner = await loginAs("m10ac5_noise_owner");
  const groupId = await insertGroup(env.DB, "M10 AC5 noise", owner.userId);
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: owner.userId,
    status: "running",
    config: DUO,
    cards: testCube("ac5noiseseed", 1),
    seats: [],
  });
  const numbers = JSON.stringify(
    Array.from({ length: NOISE_ROWS }, (_, i) => i),
  );
  const n = "(SELECT value AS i FROM json_each(?2))";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, name, colors)
       SELECT ?1, i + 5000, 'noise-' || i, 'Noise ' || i, '["G"]' FROM ${n}`,
    ).bind(draftId, numbers),
    env.DB.prepare(
      `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
         pack_origin_seat, pick_no, card_idx, created_at)
       SELECT ?1, i % 2, i / 2 + 1, 0, 1, i % 2, 1, i, 0 FROM ${n}`,
    ).bind(draftId, numbers),
    env.DB.prepare(
      `INSERT INTO users (id, discord_id, username)
       SELECT 'm10-noise-' || i, 'm10-noise-discord-' || i, 'm10noise' || i
       FROM ${n}`,
    ).bind(draftId, numbers),
    env.DB.prepare(
      `INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at)
       SELECT ?1, 'm10-noise-' || i, i, 0 FROM ${n}`,
    ).bind(draftId, numbers),
  ]);
}

describe("M10-T1 GET /api/me/drafts: rows read", () => {
  it("M10-T1-AC5: one batch, bounded rows read, no scan of picks, cube_cards or draft_players", async () => {
    await seedNoise();
    const seats = await users("m10ac5", 3);
    const [me, s1, s2] = seats;
    if (!me || !s1 || !s2) {
      throw new Error("users");
    }
    const groupId = await insertGroup(env.DB, "M10 AC5", me.userId, [
      s1.userId,
      s2.userId,
    ]);
    const running = await draft({
      groupId,
      admin: me,
      status: "running",
      config: TRI,
      seats,
      tag: "ac5run",
    });
    for (const player of [me, s1, s2, s1, s2, me]) {
      await pick(player, running);
    }
    await draft({
      groupId,
      admin: s1,
      status: "lobby",
      config: DUO,
      seats: [s1, me],
      tag: "ac5lobby",
    });
    await draft({
      groupId,
      admin: s2,
      status: "done",
      config: DUO,
      seats: [s2, me],
      tag: "ac5done",
    });

    const statements = await homeStatements();
    const sqls = Object.values(statements);
    expect(sqls.length).toBeGreaterThan(0);

    // The endpoint reads with exactly these statements, in one batch. Its
    // other statements are the ones every /api request runs (the session).
    const baseline = spyD1(env.DB);
    await callApp(
      apiRequest("/api/me", { cookie: me.cookie }),
      {},
      {
        ...env,
        DB: baseline.db,
      },
    );
    const sessionSqls = new Set(baseline.calls.map((c) => c.sql));
    const spy = spyD1(env.DB);
    const res = await callApp(
      apiRequest("/api/me/drafts", { cookie: me.cookie }),
      {},
      { ...env, DB: spy.db },
    );
    expect(res.status).toBe(200);
    expect(spy.batches).toStrictEqual([sqls]);
    expect(
      spy.calls.filter((c) => c.batch === null && !sessionSqls.has(c.sql)),
    ).toStrictEqual([]);

    // Query plans: no full scan of the guarded tables (by name or alias);
    // cube_cards is never read; draft_players is found by user_id (DEV-010).
    const since = Date.now() - DONE_WINDOW_MS;
    const plans: string[] = [];
    for (const [name, sql] of Object.entries(statements)) {
      expect(sql, name).not.toMatch(/cube_cards/i);
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...bindingsFor(sql, me.userId, since))
        .all<PlanRow>();
      const plan = results.map((row) => row.detail);
      const guarded = guardedNames(sql);
      const scans = plan.filter((detail) => {
        const target = /^SCAN (\S+)/.exec(detail)?.[1]?.toLowerCase();
        return target !== undefined && guarded.has(target);
      });
      expect(scans, `${name}: ${plan.join(" | ")}`).toStrictEqual([]);
      plans.push(...plan);
    }
    expect(plans.filter((d) => /cube_cards/i.test(d))).toStrictEqual([]);
    expect(
      plans.some((d) => /USING (COVERING )?INDEX \S+ \(user_id=\?\)/.test(d)),
      plans.join(" | "),
    ).toBe(true);

    // Rows read: bounded by the caller's own drafts. A grouped count over
    // picks reads each row twice (index entry and table row), hence 2×.
    const ownPicks = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM picks WHERE draft_id = ?",
    )
      .bind(running)
      .first<{ n: number }>();
    const results = await env.DB.batch(
      sqls.map((sql) =>
        env.DB.prepare(sql).bind(...bindingsFor(sql, me.userId, since)),
      ),
    );
    const rowsRead = results.reduce((sum, r) => sum + r.meta.rows_read, 0);
    expect(rowsRead).toBeLessThan(2 * (ownPicks?.n ?? 0) + 100);
  });
});
