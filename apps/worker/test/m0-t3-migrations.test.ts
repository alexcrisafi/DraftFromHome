import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T3 (D1 migrations).
// Runs inside workerd through @cloudflare/vitest-plugin, against the local D1
// binding `env.DB`. A setup file applies `env.TEST_MIGRATIONS` before the
// tests, the same way wrangler applies `apps/worker/migrations/`.

// 0001 creates the schema; later migrations (0002 onwards) add indexes and,
// with 0005, the column drafts.name (DEV-016). The checks below are on the
// schema after every migration (D-039).
const FIRST_MIGRATION = "0001_init.sql";

// Expected schema: design "Modello dati" plus DEV-001 (groups.webhook_status),
// DEV-002 (group_invites.revoked_at), DEV-016 (drafts.name) and DEV-015
// (cube_cards.elo, draft_players.open_pick_no and opened_at), DEV-021
// (draft_players.deadline_at), DEV-022 (drafts.match_reminder_on), D-095
// (group_invites.draft_id, M10-T37).
const EXPECTED_TABLES: Readonly<Record<string, readonly string[]>> = {
  users: ["id", "discord_id", "username", "display_name", "avatar", "timezone"],
  sessions: ["id", "user_id", "expires_at"],
  groups: [
    "id",
    "name",
    "owner_user_id",
    "discord_guild_id",
    "discord_channel_id",
    "webhook_id",
    "webhook_token",
    "webhook_status",
    "created_at",
  ],
  group_members: ["group_id", "user_id", "joined_at"],
  group_invites: [
    "token",
    "group_id",
    "created_by",
    "expires_at",
    "revoked_at",
    // DEV (M10-T37, D-095): the draft of a draft invite, migration 0009.
    "draft_id",
  ],
  drafts: [
    "id",
    "group_id",
    // DEV-016: the draft name, added by migration 0005 (M10-T14).
    "name",
    "admin_user_id",
    "admin_plays",
    "status",
    "cubecobra_id",
    "cube_name",
    "cube_synced_at",
    "players",
    "packs_per_player",
    "pack_size",
    "picks_per_pass",
    "seed",
    "created_at",
    "started_at",
    "finished_at",
    // DEV-022 (M10-T36, D-094): the Rome date of the last match reminder,
    // migration 0008.
    "match_reminder_on",
  ],
  draft_players: [
    "draft_id",
    "user_id",
    "seat_no",
    "joined_at",
    "last_reminder_at",
    // DEV-015 (M10-T9, D-059): the open pack timer, added by migration 0006.
    "open_pick_no",
    "opened_at",
    // DEV-021 (M10-T26, D-083): the deadline of the open pack, migration 0007.
    "deadline_at",
  ],
  cube_cards: [
    "draft_id",
    "card_idx",
    "scryfall_id",
    "oracle_id",
    "name",
    "mana_cost",
    "type_line",
    "cmc",
    "colors",
    "image_url",
    "back_image_url",
    // DEV-015 (M10-T9, D-059): the CubeCobra elo, added by migration 0006.
    "elo",
  ],
  picks: [
    "id",
    "draft_id",
    "seat_no",
    "seat_pick_no",
    "slot",
    "round",
    "pack_origin_seat",
    "pick_no",
    "card_idx",
    "created_at",
  ],
  deck_cards: ["draft_id", "user_id", "card_idx", "zone"],
  decks: ["draft_id", "user_id", "basics", "updated_at"],
  matches: [
    "id",
    "draft_id",
    "home_user_id",
    "away_user_id",
    "status",
    "games_home",
    "games_away",
    "games_draw",
    "reported_by",
    "reported_at",
    "edited_by_admin_at",
  ],
};

