import {
  FIXTURE_CUBE_ID,
  NOT_FOUND_SCRYFALL_ID,
  buildCubeJson,
  fakeExternalFetch,
} from "@mtg-draft/fakes";
import { parseCubeJson, type CompactCard } from "@mtg-draft/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import type { ExternalFetch } from "../src/externals";
import {
  apiRequest,
  callApi,
  callApp,
  loginAs,
  type TestUser,
} from "./helpers/auth";
import { insertCubeCards, testCube } from "./helpers/draft-seed";

// Acceptance tests for M10-T9-AC2 (part a; D-059, A-057, DEV-015):
// migration 0006 adds cube_cards.elo (REAL, NULL allowed) without touching
// the data. The import saves `elo` from the first call and the next calls
// do not change it. Cards imported before have elo NULL.
//
// DEV-015: the same migration 0006 also adds draft_players.open_pick_no and
// opened_at and a partial index on the open timers (used by part b and c).
//
// External calls go to the in-process fakes (D-020). D1 is isolated per
// file, not per test (D-019): every test uses its own user names.

const MIGRATION_PREFIX = "0006_";
const MAX_IMPORT_CALLS = 20;
const BATCH_SIZE = 75;

type Elo = number | null;

type ColumnInfo = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
};

type Migration = { name: string; queries: string[] };

// ---- Fixture cube with elo --------------------------------------------------

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The compact list the browser sends, with `elo` from details.elo or null.
// Built here from the fixture, so these tests do not depend on the parser
// of M10-T9-AC1.
function fixtureCards(): CompactCard[] {
  const json = JSON.parse(JSON.stringify(buildCubeJson())) as Json;
  const parsed = parseCubeJson(json);
  if (!parsed.ok) {
    throw new Error(`fixture cube: ${JSON.stringify(parsed.error)}`);
  }
  const cards = isRecord(json.cards) ? json.cards.mainboard : undefined;
  if (!Array.isArray(cards)) {
    throw new Error("fixture: no mainboard");
  }
  return parsed.value.cards.map((card, i) => {
    const entry: unknown = cards[i];
    const details = isRecord(entry) ? entry.details : undefined;
    const elo = isRecord(details) ? details.elo : undefined;
    return { ...card, elo: typeof elo === "number" ? elo : null };
  });
}

const CUBE_CARDS = fixtureCards();

function eloOf(card: CompactCard): Elo {
  const elo = (card as CompactCard & { elo?: unknown }).elo;
  return typeof elo === "number" ? elo : null;
}

// ---- API ----------------------------------------------------------------------

const deps: AppDeps = {
  externalFetch: (): ExternalFetch => (input, init) =>
    fakeExternalFetch(new Request(input, init)),
};

async function setupDraft(prefix: string): Promise<{
  admin: TestUser;
  draftId: string;
}> {
  const admin = await loginAs(`${prefix}_admin`);
  const group = await callApi("/api/groups", {
    method: "POST",
    cookie: admin.cookie,
    json: { name: `${prefix} Group` },
  });
  expect(group.status).toBe(201);
  const { id: groupId } = (await group.json()) as { id: string };
  const draft = await callApi(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
    { method: "POST", cookie: admin.cookie },
  );
  expect(draft.status).toBe(201);
  const { id: draftId } = (await draft.json()) as { id: string };
  return { admin, draftId };
}

async function importCall(
  admin: TestUser,
  draftId: string,
  body: unknown,
): Promise<{ status: string }> {
  const res = await callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(draftId)}/import`, {
      method: "POST",
      cookie: admin.cookie,
      json: body,
    }),
    deps,
  );
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text) as { status: string };
}

function firstCall(
  admin: TestUser,
  draftId: string,
  cards: readonly unknown[],
  cubeName = "Elo Cube",
): Promise<{ status: string }> {
  return importCall(admin, draftId, {
    cubecobraId: FIXTURE_CUBE_ID,
    cubeName,
    cards,
  });
}

async function continueToDone(admin: TestUser, draftId: string) {
  for (let i = 0; i < MAX_IMPORT_CALLS; i += 1) {
    const response = await importCall(admin, draftId, {});
    if (response.status === "done") {
      return;
    }
  }
  throw new Error(`import not done after ${String(MAX_IMPORT_CALLS)} calls`);
}

// ---- D1 -------------------------------------------------------------------

type EloRow = { card_idx: number; scryfall_id: string; elo: Elo };

async function eloRows(draftId: string): Promise<EloRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT card_idx, scryfall_id, elo FROM cube_cards WHERE draft_id = ? ORDER BY card_idx",
  )
    .bind(draftId)
    .all<EloRow>();
  return results;
}

function expectedEloRows(
  cards: readonly CompactCard[],
  skip: (card: CompactCard) => boolean = () => false,
): EloRow[] {
  return cards.flatMap((card, i) =>
    skip(card)
      ? []
      : [{ card_idx: i, scryfall_id: card.scryfallId, elo: eloOf(card) }],
  );
}

async function columns(table: string): Promise<ColumnInfo[]> {
  const { results } = await env.DB.prepare("SELECT * FROM pragma_table_info(?)")
    .bind(table)
    .all<ColumnInfo>();
  return results;
}

async function column(table: string, name: string): Promise<ColumnInfo> {
  const found = (await columns(table)).find((c) => c.name === name);
  expect(found, `${table}.${name}`).toBeDefined();
  if (found === undefined) {
    throw new Error(`no column ${table}.${name}`);
  }
  return found;
}

function migration0006(): Migration {
  const migrations = env.TEST_MIGRATIONS as Migration[];
  const found = migrations.filter((m) => m.name.startsWith(MIGRATION_PREFIX));
  expect(
    found.map((m) => m.name),
    `migrations: ${migrations.map((m) => m.name).join(", ")}`,
  ).toHaveLength(1);
  const [only] = found;
  if (only === undefined) {
    throw new Error("no migration 0006");
  }
  return only;
}

// SQL without comments, one statement per item.
function statements(migration: Migration): string[] {
  return migration.queries
    .flatMap((query) => query.split(";"))
    .map((sql) =>
      sql
        .split("\n")
        .map((line) => line.replace(/--.*$/, ""))
        .join("\n")
        .trim(),
    )
    .filter((sql) => sql.length > 0);
}

function inventedId(n: number): string {
  return `e10e0000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function inventedCard(n: number, elo?: unknown): Json {
  const card: Json = {
    scryfallId: inventedId(n),
    name: `Elo Card ${String(n)}`,
    type: "Creature — Elf",
    cmc: 2,
    colors: ["G"],
    parsedCost: ["g", "1"],
    layout: "normal",
  };
  if (elo !== undefined) {
    card.elo = elo;
  }
  return card;
}

