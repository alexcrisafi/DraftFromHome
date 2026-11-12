import type { PickRecord } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { apiRequest, callApp, type TestUser } from "./helpers/auth";
import { spyD1 } from "./helpers/d1-spy";
import {
  captureLogs,
  discordRecorder,
  FAKE_TOKEN_PREFIX,
  linkChannel,
  mentionedIds,
  messagesFor,
  newMessagesSince,
  webhookIdOf,
  type ExecuteWebhookAnswer,
} from "./helpers/discord-channel";
import { insertPickRows, seedDraft, testCube } from "./helpers/draft-seed";
import { ensureFixtureMatches } from "./helpers/match-fixture";
import {
  TRI,
  at,
  call,
  draftPath,
  expectJsonError,
  setupPoolDraft,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";
import { setTimeZone } from "./helpers/reminder-seed";
import { statsPath, type GroupStats } from "./helpers/stats-fixture";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T20 part a (server): DELETE /api/drafts/:id
// (M10-T20-AC1 server side, AC3, AC4; D-077, DEV-019, A-072; design: API
// dell'app, Permessi e sicurezza, Integrazione Discord > Messaggi nel canale).
//
// Contract the implementer must meet (M10-T20 plan, part a):
// - DELETE /api/drafts/:id, no body. Order of the checks: no session 401
//   {error: "unauthorized"} (requireUser); not a member of the draft's group,
//   unknown id or already deleted 404 {error: "not_found"}; a member who is
//   not the draft's admin 403 {error: "forbidden"}. The admin gets 204 with
//   an empty body in every status (setup, lobby, running, done), also when
//   the admin has no seat. Nothing changes on 401, 403 or 404.
// - Hard delete, no migration. New module src/drafts/delete-store.ts:
//   `DRAFT_CHILD_TABLES` (the tables with a draft_id column: deck_cards,
//   decks, matches, picks, cube_cards, draft_players) and
//   `deleteDraftBatch(db, draftId, adminUserId): Promise<{deleted: boolean;
//   timeZones: string[]}>`. One db.batch: the SELECT of the players' time
//   zones, a DELETE per child table, then `DELETE FROM drafts WHERE id = ?1
//   AND admin_user_id = ?2` last. No DELETE runs outside that batch. When the
//   last statement changes 0 rows (a parallel delete won) the answer is 404
//   not_found and no message is sent.
// - After the delete every draft API answers 404 not_found, and the draft is
//   gone from GET /api/me/drafts, GET /api/groups/:id and
//   GET /api/groups/:id/stats. Other drafts are untouched.
// - Message: buildDraftDeletedMessage(draft: MsgDraft) in
//   src/notify/messages.ts, sent in the background by a new
//   src/notify/draft-deleted-notice.ts (like registrations-notice.ts:
//   runInBackground + openGroupChannel + logSendFailure). Text «Il draft
//   **<name>** è stato eliminato.» with the draft name, else the cube name
//   (draftTitle), no link, allowed_mentions {parse: [], users: []}. Silent at
//   night like the others (A-042, silentAtNight with the players' zones). No
//   channel: no Discord call. A failing webhook (500, 404) keeps the delete
//   (204, rows gone). The webhook token is never logged nor returned.
//
// D1 and the Discord fake's message list are shared by the whole file
// (D-019): every fixture has its own tag, group and webhook.

const PREFIX = "m10t20del";
const DRAFT_NAME = "Cubo di Natale";
// cube_name written by seedDraft (helpers/draft-seed.ts).
const SEED_CUBE_NAME = "M4-T2 Test Cube";
const SUPPRESS_NOTIFICATIONS = 4096;
const MINUTE = 60_000;

// Every table that holds data of one draft (the 7 tables of AC3).
const CHILD_TABLES = [
  "deck_cards",
  "decks",
  "matches",
  "picks",
  "cube_cards",
  "draft_players",
] as const;

type TableCounts = Record<string, number>;

// ---- Fixtures -------------------------------------------------------------------

type Fixture = PoolFixture & { webhookId: string | null };

type SetupOptions = PoolSetupOptions & {
  channel?: boolean;
  name?: string | null;
  // Local hour of every player (default day).
  hour?: number;
};

// A TRI draft (helpers/pool-fixture.ts): players by seat, the admin at seat
// 1 (or without a seat), `member` = the group owner without a seat (not the
// admin), `outsider` = member of another group only. The running and done
// drafts get a decks row, a deck_cards row, an open timer and (done) the
// matches, so every child table has rows.
async function setup(
  tag: string,
  options: SetupOptions = {},
): Promise<Fixture> {
  const f = await setupPoolDraft(PREFIX, tag, TRI, options);
  const name = options.name === undefined ? DRAFT_NAME : options.name;
  await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
    .bind(name, f.draftId)
    .run();
  for (const player of f.players) {
    await setTimeZone(player, zoneWithLocalHour(options.hour ?? DAY_HOUR));
  }
  if (f.status === "running" || f.status === "done") {
    await fillChildTables(f);
  }
  const webhookId =
    options.channel === true ? await linkChannel(f.member, f.groupId) : null;
  return { ...f, webhookId };
}

async function fillChildTables(f: PoolFixture): Promise<void> {
  const player = at(f.players, 0);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', ?)",
    ).bind(f.draftId, player.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO deck_cards (draft_id, user_id, card_idx, zone) VALUES (?, ?, ?, 'main')",
    ).bind(f.draftId, player.userId, at(f.idxs, 0)),
    env.DB.prepare(
      "UPDATE draft_players SET open_pick_no = 1, opened_at = ?1, deadline_at = ?1 + 300000, last_reminder_at = ?2 WHERE draft_id = ?3 AND seat_no = 0",
    ).bind(Date.now() - 2 * MINUTE, Date.now() - 60 * MINUTE, f.draftId),
  ]);
  if (f.status === "done") {
    await ensureFixtureMatches(f);
  }
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