// Tables that SQLite, D1 or wrangler create on their own.
function isInternalTable(name: string): boolean {
  return (
    name.startsWith("sqlite_") ||
    name.startsWith("_cf_") ||
    name === "d1_migrations"
  );
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

async function userTables(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all<{ name: string }>();
  return results
    .map((row) => row.name)
    .filter((name) => !isInternalTable(name));
}

async function columnsOf(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM pragma_table_info(?)",
  )
    .bind(table)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

interface IndexShape {
  name: string;
  unique: boolean;
  columns: string[];
}

// Every index of a table with its columns in key order. A column that SQLite
// reports as the rowid (cid -1, no name) is shown as "rowid".
async function indexesOf(table: string): Promise<IndexShape[]> {
  const { results: list } = await env.DB.prepare(
    'SELECT name, "unique" AS is_unique FROM pragma_index_list(?)',
  )
    .bind(table)
    .all<{ name: string; is_unique: number }>();
  const indexes: IndexShape[] = [];
  for (const index of list) {
    const { results: info } = await env.DB.prepare(
      "SELECT seqno, cid, name FROM pragma_index_info(?) ORDER BY seqno",
    )
      .bind(index.name)
      .all<{ seqno: number; cid: number; name: string | null }>();
    indexes.push({
      name: index.name,
      unique: index.is_unique === 1,
      columns: info.map((col) => col.name ?? (col.cid === -1 ? "rowid" : "")),
    });
  }
  return indexes;
}

function hasIndex(
  indexes: readonly IndexShape[],
  accepted: readonly (readonly string[])[],
  mustBeUnique: boolean,
): boolean {
  return indexes.some(
    (index) =>
      (!mustBeUnique || index.unique) &&
      accepted.some(
        (columns) =>
          columns.length === index.columns.length &&
          columns.every((col, i) => index.columns[i] === col),
      ),
  );
}

describe("M0-T3 migration 0001", () => {
  // Test name kept from M0-T3. Since M4-T1 (D-039, approved by the
  // orchestrator) the check is: 0001 is the first migration and every
  // migration is applied, in order.
  it("M0-T3-AC1: migration 0001 is the only migration and is applied", async () => {
    const migrationNames = env.TEST_MIGRATIONS.map((m) => m.name);
    expect(migrationNames[0]).toBe(FIRST_MIGRATION);

    const { results } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(migrationNames);
  });

  it("M0-T3-AC1: migration 0001 creates exactly the design tables", async () => {
    expect(sorted(await userTables())).toEqual(
      sorted(Object.keys(EXPECTED_TABLES)),
    );
  });

  it.each(Object.entries(EXPECTED_TABLES))(
    "M0-T3-AC1: migration 0001 creates every design table with its columns (%s)",
    async (table, columns) => {
      expect(sorted(await columnsOf(table))).toEqual(sorted(columns));
    },
  );

  it("M0-T3-AC1: group_members has primary key group_id + user_id", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk",
    )
      .bind("group_members")
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(["group_id", "user_id"]);
  });
});

// ---------------------------------------------------------------------------
// AC2: uniqueness of picks.
//
// D1 enforces foreign keys, so each test first inserts its parent rows with a
// fresh set of ids. Every column a later task might mark NOT NULL gets an
// explicit, valid value: seats from 1, slot in [0, picks_per_pass - 1],
// round 1, status "setup".
// ---------------------------------------------------------------------------

const NOW = 1_762_500_000_000;
const PICKS_PER_PASS = 2;
const SEAT = 1;

interface DraftFixture {
  userId: string;
  draftId: string;
}

async function insertUser(): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, discord_id, username, display_name, avatar, timezone) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      `discord-${id}`,
      `user-${id}`,
      "Test User",
      "avatar-hash",
      "Europe/Rome",
    )
    .run();
  return id;
}

async function insertDraft(
  userId: string,
  cardIdxs: readonly number[],
): Promise<DraftFixture> {
  const groupId = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO groups (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)",
    ).bind(groupId, "Test group", userId, NOW),
    env.DB.prepare(
      "INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)",
    ).bind(groupId, userId, NOW),
    env.DB.prepare(
      `INSERT INTO drafts (id, group_id, admin_user_id, admin_plays, status,
         cubecobra_id, cube_name, cube_synced_at, players, packs_per_player,
         pack_size, picks_per_pass, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      draftId,
      groupId,
      userId,
      1,
      "setup",
      "test-cube",
      "Test cube",
      NOW,
      2,
      3,
      15,
      PICKS_PER_PASS,
      NOW,
    ),
    env.DB.prepare(
      "INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at) VALUES (?, ?, ?, ?)",
    ).bind(draftId, userId, SEAT, NOW),
    ...cardIdxs.map((cardIdx) =>
      env.DB.prepare(
        `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, oracle_id,
           name, mana_cost, type_line, cmc, colors, image_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        draftId,
        cardIdx,
        crypto.randomUUID(),
        crypto.randomUUID(),
        `Card ${cardIdx}`,
        "{R}",
        "Instant",
        1,
        '["R"]',
        "https://cards.example/card.jpg",
      ),
    ),
  ]);
  return { userId, draftId };
}

interface PickRow {
  seatPickNo: number;
  slot: number;
  cardIdx: number;
}

