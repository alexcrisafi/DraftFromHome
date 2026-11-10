import { DEFAULT_DRAFT_SETTINGS, DRAFT_CONFIG_LIMITS } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  callApi,
  loginAs,
  sessionCookieHeader,
  type ApiRequestOptions,
  type TestUser,
} from "./helpers/auth";

// Acceptance tests for M3-T2: draft creation and configuration (requirements:
// Configurazione del draft; design: API dell'app, Permessi e sicurezza;
// A-009, A-010, A-019, D-023, D-035, D-036, D-048, DEV-005).
//
// - POST /api/groups/:id/drafts (member, no body) -> 201 DraftView in
//   `setup`, with the default settings (A-019 as changed by D-048 and D-050:
//   3 packs of 15 cards, Pick 1, the admin plays). The players are the
//   joined members (D-050): config.players is null until the start and
//   drafts.players holds a placeholder, 2 (DEV-013). The caller is the
//   admin. The API limits stay the ones of A-009 + D-023 (D-048).
// - GET /api/drafts/:id (member) -> 200 DraftView.
// - PATCH /api/drafts/:id (admin), strict body. Check order: 401, 404
//   (missing draft or not a member), 403 forbidden (member, not admin), 409
//   draft_started (running or done, any body), 400 invalid_request (A-009
//   limits, types, unknown keys, `players` in any form: D-050), 400
//   invalid_request + engine code (merged config, D-023), then for status
//   "lobby": 409 cube_not_imported, 409 cube_too_small {players: 2,
//   required, available, missing} (A-047). Any 4xx leaves the row
//   unchanged.
// - cubeCheck {players, required, available, missing, enough} is for
//   max(joined, 2) players before the start (D-050); maxPlayers is how many
//   players the cube is enough for, 0..8.
// - Found cards = cube_cards rows with image_url set; cube imported =
//   drafts.cube_synced_at set (D-036). The tests seed both with SQL.
//
// D1 is isolated per file, not per test (D-019): every test uses its own
// user names, and every query is filtered by group or draft.

// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;

type ConfigField = "packsPerPlayer" | "packSize" | "picksPerPass";
const CONFIG_FIELDS: readonly ConfigField[] = [
  "packsPerPlayer",
  "packSize",
  "picksPerPass",
];

// The configurable fields (A-009 as changed by D-050).
type ConfigFields = Record<ConfigField, number>;

// config of the view: players is null until the start (D-050).
type DraftConfigView = ConfigFields & { players: number | null };

// DEV-013: drafts.players before the start.
const PLACEHOLDER_PLAYERS = 2;
// D-050: the cube check before the start is for at least 2 players.
const MIN_PLAYERS = 2;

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
  // DEV-016: the draft name chosen by the admin, null without one.
  name: string | null;
  adminUserId: string;
  adminPlays: boolean;
  status: "setup" | "lobby" | "running" | "done";
  config: DraftConfigView;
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

type DraftSummary = {
  id: string;
  // DEV-016: the draft name chosen by the admin, null without one.
  name: string | null;
  status: DraftView["status"];
  cubeName: string | null;
  adminUserId: string;
  createdAt: number;
};

type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  drafts: DraftSummary[];
};

type InviteView = { token: string; url: string; expiresAt: number };