// Another running draft in the same group, with a row in every child table.
async function seedOtherDraft(f: PoolFixture, tag: string): Promise<string> {
  const cards = testCube(`${PREFIX}${tag}other`, 40);
  const startedAt = Date.now() - 3_600_000;
  const { draftId } = await seedDraft(env.DB, {
    groupId: f.groupId,
    adminId: f.admin.userId,
    status: "running",
    config: TRI,
    cards,
    seats: f.players.map((p) => p.userId),
    startedAt,
  });
  const first = at(cards, 0);
  const row: PickRecord = {
    seatNo: 0,
    seatPickNo: 1,
    slot: 0,
    round: 1,
    packOriginSeat: 0,
    pickNo: 1,
    cardIdx: first.cardIdx,
    createdAt: startedAt + 1000,
  };
  await insertPickRows(env.DB, draftId, [row]);
  const [home, away] = [at(f.players, 0), at(f.players, 1)];
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', ?)",
    ).bind(draftId, home.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO deck_cards (draft_id, user_id, card_idx, zone) VALUES (?, ?, ?, 'main')",
    ).bind(draftId, home.userId, first.cardIdx),
    env.DB.prepare(
      "INSERT INTO matches (id, draft_id, home_user_id, away_user_id) VALUES (?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), draftId, home.userId, away.userId),
  ]);
  return draftId;
}

// ---- D1 -----------------------------------------------------------------------------

// Rows of the draft in drafts and in every child table.
async function countRows(draftId: string): Promise<TableCounts> {
  const statements = [
    env.DB.prepare("SELECT COUNT(*) AS n FROM drafts WHERE id = ?").bind(
      draftId,
    ),
    ...CHILD_TABLES.map((table) =>
      env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE draft_id = ?`,
      ).bind(draftId),
    ),
  ];
  const results = await env.DB.batch<{ n: number }>(statements);
  const names = ["drafts", ...CHILD_TABLES];
  return Object.fromEntries(
    names.map((name, i) => [name, results[i]?.results[0]?.n ?? -1]),
  );
}

function zeroCounts(): TableCounts {
  return Object.fromEntries(
    ["drafts", ...CHILD_TABLES].map((name) => [name, 0]),
  );
}

// Deletes the draft with raw SQL, as a competing request would.
async function deleteBehindTheBack(
  db: D1Database,
  draftId: string,
): Promise<void> {
  await db.batch([
    ...CHILD_TABLES.map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE draft_id = ?`).bind(draftId),
    ),
    db.prepare("DELETE FROM drafts WHERE id = ?").bind(draftId),
  ]);
}

// ---- API -----------------------------------------------------------------------------

function deleteRequest(draftId: string, cookie?: string): Request {
  return apiRequest(draftPath(draftId), {
    method: "DELETE",
    ...(cookie === undefined ? {} : { cookie }),
  });
}

