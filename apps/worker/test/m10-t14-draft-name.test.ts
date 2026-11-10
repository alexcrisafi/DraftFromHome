import type { DraftConfig } from "@mtg-draft/engine";
import { buildCubeJson, FIXTURE_CUBE_ID } from "@mtg-draft/fakes";
import { parseCubeJson, type CompactCard } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type TestUser,
} from "./helpers/auth";
import { spyD1, type SqlCall } from "./helpers/d1-spy";
import {
  discordRecorder,
  linkChannel,
  messagesFor,
  newMessagesSince,
} from "./helpers/discord-channel";
import {
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
} from "./helpers/draft-seed";

// Acceptance tests for M10-T14, worker side: the draft name (D-064, A-064,
// DEV-016; design: Modello dati, API dell'app).
//
// Contract:
// - Migration 0005_drafts_name adds drafts.name TEXT, NULL allowed, no
//   default. Drafts written before it (or without the column, like
//   helpers/draft-seed.ts) have name NULL.
// - POST /api/groups/:id/drafts, with no body as today, creates the draft
//   with name null. GET and PATCH /api/drafts/:id answer the DraftView with
//   one more top-level field, `name` (string | null).
// - PATCH /api/drafts/:id accepts `name` in the same strict schema: a string
//   or null. The server trims it and turns every run of whitespace inside
//   into one space; at most 60 characters after that. "", whitespace only
//   and null remove the name (stored as NULL). More than 60 characters, a
//   wrong type or an unknown key: 400 {error: "invalid_request"} and nothing
//   changes, also for the other fields of the same body.
// - Check order as today: 404 not_found (missing draft, non-member), 403
//   forbidden (member, not admin), 409 draft_started (running, done), then
//   the body. Only the admin, in setup and in lobby, also while the cube
//   import is pending. A PATCH with only the name in the lobby sends no
//   Discord message.
// - GET /api/me/drafts items and the `drafts` of GET /api/groups/:id carry
//   `name` too. The rows read do not change (M10-T1-AC5): same statements,
//   same rows_read with and without names.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names and its own group.

const MAX_NAME_LENGTH = 60;
const SEED_CUBE_NAME = "M4-T2 Test Cube"; // cube_name written by seedDraft

/** 2 players, 1 pack of 5, pick 1: 10 cards. */
const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

type WithName = { name?: unknown } & Record<string, unknown>;

type DraftRow = Record<string, unknown> & { name?: unknown };

// ---- API ---------------------------------------------------------------------

function draftPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

async function jsonOf(
  res: Response,
  status: number,
  what: string,
): Promise<WithName> {
  const text = await res.text();
  expect(res.status, `${what}: ${text}`).toBe(status);
  return JSON.parse(text) as WithName;
}

function patch(
  user: TestUser,
  draftId: string,
  json: unknown,
): Promise<Response> {
  return callApi(draftPath(draftId), {
    method: "PATCH",
    cookie: user.cookie,
    json,
  });
}

async function patchOk(
  user: TestUser,
  draftId: string,
  json: unknown,
): Promise<WithName> {
  return jsonOf(
    await patch(user, draftId, json),
    200,
    `PATCH ${JSON.stringify(json)}`,
  );
}

async function getView(user: TestUser, draftId: string): Promise<WithName> {
  return jsonOf(
    await callApi(draftPath(draftId), { cookie: user.cookie }),
    200,
    "GET draft",
  );
}

async function postDraft(user: TestUser, groupId: string): Promise<WithName> {
  return jsonOf(
    await callApi(`/api/groups/${encodeURIComponent(groupId)}/drafts`, {
      method: "POST",
      cookie: user.cookie,
    }),
    201,
    "POST draft",
  );
}

async function expectError(
  res: Response,
  status: number,
  body: Record<string, unknown>,
  what: string,
): Promise<void> {
  const text = await res.text();
  expect(res.status, `${what}: ${text}`).toBe(status);
  expect(JSON.parse(text), what).toEqual(body);
}

// ---- D1 ------------------------------------------------------------------------

async function draftRow(draftId: string): Promise<DraftRow> {
  const row = await env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
  if (row === null) {
    throw new Error(`draft ${draftId} missing`);
  }
  return row;
}

async function storedName(draftId: string): Promise<unknown> {
  const row = await draftRow(draftId);
  expect(row, "drafts.name exists").toHaveProperty("name");
  return row.name;
}