type DraftRow = {
  id: string;
  group_id: string;
  // DEV-016: migration 0005.
  name: string | null;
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

// A group with an owner, an admin (a member who is not the owner, so the
// admin role cannot come from the group), another member and an outsider.
type Table = {
  owner: TestUser;
  admin: TestUser;
  member: TestUser;
  outsider: TestUser;
  group: GroupView;
  draft: DraftView;
};

// ---- Settings -------------------------------------------------------------

function defaultConfig(): DraftConfigView {
  return {
    players: null,
    packsPerPlayer: DEFAULT_DRAFT_SETTINGS.packsPerPlayer,
    packSize: DEFAULT_DRAFT_SETTINGS.packSize,
    picksPerPass: DEFAULT_DRAFT_SETTINGS.picksPerPass,
  };
}

function fieldsOf(config: ConfigFields): ConfigFields {
  return {
    packsPerPlayer: config.packsPerPlayer,
    packSize: config.packSize,
    picksPerPass: config.picksPerPass,
  };
}

// Found cards needed for `players` (D-050: at least 2 before the start).
function requiredCards(config: ConfigFields, players = MIN_PLAYERS): number {
  return players * config.packsPerPlayer * config.packSize;
}

function expectedCubeCheck(
  config: ConfigFields,
  available: number,
  players = MIN_PLAYERS,
): CubeCheck {
  const required = requiredCards(config, players);
  const missing = Math.max(0, required - available);
  return { players, required, available, missing, enough: missing === 0 };
}

// For how many players the found cards are enough, 0..8 (D-050).
function expectedMaxPlayers(config: ConfigFields, available: number): number {
  return Math.min(
    8,
    Math.floor(available / (config.packsPerPlayer * config.packSize)),
  );
}

// ---- API ------------------------------------------------------------------

function draftPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

function groupDraftsPath(groupId: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}/drafts`;
}

async function createGroup(owner: TestUser, name: string): Promise<GroupView> {
  const res = await callApi("/api/groups", {
    method: "POST",
    cookie: owner.cookie,
    json: { name },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as GroupView;
}

async function joinGroup(
  owner: TestUser,
  groupId: string,
  members: TestUser[],
): Promise<void> {
  const res = await callApi(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
    { method: "POST", cookie: owner.cookie },
  );
  expect(res.status).toBe(201);
  const invite = (await res.json()) as InviteView;
  for (const member of members) {
    const joined = await callApi(
      `/api/invites/${encodeURIComponent(invite.token)}/join`,
      { method: "POST", cookie: member.cookie },
    );
    expect(joined.status).toBe(200);
  }
}

function postDraft(groupId: string, cookie?: string): Promise<Response> {
  return callApi(
    groupDraftsPath(groupId),
    cookie === undefined ? { method: "POST" } : { method: "POST", cookie },
  );
}

async function createDraft(
  user: TestUser,
  groupId: string,
): Promise<DraftView> {
  const res = await postDraft(groupId, user.cookie);
  expect(res.status).toBe(201);
  return (await res.json()) as DraftView;
}

function getDraft(draftId: string, cookie?: string): Promise<Response> {
  return callApi(draftPath(draftId), cookie === undefined ? {} : { cookie });
}

function getGroup(user: TestUser, groupId: string): Promise<Response> {
  return callApi(`/api/groups/${encodeURIComponent(groupId)}`, {
    cookie: user.cookie,
  });
}

function patchDraft(
  draftId: string,
  options: Omit<ApiRequestOptions, "method">,
): Promise<Response> {
  return callApi(draftPath(draftId), { ...options, method: "PATCH" });
}

function patchAs(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return patchDraft(draftId, { cookie: user.cookie, json: body });
}

async function patchOk(
  user: TestUser,
  draftId: string,
  body: unknown,
  label?: string,
): Promise<DraftView> {
  const res = await patchAs(user, draftId, body);
  expect(res.status, label ?? JSON.stringify(body)).toBe(200);
  return (await res.json()) as DraftView;
}

// POST /join in the lobby (M4-T1).
async function joinDraft(user: TestUser, draftId: string): Promise<void> {
  const res = await callApi(`${draftPath(draftId)}/join`, {
    method: "POST",
    cookie: user.cookie,
  });
  expect(res.status, `join ${user.username}`).toBe(200);
}

async function setupTable(prefix: string): Promise<Table> {
  const owner = await loginAs(`${prefix}_owner`);
  const admin = await loginAs(`${prefix}_admin`);
  const member = await loginAs(`${prefix}_member`);
  const outsider = await loginAs(`${prefix}_outsider`);
  const created = await createGroup(owner, `${prefix} Cube`);
  await joinGroup(owner, created.id, [admin, member]);
  const draft = await createDraft(admin, created.id);
  return { owner, admin, member, outsider, group: created, draft };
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

// ---- D1 -------------------------------------------------------------------

async function draftRow(draftId: string): Promise<DraftRow | null> {
  return env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
}

async function draftRowsOfGroup(groupId: string): Promise<DraftRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM drafts WHERE group_id = ?",
  )
    .bind(groupId)
    .all<DraftRow>();
  return results;
}

function configOfRow(row: DraftRow | null): ConfigFields | null {
  if (row === null) {
    return null;
  }
  return {
    packsPerPlayer: row.packs_per_player,
    packSize: row.pack_size,
    picksPerPass: row.picks_per_pass,
  };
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

const CUBE_ID = "m3-t2-test-cube";
const CUBE_NAME = "M3-T2 Test Cube";

// Marks the cube as imported, like the end of an import (M3-T3).
async function markCubeSynced(
  draftId: string,
  syncedAt: number,
): Promise<void> {
  await env.DB.prepare(
    "UPDATE drafts SET cubecobra_id = ?, cube_name = ?, cube_synced_at = ? WHERE id = ?",
  )
    .bind(CUBE_ID, CUBE_NAME, syncedAt, draftId)
    .run();
}

// Imported cube with `found` found cards and `notFound` rows without image.
async function seedImportedCube(
  draftId: string,
  found: number,
  notFound = 0,
): Promise<number> {
  await seedCubeCards(draftId, found);
  await seedCubeCards(draftId, notFound, { from: found, found: false });
  const syncedAt = Date.now() - 60_000;
  await markCubeSynced(draftId, syncedAt);
  return syncedAt;
}

// Forces a started draft, like the start of M4-T1 would.
async function forceStatus(
  draftId: string,
  status: "lobby" | "running" | "done",
): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE drafts SET status = ?, seed = ?, started_at = ?, finished_at = ? WHERE id = ?",
  )
    .bind(
      status,
      status === "lobby" ? null : "seed-m3-t2",
      status === "lobby" ? null : now - 10_000,
      status === "done" ? now : null,
      draftId,
    )
    .run();
}

// ---- Tests ----------------------------------------------------------------

describe("M3-T2 draft creation and configuration", () => {
  it("M3-T2-AC1: a member creates a draft in setup with the default settings and is its admin", async () => {
    const owner = await loginAs("m3t2_ac1_owner");
    const admin = await loginAs("m3t2_ac1_admin");
    const group = await createGroup(owner, "AC1 Cube");
    await joinGroup(owner, group.id, [admin]);

    const before = Date.now();
    const res = await postDraft(group.id, admin.cookie);
    const after = Date.now();

    expect(res.status).toBe(201);
    const view = (await res.json()) as DraftView;
    const config = defaultConfig();
    // A-019 as changed by D-048 and D-050: 3 packs of 15 cards, Pick 1, no
    // players until the start.
    expect(view.config).toEqual({
      players: null,
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
    });
    expect(view).toEqual({
      id: expect.any(String),
      groupId: group.id,
      // DEV-017: the playgroup name for the back link.
      groupName: "AC1 Cube",
      // DEV-016: a new draft has no name.
      name: null,
      adminUserId: admin.userId,
      adminPlays: DEFAULT_DRAFT_SETTINGS.adminPlays,
      status: "setup",
      config,
      cube: { cubecobraId: null, name: null, syncedAt: null, cardCount: 0 },
      cubeCheck: expectedCubeCheck(config, 0),
      maxPlayers: 0,
      createdAt: expect.any(Number),
    });
    expect(view.id).not.toBe("");
    expectRecent(view.createdAt, before, after);

    const row = await draftRow(view.id);
    expect(row).toEqual({
      id: view.id,
      group_id: group.id,
      // DEV-016: a new draft has no name.
      name: null,
      admin_user_id: admin.userId,
      admin_plays: DEFAULT_DRAFT_SETTINGS.adminPlays ? 1 : 0,
      status: "setup",
      cubecobra_id: null,
      cube_name: null,
      cube_synced_at: null,
      players: PLACEHOLDER_PLAYERS,
      packs_per_player: config.packsPerPlayer,
      pack_size: config.packSize,
      picks_per_pass: config.picksPerPass,
      seed: null,
      created_at: view.createdAt,
      started_at: null,
      finished_at: null,
      // DEV-022: no match reminder yet.
      match_reminder_on: null,
    });

    // GET answers the same view.
    const got = await getDraft(view.id, admin.cookie);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(view);

    // The group view lists the draft.
    const groupRes = await getGroup(owner, group.id);
    expect(groupRes.status).toBe(200);
    expect(((await groupRes.json()) as GroupView).drafts).toEqual([
      {
        id: view.id,
        // DEV-016: a new draft has no name.
        name: null,
        status: "setup",
        cubeName: null,
        adminUserId: admin.userId,
        createdAt: view.createdAt,
      },
    ]);
  });

  it("M3-T2-AC1: the group view lists every draft of the group, newest first", async () => {
    const owner = await loginAs("m3t2_ac1_list_owner");
    const admin = await loginAs("m3t2_ac1_list_admin");
    const group = await createGroup(owner, "AC1 List Cube");
    await joinGroup(owner, group.id, [admin]);

    const older = await createDraft(owner, group.id);
    const newer = await createDraft(admin, group.id);
    // Same millisecond is possible: move the first draft one minute back.
    const olderCreatedAt = newer.createdAt - 60_000;
    await env.DB.prepare("UPDATE drafts SET created_at = ? WHERE id = ?")
      .bind(olderCreatedAt, older.id)
      .run();
    await markCubeSynced(older.id, olderCreatedAt + 1_000);

    const res = await getGroup(admin, group.id);
    expect(res.status).toBe(200);
    expect(((await res.json()) as GroupView).drafts).toEqual([
      {
        id: newer.id,
        // DEV-016: no name set.
        name: null,
        status: "setup",
        cubeName: null,
        adminUserId: admin.userId,
        createdAt: newer.createdAt,
      },
      {
        id: older.id,
        // DEV-016: no name set.
        name: null,
        status: "setup",
        cubeName: CUBE_NAME,
        adminUserId: owner.userId,
        createdAt: olderCreatedAt,
      },
    ]);
  });

  it("M3-T2-AC1: a non-member or a missing group gets 404 and no draft is created", async () => {
    const owner = await loginAs("m3t2_ac1_404_owner");
    const outsider = await loginAs("m3t2_ac1_404_outsider");
    const group = await createGroup(owner, "AC1 404 Cube");

    await expectJsonError(
      await postDraft(group.id, outsider.cookie),
      404,
      { error: "not_found" },
      "non-member",
    );
    await expectJsonError(
      await postDraft(crypto.randomUUID(), owner.cookie),
      404,
      { error: "not_found" },
      "missing group",
    );
    expect(await draftRowsOfGroup(group.id)).toEqual([]);
  });

  it("M3-T2-AC1: POST, GET and PATCH without a session are 401", async () => {
    const table = await setupTable("m3t2_ac1_401");
    const before = await draftRow(table.draft.id);

    const cookies: [string, string | undefined][] = [
      ["no cookie", undefined],
      ["unknown token", sessionCookieHeader(crypto.randomUUID())],
    ];
    for (const [label, cookie] of cookies) {
      await expectJsonError(
        await postDraft(table.group.id, cookie),
        401,
        { error: "unauthorized" },
        `POST ${label}`,
      );
      await expectJsonError(
        await getDraft(table.draft.id, cookie),
        401,
        { error: "unauthorized" },
        `GET ${label}`,
      );
      const body = { packSize: DRAFT_CONFIG_LIMITS.packSize.min };
      await expectJsonError(
        await patchDraft(
          table.draft.id,
          cookie === undefined ? { json: body } : { cookie, json: body },
        ),
        401,
        { error: "unauthorized" },
        `PATCH ${label}`,
      );
    }

    const rows = await draftRowsOfGroup(table.group.id);
    expect(rows).toEqual([before]);
  });

  it("M3-T2-AC1: another member reads the draft; a non-member and a missing draft get 404", async () => {
    const table = await setupTable("m3t2_ac1_get");

    for (const [label, user] of [
      ["owner", table.owner],
      ["member", table.member],
    ] as const) {
      const res = await getDraft(table.draft.id, user.cookie);
      expect(res.status, label).toBe(200);
      expect(await res.json(), label).toEqual(table.draft);
    }

    await expectJsonError(
      await getDraft(table.draft.id, table.outsider.cookie),
      404,
      { error: "not_found" },
      "non-member",
    );
    await expectJsonError(
      await getDraft(crypto.randomUUID(), table.admin.cookie),
      404,
      { error: "not_found" },
      "missing draft",
    );
  });

  it("M3-T2-AC2: the configuration limits are the ones of A-009", () => {
    // D-047: only Pick 1 and Pick 2, so picksPerPass goes from 1 to 2.
    // D-050: players is not a setting any more.
    expect(DRAFT_CONFIG_LIMITS).toEqual({
      packsPerPlayer: { min: 1, max: 5 },
      packSize: { min: 5, max: 20 },
      picksPerPass: { min: 1, max: 2 },
    });
  });

  it("M3-T2-AC2: every field is accepted at its minimum and maximum", async () => {
    const table = await setupTable("m3t2_ac2_limits");
    const { admin, draft } = table;
    let current = draft.config;

    for (const field of CONFIG_FIELDS) {
      const { min, max } = DRAFT_CONFIG_LIMITS[field];
      for (const value of [min, max]) {
        const body: Partial<ConfigFields> = { [field]: value };
        // Keep packSize an exact multiple of picksPerPass (D-023).
        if (field === "picksPerPass" && current.packSize % value !== 0) {
          body.packSize =
            value * Math.ceil(DRAFT_CONFIG_LIMITS.packSize.min / value);
        }
        if (field === "packSize" && value % current.picksPerPass !== 0) {
          body.picksPerPass = 1;
        }
        const label = JSON.stringify(body);
        const expected = { ...current, ...body };

        const view = await patchOk(admin, draft.id, body, label);
        expect(view.status, label).toBe("setup");
        expect(view.config, label).toEqual(expected);
        expect(view.cubeCheck, label).toEqual(expectedCubeCheck(expected, 0));
        expect(configOfRow(await draftRow(draft.id)), label).toEqual(
          fieldsOf(expected),
        );

        const got = await getDraft(draft.id, admin.cookie);
        expect(await got.json(), label).toEqual(view);
        current = expected;
      }
    }
  });

  it("M3-T2-AC2: adminPlays can be switched off and on", async () => {
    const { admin, draft } = await setupTable("m3t2_ac2_adminplays");

    const off = await patchOk(admin, draft.id, { adminPlays: false });
    expect(off.adminPlays).toBe(false);
    expect(off.config).toEqual(draft.config);
    expect((await draftRow(draft.id))?.admin_plays).toBe(0);

    const on = await patchOk(admin, draft.id, { adminPlays: true });
    expect(on.adminPlays).toBe(true);
    expect((await draftRow(draft.id))?.admin_plays).toBe(1);
  });

  it("M3-T2-AC2: values outside A-009, wrong types and unknown keys are 400 and change nothing", async () => {
    const { admin, draft } = await setupTable("m3t2_ac2_invalid");
    const before = await draftRow(draft.id);

    const cases: [string, ApiRequestOptions][] = [];
    for (const field of CONFIG_FIELDS) {
      const { min, max } = DRAFT_CONFIG_LIMITS[field];
      cases.push(
        [`${field} min-1`, { json: { [field]: min - 1 } }],
        [`${field} max+1`, { json: { [field]: max + 1 } }],
        [`${field} 2.5`, { json: { [field]: 2.5 } }],
        [`${field} string`, { json: { [field]: String(min) } }],
        [`${field} null`, { json: { [field]: null } }],
        [`${field} boolean`, { json: { [field]: true } }],
      );
    }
    cases.push(
      // D-047: Pick 3 is not a format, even with a packSize that is an
      // exact multiple of 3 (the draft starts with packSize 15).
      ["picksPerPass 3 (D-047)", { json: { picksPerPass: 3 } }],
      [
        "picksPerPass 3 with packSize 12 (D-047)",
        { json: { picksPerPass: 3, packSize: 12 } },
      ],
      [
        "picksPerPass 3 with packSize 18 (D-047)",
        { json: { picksPerPass: 3, packSize: 18 } },
      ],
      // D-050: players is not a setting, whatever the value.
      ["players 2", { json: { players: 2 } }],
      ["players 8", { json: { players: 8 } }],
      ["players 0", { json: { players: 0 } }],
      ["players negative", { json: { players: -4 } }],
      ['players "8"', { json: { players: "8" } }],
      ["players null", { json: { players: null } }],
      [
        "players next to a valid field",
        { json: { players: 4, packSize: DRAFT_CONFIG_LIMITS.packSize.min } },
      ],
      ["unknown key", { json: { rounds: 3 } }],
      [
        "unknown key next to a valid one",
        { json: { packSize: DRAFT_CONFIG_LIMITS.packSize.min, seed: "x" } },
      ],
      ['adminPlays "yes"', { json: { adminPlays: "yes" } }],
      ["adminPlays 1", { json: { adminPlays: 1 } }],
      ['status "running"', { json: { status: "running" } }],
      ['status "done"', { json: { status: "done" } }],
      ['status "setup"', { json: { status: "setup" } }],
      ["status null", { json: { status: null } }],
      ["not an object", { json: [DRAFT_CONFIG_LIMITS.packSize.min] }],
      ["null body", { json: null }],
      ["malformed JSON", { rawBody: '{"packSize": 5' }],
    );

    for (const [label, options] of cases) {
      const res = await patchDraft(draft.id, {
        ...options,
        cookie: admin.cookie,
      });
      await expectJsonError(res, 400, { error: "invalid_request" }, label);
      expect(await draftRow(draft.id), label).toEqual(before);
    }
  });

  it("M3-T2-AC2: packSize must be an exact multiple of picksPerPass (D-023)", async () => {
    const { admin, draft } = await setupTable("m3t2_ac2_multiple");
    await patchOk(admin, draft.id, { packSize: 15, picksPerPass: 1 });
    const before = await draftRow(draft.id);

    const notMultiple: [string, unknown][] = [
      ["picksPerPass 2 alone with packSize 15", { picksPerPass: 2 }],
      ["both in the body", { picksPerPass: 2, packSize: 15 }],
      ["picksPerPass 2 with packSize 17", { picksPerPass: 2, packSize: 17 }],
    ];
    for (const [label, body] of notMultiple) {
      await expectJsonError(
        await patchAs(admin, draft.id, body),
        400,
        { error: "invalid_request", code: "PACK_SIZE_NOT_MULTIPLE" },
        label,
      );
      expect(await draftRow(draft.id), label).toEqual(before);
    }

    const view = await patchOk(admin, draft.id, {
      picksPerPass: 2,
      packSize: 14,
    });
    expect(view.config).toEqual({
      ...draft.config,
      packSize: 14,
      picksPerPass: 2,
    });
    expect(configOfRow(await draftRow(draft.id))).toEqual(
      fieldsOf(view.config),
    );

    // The stored picksPerPass (2) is merged with a new packSize.
    const afterPickTwo = await draftRow(draft.id);
    await expectJsonError(
      await patchAs(admin, draft.id, { packSize: 15 }),
      400,
      { error: "invalid_request", code: "PACK_SIZE_NOT_MULTIPLE" },
      "packSize 15 alone with picksPerPass 2",
    );
    expect(await draftRow(draft.id)).toEqual(afterPickTwo);
    const sixteen = await patchOk(admin, draft.id, { packSize: 16 });
    expect(sixteen.config.packSize).toBe(16);
    expect(sixteen.config.picksPerPass).toBe(2);
  });

  it("M3-T2-AC2: a member who is not the admin gets 403, a non-member and a missing draft 404", async () => {
    const table = await setupTable("m3t2_ac2_perm");
    const before = await draftRow(table.draft.id);
    const body = { packSize: DRAFT_CONFIG_LIMITS.packSize.min };

    // The group owner is a member but not the admin of this draft.
    for (const [label, user] of [
      ["group owner", table.owner],
      ["member", table.member],
    ] as const) {
      await expectJsonError(
        await patchAs(user, table.draft.id, body),
        403,
        { error: "forbidden" },
        label,
      );
      // 403 comes before the body validation.
      await expectJsonError(
        await patchAs(user, table.draft.id, { packSize: 99 }),
        403,
        { error: "forbidden" },
        `${label}, invalid body`,
      );
    }
    await expectJsonError(
      await patchAs(table.outsider, table.draft.id, body),
      404,
      { error: "not_found" },
      "non-member",
    );
    await expectJsonError(
      await patchAs(table.outsider, table.draft.id, { packSize: 99 }),
      404,
      { error: "not_found" },
      "non-member, invalid body",
    );
    await expectJsonError(
      await patchAs(table.admin, crypto.randomUUID(), body),
      404,
      { error: "not_found" },
      "missing draft",
    );
    expect(await draftRow(table.draft.id)).toEqual(before);
  });

  it("M3-T2-AC3: without a cube the draft misses every required card", async () => {
    const { admin, draft } = await setupTable("m3t2_ac3_nocube");
    // D-050: before the start the check is for 2 players.
    const required = requiredCards(draft.config);
    expect(required).toBe(MIN_PLAYERS * 3 * 15);

    expect(draft.cube).toEqual({
      cubecobraId: null,
      name: null,
      syncedAt: null,
      cardCount: 0,
    });
    expect(draft.cubeCheck).toEqual({
      players: MIN_PLAYERS,
      required,
      available: 0,
      missing: required,
      enough: false,
    });
    expect(draft.maxPlayers).toBe(0);

    const got = await getDraft(draft.id, admin.cookie);
    expect(((await got.json()) as DraftView).cubeCheck).toEqual(
      draft.cubeCheck,
    );
  });

  it("M3-T2-AC3: a short cube reports how many cards are missing; not found cards do not count", async () => {
    const { admin, member, draft } = await setupTable("m3t2_ac3_short");
    const required = requiredCards(draft.config);
    const found = required - 7;
    const syncedAt = await seedImportedCube(draft.id, found, 5);

    const res = await getDraft(draft.id, member.cookie);
    expect(res.status).toBe(200);
    const view = (await res.json()) as DraftView;
    expect(view.cube).toMatchObject({
      cubecobraId: CUBE_ID,
      name: CUBE_NAME,
      syncedAt,
    });
    expect(view.cubeCheck).toEqual({
      players: MIN_PLAYERS,
      required,
      available: found,
      missing: 7,
      enough: false,
    });
    expect(view.maxPlayers).toBe(1);

    // A smaller configuration is enough for the same cube.
    const smaller = {
      packsPerPlayer: DRAFT_CONFIG_LIMITS.packsPerPlayer.min,
    };
    const patched = await patchOk(admin, draft.id, smaller);
    const smallerConfig = { ...draft.config, ...smaller };
    const smallerRequired = requiredCards(smallerConfig);
    expect(smallerRequired).toBeLessThanOrEqual(found);
    expect(patched.cubeCheck).toEqual({
      players: MIN_PLAYERS,
      required: smallerRequired,
      available: found,
      missing: 0,
      enough: true,
    });
    expect(patched.maxPlayers).toBe(expectedMaxPlayers(smallerConfig, found));

    const got = await getDraft(draft.id, admin.cookie);
    expect(((await got.json()) as DraftView).cubeCheck).toEqual(
      patched.cubeCheck,
    );
  });

  it("M3-T2-AC3: a cube with exactly the required found cards is enough", async () => {
    const { admin, draft } = await setupTable("m3t2_ac3_exact");
    const required = requiredCards(draft.config);
    await seedImportedCube(draft.id, required, 3);

    const res = await getDraft(draft.id, admin.cookie);
    expect(res.status).toBe(200);
    const view = (await res.json()) as DraftView;
    expect(view.cubeCheck).toEqual({
      players: MIN_PLAYERS,
      required,
      available: required,
      missing: 0,
      enough: true,
    });
    expect(view.maxPlayers).toBe(MIN_PLAYERS);

    // A bigger pack size is short again; back to the old size is enough.
    const packSize = draft.config.packSize + draft.config.picksPerPass;
    const more = await patchOk(admin, draft.id, { packSize });
    expect(more.cubeCheck).toEqual(
      expectedCubeCheck({ ...draft.config, packSize }, required),
    );
    expect(more.cubeCheck.enough).toBe(false);
    const back = await patchOk(admin, draft.id, {
      packSize: draft.config.packSize,
    });
    expect(back.cubeCheck).toEqual(expectedCubeCheck(draft.config, required));
    expect(back.cubeCheck.enough).toBe(true);
  });

  it("M3-T2-AC3: the check follows the joined members, at least 2 (D-050)", async () => {
    const table = await setupTable("m3t2_ac3_joined");
    const { owner, admin, member, draft } = table;
    // Enough for 2 players, 45 cards short for 3.
    const found = requiredCards(draft.config);
    await seedImportedCube(draft.id, found);
    await patchOk(admin, draft.id, { status: "lobby" });

    // One joined: still checked for 2.
    await joinDraft(admin, draft.id);
    let view = (await (
      await getDraft(draft.id, member.cookie)
    ).json()) as DraftView;
    expect(view.cubeCheck).toEqual(expectedCubeCheck(draft.config, found));

    await joinDraft(member, draft.id);
    view = (await (
      await getDraft(draft.id, member.cookie)
    ).json()) as DraftView;
    expect(view.cubeCheck).toEqual(expectedCubeCheck(draft.config, found));
    expect(view.cubeCheck.enough).toBe(true);

    // Three joined: checked for 3, 45 cards missing.
    await joinDraft(owner, draft.id);
    view = (await (await getDraft(draft.id, admin.cookie)).json()) as DraftView;
    expect(view.cubeCheck).toEqual(expectedCubeCheck(draft.config, found, 3));
    expect(view.cubeCheck.missing).toBe(45);
    expect(view.maxPlayers).toBe(MIN_PLAYERS);
  });

  it("M3-T2-AC3: only not found cards means nothing is available", async () => {
    const { admin, draft } = await setupTable("m3t2_ac3_notfound");
    const required = requiredCards(draft.config);
    await seedImportedCube(draft.id, 0, required + 10);

    const res = await getDraft(draft.id, admin.cookie);
    const view = (await res.json()) as DraftView;
    expect(view.cubeCheck).toEqual({
      players: MIN_PLAYERS,
      required,
      available: 0,
      missing: required,
      enough: false,
    });
    expect(view.maxPlayers).toBe(0);
  });

  for (const status of ["running", "done"] as const) {
    it(`M3-T2-AC4: a PATCH on a ${status} draft is 409 draft_started and changes nothing`, async () => {
      const { admin, draft } = await setupTable(`m3t2_ac4_${status}`);
      await seedImportedCube(draft.id, requiredCards(draft.config));
      await forceStatus(draft.id, status);
      const before = await draftRow(draft.id);

      const bodies: [string, ApiRequestOptions][] = [
        [
          "valid config",
          { json: { packSize: DRAFT_CONFIG_LIMITS.packSize.min } },
        ],
        ["adminPlays", { json: { adminPlays: false } }],
        ["status lobby", { json: { status: "lobby" } }],
        ["out of limits", { json: { packSize: 99 } }],
        ["players", { json: { players: 2 } }],
        ["unknown key", { json: { rounds: 3 } }],
        ["not multiple", { json: { picksPerPass: 2, packSize: 15 } }],
      ];
      for (const [label, options] of bodies) {
        const res = await patchDraft(draft.id, {
          ...options,
          cookie: admin.cookie,
        });
        await expectJsonError(res, 409, { error: "draft_started" }, label);
        expect(await draftRow(draft.id), label).toEqual(before);
      }

      // Members still read it.
      const got = await getDraft(draft.id, admin.cookie);
      expect(got.status).toBe(200);
      expect(((await got.json()) as DraftView).status).toBe(status);
    });
  }

  it("M3-T2-AC4: in lobby the configuration can still change", async () => {
    const { admin, draft } = await setupTable("m3t2_ac4_lobby");
    await seedImportedCube(draft.id, requiredCards(draft.config));
    const lobby = await patchOk(admin, draft.id, { status: "lobby" });
    expect(lobby.status).toBe("lobby");

    const packSize = DRAFT_CONFIG_LIMITS.packSize.min;
    const view = await patchOk(admin, draft.id, { packSize });
    expect(view.status).toBe("lobby");
    expect(view.config).toEqual({ ...draft.config, packSize });
    const row = await draftRow(draft.id);
    expect(row?.status).toBe("lobby");
    expect(row?.pack_size).toBe(packSize);

    // The limits still apply in lobby.
    await expectJsonError(
      await patchAs(admin, draft.id, { packSize: 99 }),
      400,
      { error: "invalid_request" },
      "out of limits in lobby",
    );
    expect(await draftRow(draft.id)).toEqual(row);
  });

  it("M3-T2-AC5: without an imported cube the lobby does not open (409 cube_not_imported)", async () => {
    const { admin, draft } = await setupTable("m3t2_ac5_nocube");
    const before = await draftRow(draft.id);

    await expectJsonError(
      await patchAs(admin, draft.id, { status: "lobby" }),
      409,
      { error: "cube_not_imported" },
      "no cube",
    );
    expect(await draftRow(draft.id)).toEqual(before);

    // Card rows without cube_synced_at are an import that did not finish.
    await seedCubeCards(draft.id, requiredCards(draft.config));
    await expectJsonError(
      await patchAs(admin, draft.id, {
        status: "lobby",
        packsPerPlayer: DRAFT_CONFIG_LIMITS.packsPerPlayer.min,
      }),
      409,
      { error: "cube_not_imported" },
      "cards but not synced",
    );
    expect(await draftRow(draft.id)).toEqual(before);
  });

  it("M3-T2-AC5: a cube too small for 2 players keeps the draft in setup (409 cube_too_small with missing)", async () => {
    const { admin, draft } = await setupTable("m3t2_ac5_small");
    const required = requiredCards(draft.config);
    const found = required - 11;
    await seedImportedCube(draft.id, found, 20);
    const before = await draftRow(draft.id);

    await expectJsonError(
      await patchAs(admin, draft.id, { status: "lobby" }),
      409,
      {
        error: "cube_too_small",
        players: MIN_PLAYERS,
        required,
        available: found,
        missing: 11,
      },
    );
    expect(await draftRow(draft.id)).toEqual(before);

    // The check uses the merged config; the config change is not saved.
    const packsPerPlayer = draft.config.packsPerPlayer + 1;
    const biggerRequired = requiredCards({ ...draft.config, packsPerPlayer });
    await expectJsonError(
      await patchAs(admin, draft.id, { status: "lobby", packsPerPlayer }),
      409,
      {
        error: "cube_too_small",
        players: MIN_PLAYERS,
        required: biggerRequired,
        available: found,
        missing: biggerRequired - found,
      },
    );
    expect(await draftRow(draft.id)).toEqual(before);
  });

  it("M3-T2-AC5: an invalid config next to status lobby is 400 and the draft stays in setup", async () => {
    const { admin, draft } = await setupTable("m3t2_ac5_invalid");
    await seedImportedCube(draft.id, requiredCards(draft.config) * 2);
    await patchOk(admin, draft.id, { packSize: 15, picksPerPass: 1 });
    const before = await draftRow(draft.id);

    await expectJsonError(
      await patchAs(admin, draft.id, { status: "lobby", picksPerPass: 2 }),
      400,
      { error: "invalid_request", code: "PACK_SIZE_NOT_MULTIPLE" },
      "not multiple",
    );
    expect(await draftRow(draft.id)).toEqual(before);

    await expectJsonError(
      await patchAs(admin, draft.id, {
        status: "lobby",
        packSize: DRAFT_CONFIG_LIMITS.packSize.max + 1,
      }),
      400,
      { error: "invalid_request" },
      "out of limits",
    );
    expect(await draftRow(draft.id)).toEqual(before);

    // D-050: players is not a setting.
    await expectJsonError(
      await patchAs(admin, draft.id, { status: "lobby", players: 2 }),
      400,
      { error: "invalid_request" },
      "players",
    );
    expect(await draftRow(draft.id)).toEqual(before);
  });

  it("M3-T2-AC5: with an imported cube that is enough the admin opens the lobby", async () => {
    const table = await setupTable("m3t2_ac5_open");
    const { admin, member, outsider, draft } = table;
    await seedImportedCube(draft.id, requiredCards(draft.config), 4);
    const before = await draftRow(draft.id);

    // Only the admin opens the lobby.
    await expectJsonError(
      await patchAs(member, draft.id, { status: "lobby" }),
      403,
      { error: "forbidden" },
      "member",
    );
    await expectJsonError(
      await patchAs(table.owner, draft.id, { status: "lobby" }),
      403,
      { error: "forbidden" },
      "group owner",
    );
    await expectJsonError(
      await patchAs(outsider, draft.id, { status: "lobby" }),
      404,
      { error: "not_found" },
      "non-member",
    );
    expect(await draftRow(draft.id)).toEqual(before);

    const view = await patchOk(admin, draft.id, { status: "lobby" });
    expect(view.status).toBe("lobby");
    expect(view.config).toEqual(draft.config);
    expect(view.cubeCheck.enough).toBe(true);
    expect(await draftRow(draft.id)).toEqual({ ...before, status: "lobby" });

    // Idempotent.
    const again = await patchOk(admin, draft.id, { status: "lobby" });
    expect(again).toEqual(view);
    expect((await draftRow(draft.id))?.status).toBe("lobby");

    const groupRes = await getGroup(member, table.group.id);
    expect(((await groupRes.json()) as GroupView).drafts).toEqual([
      {
        id: draft.id,
        // DEV-016: no name set.
        name: null,
        status: "lobby",
        cubeName: CUBE_NAME,
        adminUserId: admin.userId,
        createdAt: draft.createdAt,
      },
    ]);
  });

  it("M3-T2-AC5: a config change in the same body can make the cube enough", async () => {
    const { admin, draft } = await setupTable("m3t2_ac5_merge");
    const smaller = {
      packsPerPlayer: DRAFT_CONFIG_LIMITS.packsPerPlayer.min,
    };
    const smallerConfig = { ...draft.config, ...smaller };
    const found = requiredCards(smallerConfig);
    expect(found).toBeLessThan(requiredCards(draft.config));
    await seedImportedCube(draft.id, found);

    const view = await patchOk(admin, draft.id, {
      ...smaller,
      status: "lobby",
    });
    expect(view.status).toBe("lobby");
    expect(view.config).toEqual(smallerConfig);
    expect(view.cubeCheck).toEqual(expectedCubeCheck(smallerConfig, found));
    expect(configOfRow(await draftRow(draft.id))).toEqual(
      fieldsOf(smallerConfig),
    );
  });
});