function deleteAs(
  user: TestUser,
  draftId: string,
  deps: AppDeps = {},
  testEnv: Env = env,
): Promise<Response> {
  return callApp(deleteRequest(draftId, user.cookie), deps, testEnv);
}

async function expectNoContent(res: Response, label = "delete"): Promise<void> {
  const text = await res.text();
  expect(res.status, `${label}: ${text}`).toBe(204);
  expect(text, `${label}: empty body`).toBe("");
}

async function expectNotFound(res: Response, label?: string): Promise<void> {
  await expectJsonError(res, 404, { error: "not_found" }, label);
}

// ---- AC1: who may delete, in which status ----------------------------------------------

describe("M10-T20 DELETE /api/drafts/:id: permissions", () => {
  for (const status of ["setup", "lobby", "running", "done"] as const) {
    it(`M10-T20-AC1: the admin deletes a draft in ${status}: 204 with an empty body`, async () => {
      const f = await setup(`ac1${status}`, { status });

      await expectNoContent(await deleteAs(f.admin, f.draftId), status);

      expect(await countRows(f.draftId)).toEqual(zeroCounts());
    });
  }

  it("M10-T20-AC1: an admin without a seat deletes the draft: 204", async () => {
    const f = await setup("ac1noseat", {
      status: "running",
      adminPlays: false,
    });

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    expect(await countRows(f.draftId)).toEqual(zeroCounts());
  });

  it("M10-T20-AC1: a group member who is not the admin gets 403 forbidden and nothing changes", async () => {
    const f = await setup("ac1member", { status: "running", channel: true });
    const before = await countRows(f.draftId);
    const sent = (await messagesFor(hookOf(f))).length;

    // The group owner without a seat, and a player with a seat.
    for (const user of [f.member, at(f.players, 0)]) {
      await expectJsonError(
        await deleteAs(user, f.draftId),
        403,
        { error: "forbidden" },
        user.username,
      );
    }

    expect(await countRows(f.draftId)).toEqual(before);
    expect(await newMessagesSince(hookOf(f), sent)).toEqual([]);
  });

  it("M10-T20-AC1: a non-member and an unknown id get 404 not_found and nothing changes", async () => {
    const f = await setup("ac1outsider", { status: "lobby", channel: true });
    const before = await countRows(f.draftId);
    const sent = (await messagesFor(hookOf(f))).length;

    await expectNotFound(await deleteAs(f.outsider, f.draftId), "outsider");
    await expectNotFound(
      await deleteAs(f.admin, crypto.randomUUID()),
      "unknown id",
    );

    expect(await countRows(f.draftId)).toEqual(before);
    expect(await newMessagesSince(hookOf(f), sent)).toEqual([]);
  });

  it("M10-T20-AC1: without a session the answer is 401 unauthorized and nothing changes", async () => {
    const f = await setup("ac1nocookie", { status: "running" });
    const before = await countRows(f.draftId);

    await expectJsonError(await callApp(deleteRequest(f.draftId)), 401, {
      error: "unauthorized",
    });

    expect(await countRows(f.draftId)).toEqual(before);
  });

  it("M10-T20-AC1: a second delete of the same draft gets 404 not_found and sends no second message", async () => {
    const f = await setup("ac1twice", { status: "lobby", channel: true });
    await expectNoContent(await deleteAs(f.admin, f.draftId), "first");
    const sent = (await messagesFor(hookOf(f))).length;

    await expectNotFound(await deleteAs(f.admin, f.draftId), "second");

    expect(await newMessagesSince(hookOf(f), sent)).toEqual([]);
  });
});

// ---- AC3: everything goes, in one batch -----------------------------------------------