// ---- Fixtures --------------------------------------------------------------------

type Table = {
  admin: TestUser;
  member: TestUser;
  outsider: TestUser;
  groupId: string;
};

async function seedTable(tag: string): Promise<Table> {
  const admin = await loginAs(`m10t14_${tag}_admin`);
  const member = await loginAs(`m10t14_${tag}_member`);
  const outsider = await loginAs(`m10t14_${tag}_out`);
  const groupId = await insertGroup(env.DB, `M10-T14 ${tag}`, admin.userId, [
    member.userId,
  ]);
  return { admin, member, outsider, groupId };
}

// A draft in setup created through the API by the table's admin.
async function setupDraft(t: Table): Promise<string> {
  const created = await postDraft(t.admin, t.groupId);
  if (typeof created.id !== "string") {
    throw new Error("POST draft: no id");
  }
  return created.id;
}

// A draft written with SQL, like the drafts written before migration 0005.
async function seededDraft(
  t: Table,
  status: DraftStatus,
  tag: string,
): Promise<string> {
  const started = status === "running" || status === "done";
  const { draftId } = await seedDraft(env.DB, {
    groupId: t.groupId,
    adminId: t.admin.userId,
    status,
    config: DUO,
    cards: testCube(tag, 14),
    seats: started ? [t.admin.userId, t.member.userId] : [],
  });
  return draftId;
}

function fixtureCards(count: number): {
  name: string;
  cards: CompactCard[];
} {
  const parsed = parseCubeJson(JSON.parse(JSON.stringify(buildCubeJson())));
  if (!parsed.ok) {
    throw new Error(`fixture cube: ${JSON.stringify(parsed.error)}`);
  }
  return { name: parsed.value.name, cards: parsed.value.cards.slice(0, count) };
}

// ---- AC1 -------------------------------------------------------------------------

type ColumnInfo = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
};

describe("M10-T14 migration 0005", () => {
  it("M10-T14-AC1: drafts.name is TEXT, nullable, without default; 0005_drafts_name is the last migration", async () => {
    const { results } = await env.DB.prepare(
      "SELECT * FROM pragma_table_info('drafts')",
    ).all<ColumnInfo>();
    const column = results.find((row) => row.name === "name");
    expect(column, "drafts.name").toBeDefined();
    expect(column?.type.toUpperCase()).toBe("TEXT");
    expect(column?.notnull).toBe(0);
    expect(column?.dflt_value).toBeNull();

    const names = env.TEST_MIGRATIONS.map((m) => m.name);
    // DEV-015 (M10-T9, D-059): 0006 comes after 0005, so 0005 is no longer
    // the last migration; it stays the one right after 0004.
    expect(names[names.indexOf("0004_draft_players_user_idx.sql") + 1]).toBe(
      "0005_drafts_name.sql",
    );
    const { results: applied } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();
    expect(applied.map((row) => row.name)).toEqual(names);
  });

  it("M10-T14-AC1: a draft written without the column has name null and still shows its cube name", async () => {
    const t = await seedTable("ac1old");
    for (const status of ["setup", "lobby", "running", "done"] as const) {
      const draftId = await seededDraft(t, status, `m10t14ac1${status}`);
      expect(await storedName(draftId), status).toBeNull();
      const view = await getView(t.member, draftId);
      expect(view, status).toHaveProperty("name", null);
      expect((view.cube as { name: unknown }).name, status).toBe(
        SEED_CUBE_NAME,
      );
    }
  });
});

// ---- AC2 -------------------------------------------------------------------------

describe("M10-T14 name in the draft view", () => {
  it("M10-T14-AC2: POST with no body creates the draft with name null; GET and PATCH answer name", async () => {
    const t = await seedTable("ac2");
    const created = await postDraft(t.admin, t.groupId);
    expect(created).toHaveProperty("name", null);
    const draftId = created.id as string;
    expect(await storedName(draftId)).toBeNull();

    for (const user of [t.admin, t.member]) {
      expect(await getView(user, draftId), user.username).toHaveProperty(
        "name",
        null,
      );
    }
    // A PATCH without the name answers it too, unchanged.
    const patched = await patchOk(t.admin, draftId, { packSize: 14 });
    expect(patched).toHaveProperty("name", null);

    const named = await patchOk(t.admin, draftId, { name: "Draft del lunedì" });
    expect(named).toHaveProperty("name", "Draft del lunedì");
    expect(await getView(t.member, draftId)).toHaveProperty(
      "name",
      "Draft del lunedì",
    );
    // The rest of the view is still there.
    expect(named.id).toBe(draftId);
    expect(named.groupId).toBe(t.groupId);
    expect((named.config as { packSize: unknown }).packSize).toBe(14);
  });
});