function insertPick(draftId: string, pick: PickRow): Promise<D1Result> {
  return env.DB.prepare(
    `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
       pack_origin_seat, pick_no, card_idx, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      draftId,
      SEAT,
      pick.seatPickNo,
      pick.slot,
      1,
      SEAT,
      pick.seatPickNo,
      pick.cardIdx,
      NOW,
    )
    .run();
}

describe("M0-T3 picks uniqueness", () => {
  it("M0-T3-AC2: duplicate pick on draft_id+seat_no+seat_pick_no+slot fails", async () => {
    const userId = await insertUser();
    const { draftId } = await insertDraft(userId, [1, 2, 3]);

    await insertPick(draftId, { seatPickNo: 1, slot: 0, cardIdx: 1 });

    // Positive control: same decision, other slot.
    await expect(
      insertPick(draftId, { seatPickNo: 1, slot: 1, cardIdx: 2 }),
    ).resolves.toMatchObject({ success: true });

    // Same draft, seat, seat_pick_no and slot, different card: rejected.
    await expect(
      insertPick(draftId, { seatPickNo: 1, slot: 0, cardIdx: 3 }),
    ).rejects.toThrow(/UNIQUE constraint failed: .*picks\.seat_pick_no/);

    const { results } = await env.DB.prepare(
      "SELECT card_idx FROM picks WHERE draft_id = ? ORDER BY id",
    )
      .bind(draftId)
      .all<{ card_idx: number }>();
    expect(results.map((row) => row.card_idx)).toEqual([1, 2]);
  });

  it("M0-T3-AC2: duplicate pick on draft_id+card_idx fails", async () => {
    const userId = await insertUser();
    const { draftId } = await insertDraft(userId, [1, 2]);
    const other = await insertDraft(userId, [1]);

    await insertPick(draftId, { seatPickNo: 1, slot: 0, cardIdx: 1 });

    // Same draft and card, later decision: rejected.
    await expect(
      insertPick(draftId, { seatPickNo: 2, slot: 0, cardIdx: 1 }),
    ).rejects.toThrow(/UNIQUE constraint failed: .*picks\.card_idx/);

    // Positive control: the same card_idx in another draft.
    await expect(
      insertPick(other.draftId, { seatPickNo: 1, slot: 0, cardIdx: 1 }),
    ).resolves.toMatchObject({ success: true });

    const { results } = await env.DB.prepare(
      "SELECT draft_id, seat_pick_no FROM picks WHERE card_idx = 1 AND draft_id IN (?, ?) ORDER BY id",
    )
      .bind(draftId, other.draftId)
      .all<{ draft_id: string; seat_pick_no: number }>();
    expect(results).toEqual([
      { draft_id: draftId, seat_pick_no: 1 },
      { draft_id: other.draftId, seat_pick_no: 1 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// AC3: design indexes. Name-agnostic: an index matches when its key columns
// are exactly the expected ones, in order.
// ---------------------------------------------------------------------------

const DESIGN_INDEXES: readonly {
  table: string;
  accepted: readonly (readonly string[])[];
}[] = [
  // `picks.id` is INTEGER PRIMARY KEY AUTOINCREMENT (D-018), an alias of the
  // rowid. SQLite reports it by name ("id"); "rowid" is accepted as well.
  {
    table: "picks",
    accepted: [
      ["draft_id", "id"],
      ["draft_id", "rowid"],
    ],
  },
  { table: "matches", accepted: [["draft_id"]] },
  { table: "deck_cards", accepted: [["card_idx"]] },
  { table: "cube_cards", accepted: [["oracle_id"]] },
];

const PICKS_UNIQUE_KEYS: readonly { key: string; columns: string[] }[] = [
  {
    key: "draft_id+seat_no+seat_pick_no+slot",
    columns: ["draft_id", "seat_no", "seat_pick_no", "slot"],
  },
  { key: "draft_id+card_idx", columns: ["draft_id", "card_idx"] },
];

describe("M0-T3 indexes", () => {
  it.each(DESIGN_INDEXES)(
    "M0-T3-AC3: the design indexes exist ($table)",
    async ({ table, accepted }) => {
      const indexes = await indexesOf(table);
      expect(
        hasIndex(indexes, accepted, false),
        `${table} needs an index on (${accepted[0]?.join(", ") ?? ""}); found ${JSON.stringify(indexes)}`,
      ).toBe(true);
    },
  );

  it.each(PICKS_UNIQUE_KEYS)(
    "M0-T3-AC3: the design indexes exist (picks unique $key)",
    async ({ columns }) => {
      const indexes = await indexesOf("picks");
      expect(
        hasIndex(indexes, [columns], true),
        `picks needs a unique index on (${columns.join(", ")}); found ${JSON.stringify(indexes)}`,
      ).toBe(true);
    },
  );
});