describe("M10-T20 DELETE /api/drafts/:id: data", () => {
  it("M10-T20-AC3: every DELETE runs in one batch, one per table, drafts last; 0 rows of the draft are left in the 7 tables", async () => {
    const f = await setup("ac3batch", { status: "done" });
    const before = await countRows(f.draftId);
    for (const table of ["drafts", ...CHILD_TABLES]) {
      expect(before[table], `fixture has rows in ${table}`).toBeGreaterThan(0);
    }
    const spy = spyD1(env.DB);

    await expectNoContent(
      await deleteAs(f.admin, f.draftId, {}, { ...env, DB: spy.db }),
    );

    const deletes = spy.calls.filter((c) => /^\s*delete\b/i.test(c.sql));
    expect(
      deletes.filter((c) => c.batch === null).map((c) => c.sql),
      "no DELETE outside a batch",
    ).toEqual([]);
    const batchIds = [...new Set(deletes.map((c) => c.batch))];
    expect(batchIds, "all the DELETEs in one batch").toHaveLength(1);
    const tables = deletes.map(
      (c) =>
        /^\s*delete\s+from\s+["`[]?(\w+)["`\]]?/i.exec(c.sql)?.[1] ?? c.sql,
    );
    expect([...new Set(tables)].sort()).toEqual(
      ["drafts", ...CHILD_TABLES].sort(),
    );
    expect(tables.at(-1), "drafts is deleted last").toBe("drafts");
    expect(await countRows(f.draftId)).toEqual(zeroCounts());
  });

  it("M10-T20-AC3: another draft of the same group keeps all its rows", async () => {
    const f = await setup("ac3other", { status: "running" });
    const otherId = await seedOtherDraft(f, "ac3other");
    const before = await countRows(otherId);
    for (const table of ["drafts", ...CHILD_TABLES]) {
      expect(before[table], `other draft has rows in ${table}`).toBeGreaterThan(
        0,
      );
    }

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    expect(await countRows(otherId)).toEqual(before);
    const res = await call(f.admin, draftPath(otherId));
    expect(res.status, "the other draft still answers").toBe(200);
  });

  it("M10-T20-AC3: every table with a draft_id column is in DRAFT_CHILD_TABLES", async () => {
    // Since M10-T37 (D-095) group_invites has a draft_id too: its rows are
    // not deleted but nulled (DRAFT_NULLED_TABLES), so the invite still
    // brings people into the playgroup.
    const mod = (await import("../src/drafts/delete-store")) as {
      DRAFT_CHILD_TABLES?: unknown;
      DRAFT_NULLED_TABLES?: unknown;
    };
    expect(
      Array.isArray(mod.DRAFT_CHILD_TABLES),
      "DRAFT_CHILD_TABLES exported by src/drafts/delete-store.ts",
    ).toBe(true);
    expect(
      Array.isArray(mod.DRAFT_NULLED_TABLES),
      "DRAFT_NULLED_TABLES exported by src/drafts/delete-store.ts",
    ).toBe(true);
    const deleted = mod.DRAFT_CHILD_TABLES as string[];
    const nulled = mod.DRAFT_NULLED_TABLES as string[];
    expect(
      deleted.filter((table) => nulled.includes(table)),
      "a table is either deleted or nulled",
    ).toEqual([]);
    const { results: tables } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all<{ name: string }>();
    const withDraftId: string[] = [];
    for (const { name } of tables) {
      const { results: columns } = await env.DB.prepare(
        "SELECT name FROM pragma_table_info(?)",
      )
        .bind(name)
        .all<{ name: string }>();
      if (columns.some((column) => column.name === "draft_id")) {
        withDraftId.push(name);
      }
    }
    expect(withDraftId.length, "tables with draft_id found").toBeGreaterThan(0);
    expect([...deleted, ...nulled].sort()).toEqual(withDraftId.sort());
  });

  it("M10-T20-AC3: a delete that loses the race to a parallel delete gets 404 not_found and sends no message", async () => {
    const f = await setup("ac3race", { status: "lobby", channel: true });
    const sent = (await messagesFor(hookOf(f))).length;
    let raced = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls, real) => {
        if (!raced && sqls.some((sql) => /^\s*delete\b/i.test(sql))) {
          raced = true;
          await deleteBehindTheBack(real, f.draftId);
        }
      },
    });

    const res = await deleteAs(f.admin, f.draftId, {}, { ...env, DB: spy.db });

    expect(raced, "the delete batch ran").toBe(true);
    await expectNotFound(res);
    expect(await newMessagesSince(hookOf(f), sent)).toEqual([]);
  });

  it("M10-T20-AC3: after the delete every draft API answers 404 not_found, for the admin and for a player", async () => {
    // setup() wrote the matches of the done draft.
    const f = await setup("ac3apis", { status: "done" });
    const match = await env.DB.prepare(
      "SELECT id FROM matches WHERE draft_id = ? LIMIT 1",
    )
      .bind(f.draftId)
      .first<{ id: string }>();
    expect(match, "the fixture has a match").not.toBeNull();
    const matchId = match?.id ?? "";

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    const id = f.draftId;
    const routes: { method: string; path: string; json?: unknown }[] = [
      { method: "GET", path: draftPath(id) },
      { method: "PATCH", path: draftPath(id), json: { name: "Nuovo" } },
      { method: "DELETE", path: draftPath(id) },
      { method: "POST", path: draftPath(id, "/import"), json: {} },
      { method: "GET", path: draftPath(id, "/players") },
      { method: "POST", path: draftPath(id, "/join") },
      { method: "DELETE", path: draftPath(id, "/join") },
      // M10-T38 (D-096).
      {
        method: "POST",
        path: draftPath(id, "/players"),
        json: { userId: at(f.players, 1).userId },
      },
      {
        method: "DELETE",
        path: draftPath(
          id,
          `/players/${encodeURIComponent(at(f.players, 1).userId)}`,
        ),
      },
      { method: "POST", path: draftPath(id, "/start") },
      { method: "GET", path: draftPath(id, "/table") },
      { method: "GET", path: draftPath(id, "/pack") },
      { method: "GET", path: `${draftPath(id, "/pack")}?peek=1` },
      {
        method: "POST",
        path: draftPath(id, "/picks"),
        json: { seatPickNo: 1, cardIdxs: [at(f.idxs, 0)] },
      },
      {
        method: "POST",
        path: draftPath(id, "/autopick"),
        json: { seatPickNo: 1 },
      },
      { method: "GET", path: draftPath(id, "/pool") },
      { method: "GET", path: draftPath(id, "/pool.txt") },
      { method: "GET", path: draftPath(id, "/pools") },
      { method: "GET", path: draftPath(id, "/deck") },
      {
        method: "PUT",
        path: draftPath(id, "/deck"),
        json: { main: [], basics: {} },
      },
      { method: "GET", path: draftPath(id, "/matches") },
      { method: "GET", path: draftPath(id, "/standings") },
      { method: "GET", path: draftPath(id, "/replay") },
      {
        method: "POST",
        path: `/api/matches/${encodeURIComponent(matchId)}/result`,
        json: { gamesHome: 2, gamesAway: 0, gamesDraw: 0 },
      },
      {
        method: "POST",
        path: `/api/matches/${encodeURIComponent(matchId)}/not-played`,
      },
    ];
    for (const user of [f.admin, at(f.players, 0)]) {
      for (const route of routes) {
        await expectNotFound(
          await call(user, route.path, {
            method: route.method,
            ...("json" in route ? { json: route.json } : {}),
          }),
          `${user.username} ${route.method} ${route.path}`,
        );
      }
    }
  });

  it("M10-T20-AC3: the draft is gone from GET /api/me/drafts (home and menu) and from GET /api/groups/:id", async () => {
    const f = await setup("ac3lists", { status: "running" });
    const player = at(f.players, 0);
    const readMine = async (): Promise<string> => {
      const res = await call(player, "/api/me/drafts");
      expect(res.status).toBe(200);
      return res.text();
    };
    const readGroup = async (): Promise<string> => {
      const res = await call(
        player,
        `/api/groups/${encodeURIComponent(f.groupId)}`,
      );
      expect(res.status).toBe(200);
      return res.text();
    };
    expect(await readMine(), "listed before").toContain(f.draftId);
    expect(await readGroup(), "listed before").toContain(f.draftId);

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    expect(await readMine()).not.toContain(f.draftId);
    expect(await readGroup()).not.toContain(f.draftId);
  });

  it("M10-T20-AC3: a deleted done draft no longer counts in GET /api/groups/:id/stats", async () => {
    const f = await setup("ac3stats", { status: "done" });
    const readStats = async (): Promise<{
      text: string;
      stats: GroupStats;
    }> => {
      const res = await call(f.member, statsPath(f.groupId));
      const text = await res.text();
      expect(res.status, text).toBe(200);
      return { text, stats: JSON.parse(text) as GroupStats };
    };
    const before = await readStats();
    expect(before.stats.pickOrder.length, "counted before").toBeGreaterThan(0);
    expect(before.text, "the deck is listed before").toContain(f.draftId);

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    const after = await readStats();
    expect(after.text).not.toContain(f.draftId);
    expect(after.stats.pickOrder).toEqual([]);
    expect(after.stats.firstPicks).toEqual([]);
    expect(after.stats.colors).toEqual([]);
    expect(after.stats.mainCards).toEqual([]);
    for (const player of after.stats.players) {
      expect(player.drafts, player.username).toBe(0);
      expect(player.decks, player.username).toEqual([]);
    }
  });
});

// ---- AC4: the channel message ------------------------------------------------------------

// Answers the Execute Webhook calls of `webhookId` with `response()`.
function failWebhook(
  webhookId: string,
  response: () => Response,
): ExecuteWebhookAnswer {
  return (request) =>
    webhookIdOf({ method: request.method, url: request.url }) === webhookId
      ? Promise.resolve(response())
      : undefined;
}

describe("M10-T20 DELETE /api/drafts/:id: channel message", () => {
  it("M10-T20-AC4: the channel gets «Il draft **X** è stato eliminato.» with empty allowed_mentions, no mention and no link", async () => {
    const f = await setup("ac4text", { status: "running", channel: true });
    const sent = (await messagesFor(hookOf(f))).length;

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    const fresh = await newMessagesSince(hookOf(f), sent);
    expect(fresh, "one message").toHaveLength(1);
    const message = at(fresh, 0);
    expect(message.content).toBe(
      `Il draft **${DRAFT_NAME}** è stato eliminato.`,
    );
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    expect(mentionedIds(message.content)).toEqual([]);
    expect(message.content).not.toMatch(/https?:\/\//);
    expect(message.content).not.toContain("](");
    expect(message.flags, "not silent by day").toBe(0);
  });

  it("M10-T20-AC4: without a draft name the message names the cube", async () => {
    const f = await setup("ac4cube", {
      status: "lobby",
      channel: true,
      name: null,
    });
    const sent = (await messagesFor(hookOf(f))).length;

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    const fresh = await newMessagesSince(hookOf(f), sent);
    expect(fresh).toHaveLength(1);
    expect(at(fresh, 0).content).toBe(
      `Il draft **${SEED_CUBE_NAME}** è stato eliminato.`,
    );
  });

  it("M10-T20-AC4: the message is silent at night for the players (A-042): flags 4096", async () => {
    const f = await setup("ac4night", {
      status: "running",
      channel: true,
      hour: NIGHT_HOUR,
    });
    const sent = (await messagesFor(hookOf(f))).length;

    await expectNoContent(await deleteAs(f.admin, f.draftId));

    const fresh = await newMessagesSince(hookOf(f), sent);
    expect(fresh).toHaveLength(1);
    expect(at(fresh, 0).flags).toBe(SUPPRESS_NOTIFICATIONS);
  });

  for (const [label, response] of [
    ["500", () => new Response("upstream error", { status: 500 })],
    [
      "404 Unknown Webhook",
      () =>
        Response.json(
          { message: "Unknown Webhook", code: 10015 },
          { status: 404 },
        ),
    ],
  ] as const) {
    it(`M10-T20-AC4: a webhook answering ${label} keeps the delete: 204, rows gone, the token never logged`, async () => {
      const f = await setup(`ac4fail${label.slice(0, 3)}`, {
        status: "running",
        channel: true,
      });
      const recorder = discordRecorder(failWebhook(hookOf(f), response));

      const { result: res, logs } = await captureLogs(() =>
        deleteAs(f.admin, f.draftId, recorder.deps),
      );

      const text = await res.text();
      expect(res.status, text).toBe(204);
      expect(text).toBe("");
      expect(
        recorder
          .executeWebhookCalls()
          .filter((r) => webhookIdOf(r) === hookOf(f)).length,
        "the message was attempted",
      ).toBeGreaterThan(0);
      expect(await countRows(f.draftId)).toEqual(zeroCounts());
      for (const log of logs) {
        expect(log.text, `${log.method} log`).not.toContain(FAKE_TOKEN_PREFIX);
      }
      for (const [name, value] of res.headers) {
        expect(value, `header ${name}`).not.toContain(FAKE_TOKEN_PREFIX);
      }
    });
  }

  it("M10-T20-AC4: without a channel no Discord call is made and the delete is 204", async () => {
    const f = await setup("ac4nochannel", { status: "running" });
    const recorder = discordRecorder();

    await expectNoContent(await deleteAs(f.admin, f.draftId, recorder.deps));

    expect(recorder.executeWebhookCalls()).toEqual([]);
    expect(recorder.discordCalls()).toEqual([]);
  });
});