// ---- AC3 -------------------------------------------------------------------------

describe("M10-T14 PATCH name: normalisation and validation", () => {
  it("M10-T14-AC3: the name is trimmed and inner whitespace becomes one space", async () => {
    const t = await seedTable("ac3norm");
    const draftId = await setupDraft(t);
    const view = await patchOk(t.admin, draftId, {
      name: "  Draft   del\tlunedì \n",
    });
    expect(view).toHaveProperty("name", "Draft del lunedì");
    expect(await storedName(draftId)).toBe("Draft del lunedì");
    expect(await getView(t.admin, draftId)).toHaveProperty(
      "name",
      "Draft del lunedì",
    );
  });

  it("M10-T14-AC3: 60 characters pass, also with spaces at the edges", async () => {
    const t = await seedTable("ac3max");
    const draftId = await setupDraft(t);
    const sixty = `Cubo è ${"x".repeat(MAX_NAME_LENGTH - 7)}`;
    expect(sixty).toHaveLength(MAX_NAME_LENGTH);

    expect(await patchOk(t.admin, draftId, { name: sixty })).toHaveProperty(
      "name",
      sixty,
    );
    expect(await storedName(draftId)).toBe(sixty);

    const other = `${"y".repeat(MAX_NAME_LENGTH - 1)}z`;
    expect(
      await patchOk(t.admin, draftId, { name: `   ${other}\t ` }),
    ).toHaveProperty("name", other);
    expect(await storedName(draftId)).toBe(other);
  });

  it('M10-T14-AC3: "", whitespace only and null remove the name', async () => {
    const t = await seedTable("ac3clear");
    const draftId = await setupDraft(t);
    for (const value of ["", "   ", " \t\n ", null]) {
      await patchOk(t.admin, draftId, { name: "Da togliere" });
      expect(await storedName(draftId)).toBe("Da togliere");
      const view = await patchOk(t.admin, draftId, { name: value });
      expect(view, JSON.stringify(value)).toHaveProperty("name", null);
      expect(await storedName(draftId), JSON.stringify(value)).toBeNull();
      expect(await getView(t.member, draftId)).toHaveProperty("name", null);
    }
  });

  it("M10-T14-AC3: more than 60 characters or a wrong type is 400 invalid_request and nothing changes", async () => {
    const t = await seedTable("ac3bad");
    const draftId = await setupDraft(t);
    await patchOk(t.admin, draftId, { name: "Nome valido" });
    const before = await draftRow(draftId);
    expect(before.name).toBe("Nome valido");

    const tooLong = "x".repeat(MAX_NAME_LENGTH + 1);
    const bodies: [string, unknown][] = [
      ["61 characters", { name: tooLong }],
      ["61 characters inside edge spaces", { name: `  ${tooLong}  ` }],
      ["number", { name: 123 }],
      ["boolean", { name: true }],
      ["object", { name: {} }],
      ["array", { name: [] }],
    ];
    for (const [what, json] of bodies) {
      await expectError(
        await patch(t.admin, draftId, json),
        400,
        { error: "invalid_request" },
        what,
      );
      expect(await draftRow(draftId), what).toEqual(before);
    }
  });

  it("M10-T14-AC3: the schema stays strict: an unknown key or an invalid field next to the name is 400 and the name is not saved", async () => {
    const t = await seedTable("ac3strict");
    const draftId = await setupDraft(t);
    const before = await draftRow(draftId);
    expect(before.name).toBeNull();

    const bodies: [string, unknown, Record<string, unknown>][] = [
      [
        "unknown key",
        { name: "Nuovo nome", foo: 1 },
        { error: "invalid_request" },
      ],
      [
        "packSize out of limits",
        { name: "Nuovo nome", packSize: 4 },
        { error: "invalid_request" },
      ],
      [
        "packSize not a multiple of the picks",
        { name: "Nuovo nome", packSize: 15, picksPerPass: 2 },
        { error: "invalid_request", code: "PACK_SIZE_NOT_MULTIPLE" },
      ],
      [
        "players is not a setting",
        { name: "Nuovo nome", players: 2 },
        { error: "invalid_request" },
      ],
    ];
    for (const [what, json, error] of bodies) {
      await expectError(await patch(t.admin, draftId, json), 400, error, what);
      expect(await draftRow(draftId), what).toEqual(before);
    }
    expect(await getView(t.admin, draftId)).toHaveProperty("name", null);
  });
});