// ---- Tests ----------------------------------------------------------------

describe("M10-T9 migration 0006", () => {
  it("M10-T9-AC2: migration 0006 adds cube_cards.elo, REAL, NULL allowed, without default; it is applied", async () => {
    const elo = await column("cube_cards", "elo");
    expect(elo.type.toUpperCase()).toBe("REAL");
    expect(elo.notnull).toBe(0);
    expect(elo.dflt_value).toBeNull();

    const migration = migration0006();
    const names = (env.TEST_MIGRATIONS as Migration[]).map((m) => m.name);
    const { results } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(names);
    expect(names).toContain(migration.name);
  });

  it("M10-T9-AC2: migration 0006 does not touch the data: only ALTER TABLE ADD COLUMN and CREATE INDEX", () => {
    const sql = statements(migration0006());
    expect(sql.length).toBeGreaterThan(0);
    for (const statement of sql) {
      expect(statement, statement).toMatch(
        /^(ALTER\s+TABLE\s+\w+\s+ADD\s+(COLUMN\s+)?\w+|CREATE\s+INDEX)\b/i,
      );
      expect(statement, statement).not.toMatch(
        /\b(UPDATE|DELETE|INSERT|DROP|REPLACE)\b/i,
      );
    }
    expect(
      sql.some((s) =>
        /^ALTER\s+TABLE\s+cube_cards\s+ADD\s+(COLUMN\s+)?elo\s+REAL\b/i.test(s),
      ),
      sql.join("\n"),
    ).toBe(true);
  });

  it("M10-T9-AC2: a cube_cards row written before 0006 keeps its data and gets elo NULL", async () => {
    const { draftId } = await setupDraft("m10t9_ac2_old");
    const old = "m10t9_ac2_old_cube_cards";
    const [first] = env.TEST_MIGRATIONS as Migration[];
    const create = statements(first ?? { name: "", queries: [] }).find((s) =>
      /^CREATE\s+TABLE\s+cube_cards\b/i.test(s),
    );
    expect(create, "0001 creates cube_cards").toBeDefined();
    const rename = (sql: string) => sql.replace(/\bcube_cards\b/g, old);

    // The table as 0001 created it, with one row.
    await env.DB.prepare(`DROP TABLE IF EXISTS ${old}`).run();
    await env.DB.prepare(rename(create ?? "")).run();
    const before = {
      draft_id: draftId,
      card_idx: 7,
      scryfall_id: inventedId(7),
      oracle_id: "oracle-7",
      name: "Old Card",
      mana_cost: "{1}{G}",
      type_line: "Creature — Elf",
      cmc: 2,
      colors: '["G"]',
      image_url: "https://cards.scryfall.io/normal/front/7.jpg",
      back_image_url: null,
    };
    await env.DB.prepare(
      `INSERT INTO ${old} (draft_id, card_idx, scryfall_id, oracle_id, name,
         mana_cost, type_line, cmc, colors, image_url, back_image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(...Object.values(before))
      .run();

    // The cube_cards statements of 0006, on that table.
    const cubeStatements = statements(migration0006()).filter((s) =>
      /\bcube_cards\b/.test(s),
    );
    expect(cubeStatements.length).toBeGreaterThan(0);
    for (const statement of cubeStatements) {
      await env.DB.prepare(rename(statement)).run();
    }

    const row = await env.DB.prepare(`SELECT * FROM ${old}`).first();
    expect(row).toEqual({ ...before, elo: null });
    await env.DB.prepare(`DROP TABLE ${old}`).run();
  });

  it("M10-T9-AC2: a row written without elo, as before the task, has elo NULL", async () => {
    const { draftId } = await setupDraft("m10t9_ac2_legacy");
    await insertCubeCards(env.DB, draftId, testCube("m10t9old", 6, [2]));
    const rows = await eloRows(draftId);
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.elo === null)).toBe(true);
  });

  it("M10-T9-AC2: migration 0006 also adds draft_players.open_pick_no and opened_at, nullable, and a partial index on opened_at (DEV-015)", async () => {
    for (const name of ["open_pick_no", "opened_at"]) {
      const info = await column("draft_players", name);
      expect(info.type.toUpperCase(), name).toBe("INTEGER");
      expect(info.notnull, name).toBe(0);
      expect(info.dflt_value, name).toBeNull();
    }

    const { results: indexes } = await env.DB.prepare(
      "SELECT name, partial FROM pragma_index_list('draft_players')",
    ).all<{ name: string; partial: number }>();
    const partial: string[][] = [];
    for (const index of indexes.filter((i) => i.partial === 1)) {
      const { results: info } = await env.DB.prepare(
        "SELECT name FROM pragma_index_info(?) ORDER BY seqno",
      )
        .bind(index.name)
        .all<{ name: string | null }>();
      partial.push(info.map((c) => c.name ?? ""));
    }
    expect(
      partial.some((cols) => cols[0] === "opened_at"),
      `partial indexes of draft_players: ${JSON.stringify(partial)}`,
    ).toBe(true);
  });
});

describe("M10-T9 import saves elo", () => {
  it("M10-T9-AC2: the first call saves elo of every card, null when absent", async () => {
    // Precondition on the fixture: some cards with elo, some without.
    expect(CUBE_CARDS.some((card) => eloOf(card) !== null)).toBe(true);
    expect(CUBE_CARDS.some((card) => eloOf(card) === null)).toBe(true);

    const { admin, draftId } = await setupDraft("m10t9_ac2_first");
    await firstCall(admin, draftId, CUBE_CARDS);
    expect(await eloRows(draftId)).toEqual(expectedEloRows(CUBE_CARDS));
  });

  it("M10-T9-AC2: exact values: float, 0, 10000, null and absent", async () => {
    const { admin, draftId } = await setupDraft("m10t9_ac2_values");
    const cards = [
      inventedCard(1, 1523.25),
      inventedCard(2, 0),
      inventedCard(3, 10000),
      inventedCard(4, null),
      inventedCard(5),
      inventedCard(6, 1500),
    ];
    await firstCall(admin, draftId, cards);
    const rows = await eloRows(draftId);
    expect(rows.map((row) => row.elo)).toEqual([
      1523.25,
      0,
      10000,
      null,
      null,
      1500,
    ]);
    // Stored as REAL, not as text.
    const { results } = await env.DB.prepare(
      "SELECT typeof(elo) AS t FROM cube_cards WHERE draft_id = ? ORDER BY card_idx",
    )
      .bind(draftId)
      .all<{ t: string }>();
    expect(results.map((row) => row.t)).toEqual([
      "real",
      "real",
      "real",
      "null",
      "null",
      "real",
    ]);
  });

  it("M10-T9-AC2: the next calls do not change elo", async () => {
    const { admin, draftId } = await setupDraft("m10t9_ac2_batches");
    await firstCall(admin, draftId, CUBE_CARDS);
    const afterFirst = await eloRows(draftId);

    // One batch: the first 75 cards get the catalog data, the not found one
    // among them is deleted, every elo stays.
    await importCall(admin, draftId, {});
    const notFoundInBatch = (row: EloRow) =>
      row.scryfall_id === NOT_FOUND_SCRYFALL_ID && row.card_idx < BATCH_SIZE;
    expect(await eloRows(draftId)).toEqual(
      afterFirst.filter((row) => !notFoundInBatch(row)),
    );

    await continueToDone(admin, draftId);
    const done = await eloRows(draftId);
    // Not found cards are deleted; the others keep the elo of the first call.
    expect(done).toEqual(
      expectedEloRows(
        CUBE_CARDS,
        (card) => card.scryfallId === NOT_FOUND_SCRYFALL_ID,
      ),
    );
    expect(done.some((row) => row.elo !== null)).toBe(true);
  });

  it("M10-T9-AC2: a new sync is a new first call and saves the new elo", async () => {
    const { admin, draftId } = await setupDraft("m10t9_ac2_resync");
    const cards = CUBE_CARDS.slice(0, 80);
    await firstCall(admin, draftId, cards);
    await continueToDone(admin, draftId);

    const changed = cards.map((card, i) => ({
      ...card,
      elo: i % 2 === 0 ? 1000 + i : null,
    }));
    await firstCall(admin, draftId, changed, "Elo Cube again");
    expect(await eloRows(draftId)).toEqual(expectedEloRows(changed));
    await continueToDone(admin, draftId);
    expect(await eloRows(draftId)).toEqual(
      expectedEloRows(
        changed,
        (card) => card.scryfallId === NOT_FOUND_SCRYFALL_ID,
      ),
    );
  });
});