// ---- AC4 -------------------------------------------------------------------------

describe("M10-T14 PATCH name: who and when", () => {
  it("M10-T14-AC4: the admin sets the name in setup and in the lobby", async () => {
    const t = await seedTable("ac4ok");
    const setup = await setupDraft(t);
    expect(
      await patchOk(t.admin, setup, { name: "Draft in setup" }),
    ).toHaveProperty("name", "Draft in setup");
    expect(await storedName(setup)).toBe("Draft in setup");

    const lobby = await seededDraft(t, "lobby", "m10t14ac4lobby");
    const view = await patchOk(t.admin, lobby, { name: "Draft in lobby" });
    expect(view).toHaveProperty("name", "Draft in lobby");
    expect(view.status).toBe("lobby");
    expect(await storedName(lobby)).toBe("Draft in lobby");
    // The other fields of the row do not change.
    const row = await draftRow(lobby);
    expect(row.status).toBe("lobby");
    expect(row.cube_name).toBe(SEED_CUBE_NAME);
  });

  it("M10-T14-AC4: the admin sets the name while the cube import is pending, and the import keeps it", async () => {
    const t = await seedTable("ac4import");
    const draftId = await setupDraft(t);
    const cube = fixtureCards(80);
    const importPath = `${draftPath(draftId)}/import`;

    // A name before the import: the first import call does not remove it.
    await patchOk(t.admin, draftId, { name: "Prima dell'import" });
    const start = await jsonOf(
      await callApi(importPath, {
        method: "POST",
        cookie: t.admin.cookie,
        json: {
          cubecobraId: FIXTURE_CUBE_ID,
          cubeName: cube.name,
          cards: cube.cards,
        },
      }),
      200,
      "import start",
    );
    expect(start.status).toBe("pending");
    expect(await storedName(draftId)).toBe("Prima dell'import");

    // During the import.
    const during = await patchOk(t.admin, draftId, {
      name: "Durante l'import",
    });
    expect(during).toHaveProperty("name", "Durante l'import");
    expect((during.cube as { syncedAt: unknown }).syncedAt).toBeNull();

    // The import goes on to the end and keeps the name.
    for (let call = 0; ; call += 1) {
      expect(call, "import calls").toBeLessThan(10);
      const next = await jsonOf(
        await callApi(importPath, {
          method: "POST",
          cookie: t.admin.cookie,
          json: {},
        }),
        200,
        "import next",
      );
      if (next.status === "done") {
        break;
      }
    }
    const view = await getView(t.admin, draftId);
    expect(view).toHaveProperty("name", "Durante l'import");
    expect((view.cube as { name: unknown }).name).toBe(cube.name);
    expect(await storedName(draftId)).toBe("Durante l'import");
  });

  it("M10-T14-AC4: a member gets 403, a non-member or a missing draft 404; nothing changes", async () => {
    const t = await seedTable("ac4who");
    for (const status of ["setup", "lobby"] as const) {
      const draftId =
        status === "setup"
          ? await setupDraft(t)
          : await seededDraft(t, "lobby", "m10t14ac4who");
      await patchOk(t.admin, draftId, { name: "Nome dell'admin" });
      const before = await draftRow(draftId);

      await expectError(
        await patch(t.member, draftId, { name: "Nome del membro" }),
        403,
        { error: "forbidden" },
        `${status}: member`,
      );
      expect(await draftRow(draftId), `${status}: member`).toEqual(before);

      await expectError(
        await patch(t.outsider, draftId, { name: "Nome di fuori" }),
        404,
        { error: "not_found" },
        `${status}: non-member`,
      );
      expect(await draftRow(draftId), `${status}: non-member`).toEqual(before);

      // A member clearing the name is refused too.
      await expectError(
        await patch(t.member, draftId, { name: null }),
        403,
        { error: "forbidden" },
        `${status}: member null`,
      );
      expect(await draftRow(draftId), `${status}: member null`).toEqual(before);
    }
    await expectError(
      await patch(t.admin, crypto.randomUUID(), { name: "Nessun draft" }),
      404,
      { error: "not_found" },
      "missing draft",
    );
  });

  it("M10-T14-AC4: after the start the answer is 409 draft_started and nothing changes", async () => {
    const t = await seedTable("ac4started");
    for (const status of ["running", "done"] as const) {
      const draftId = await seededDraft(t, status, `m10t14ac4${status}`);
      const before = await draftRow(draftId);
      for (const json of [
        { name: "Troppo tardi" },
        { name: null },
        { name: "" },
      ]) {
        await expectError(
          await patch(t.admin, draftId, json),
          409,
          { error: "draft_started" },
          `${status} ${JSON.stringify(json)}`,
        );
        expect(await draftRow(draftId), status).toEqual(before);
      }
      // The member still gets 403 and the non-member 404 (check order).
      await expectError(
        await patch(t.member, draftId, { name: "Troppo tardi" }),
        403,
        { error: "forbidden" },
        `${status}: member`,
      );
      await expectError(
        await patch(t.outsider, draftId, { name: "Troppo tardi" }),
        404,
        { error: "not_found" },
        `${status}: non-member`,
      );
      expect(await draftRow(draftId), status).toEqual(before);
      expect(await getView(t.member, draftId), status).toHaveProperty(
        "name",
        null,
      );
    }
  });

  it("M10-T14-AC4: a PATCH with only the name in the lobby sends no Discord message", async () => {
    const t = await seedTable("ac4quiet");
    const webhookId = await linkChannel(t.admin, t.groupId);
    const draftId = await seededDraft(t, "lobby", "m10t14ac4quiet");
    const before = (await messagesFor(webhookId)).length;
    const recorder = discordRecorder();

    for (const name of ["Draft del lunedì", "Draft del martedì", null]) {
      const res = await callApp(
        apiRequest(draftPath(draftId), {
          method: "PATCH",
          cookie: t.admin.cookie,
          json: { name },
        }),
        recorder.deps,
      );
      const body = await jsonOf(res, 200, `PATCH name ${String(name)}`);
      expect(body).toHaveProperty("name", name);
    }
    expect(recorder.discordCalls()).toEqual([]);
    expect(await newMessagesSince(webhookId, before)).toEqual([]);
  });
});

// ---- AC5 -------------------------------------------------------------------------

type Cost = {
  // SQL of the statements of the endpoint, in call order, without the
  // session statements every /api request runs.
  sqls: string[];
  // How the statements were grouped: the index of their batch, or null.
  batches: (number | null)[];
  // rows_read of the same statements with the same parameters.
  rowsRead: number;
};

function isRead(sql: string): boolean {
  return /^\s*(select|with)\b/i.test(sql);
}

// Runs GET `path` through spyD1 and measures it: which statements, and how
// many rows they read (each statement run again with its parameters).
async function readCost(user: TestUser, path: string): Promise<Cost> {
  const baseline = spyD1(env.DB);
  await callApp(
    apiRequest("/api/me", { cookie: user.cookie }),
    {},
    { ...env, DB: baseline.db },
  );
  const sessionSqls = new Set(baseline.calls.map((c) => c.sql));
  const spy = spyD1(env.DB);
  const res = await callApp(
    apiRequest(path, { cookie: user.cookie }),
    {},
    { ...env, DB: spy.db },
  );
  expect(res.status, `GET ${path}`).toBe(200);
  const own: SqlCall[] = spy.calls.filter(
    (c) => c.batch !== null || !sessionSqls.has(c.sql),
  );
  let rowsRead = 0;
  for (const call of own) {
    if (!isRead(call.sql)) {
      continue;
    }
    const result = await env.DB.prepare(call.sql)
      .bind(...call.params)
      .all();
    rowsRead += result.meta.rows_read;
  }
  return {
    sqls: own.map((c) => c.sql),
    batches: own.map((c) => c.batch),
    rowsRead,
  };
}

type Listed = { id: string; name?: unknown; cubeName?: unknown };

async function listOf(user: TestUser, path: string): Promise<Listed[]> {
  const res = await callApi(path, { cookie: user.cookie });
  const text = await res.text();
  expect(res.status, `GET ${path}: ${text}`).toBe(200);
  const body = JSON.parse(text) as unknown;
  if (Array.isArray(body)) {
    return body as Listed[];
  }
  return (body as { drafts: Listed[] }).drafts;
}

function itemOf(list: readonly Listed[], draftId: string): Listed {
  const item = list.find((d) => d.id === draftId);
  if (item === undefined) {
    throw new Error(`draft ${draftId} not listed`);
  }
  return item;
}

describe("M10-T14 name in the lists", () => {
  it("M10-T14-AC5: GET /api/me/drafts and the drafts of GET /api/groups/:id give name, null without one", async () => {
    const t = await seedTable("ac5lists");
    // The member joined the lobby and sits in the running draft: both are
    // in their home.
    const { draftId: lobby } = await seedDraft(env.DB, {
      groupId: t.groupId,
      adminId: t.admin.userId,
      status: "lobby",
      config: DUO,
      cards: testCube("m10t14ac5lobby", 14),
      seats: [t.admin.userId, t.member.userId],
    });
    const running = await seededDraft(t, "running", "m10t14ac5run");
    const setup = await setupDraft(t);

    const homePath = "/api/me/drafts";
    const groupPath = `/api/groups/${encodeURIComponent(t.groupId)}`;
    for (const draftId of [lobby, running]) {
      const item = itemOf(await listOf(t.member, homePath), draftId);
      expect(item, `home ${draftId}`).toHaveProperty("name", null);
      expect(item.cubeName).toBe(SEED_CUBE_NAME);
    }
    for (const draftId of [lobby, running, setup]) {
      expect(
        itemOf(await listOf(t.member, groupPath), draftId),
        `group ${draftId}`,
      ).toHaveProperty("name", null);
    }

    await patchOk(t.admin, lobby, { name: "  Draft   della lobby " });
    await patchOk(t.admin, setup, { name: "Draft in preparazione" });
    // A started draft cannot be renamed: its name was given before the start.
    await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
      .bind("Draft in corso", running)
      .run();

    const home = await listOf(t.member, homePath);
    expect(itemOf(home, lobby)).toHaveProperty("name", "Draft della lobby");
    expect(itemOf(home, running)).toHaveProperty("name", "Draft in corso");
    // The cube name is still there.
    expect(itemOf(home, lobby).cubeName).toBe(SEED_CUBE_NAME);

    const group = await listOf(t.member, groupPath);
    expect(itemOf(group, lobby)).toHaveProperty("name", "Draft della lobby");
    expect(itemOf(group, running)).toHaveProperty("name", "Draft in corso");
    expect(itemOf(group, setup)).toHaveProperty(
      "name",
      "Draft in preparazione",
    );
    expect(itemOf(group, setup).cubeName).toBeNull();
  });

  it("M10-T14-AC5: the rows read do not change: same statements and same rows_read with and without names", async () => {
    const t = await seedTable("ac5cost");
    const { draftId: lobby } = await seedDraft(env.DB, {
      groupId: t.groupId,
      adminId: t.admin.userId,
      status: "lobby",
      config: DUO,
      cards: testCube("m10t14ac5costlobby", 14),
      seats: [t.admin.userId, t.member.userId],
    });
    const running = await seededDraft(t, "running", "m10t14ac5costrun");
    const done = await seededDraft(t, "done", "m10t14ac5costdone");
    const homePath = "/api/me/drafts";
    const groupPath = `/api/groups/${encodeURIComponent(t.groupId)}`;

    const homeBefore = await readCost(t.member, homePath);
    const groupBefore = await readCost(t.member, groupPath);
    // GET /api/me/drafts stays one batch (M10-T1-AC5).
    expect(homeBefore.batches.every((b) => b === 0)).toBe(true);
    expect(homeBefore.sqls.length).toBeGreaterThan(0);

    await patchOk(t.admin, lobby, { name: "Draft della lobby" });
    for (const [draftId, name] of [
      [running, "Draft in corso"],
      [done, "Draft finito"],
    ] as const) {
      await env.DB.prepare("UPDATE drafts SET name = ? WHERE id = ?")
        .bind(name, draftId)
        .run();
    }
    const home = await listOf(t.member, homePath);
    expect(itemOf(home, lobby)).toHaveProperty("name", "Draft della lobby");
    expect(itemOf(home, running)).toHaveProperty("name", "Draft in corso");
    const group = await listOf(t.member, groupPath);
    expect(itemOf(group, done)).toHaveProperty("name", "Draft finito");

    const homeAfter = await readCost(t.member, homePath);
    const groupAfter = await readCost(t.member, groupPath);
    expect(homeAfter).toStrictEqual(homeBefore);
    expect(groupAfter).toStrictEqual(groupBefore);
  });
});
