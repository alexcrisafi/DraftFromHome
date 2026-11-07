// SQL seeding of groups and drafts for the draft API tests (M4-T2). Running
// and done drafts are written directly, not through the lobby API of M4-T1:
// drafts row with seed and started_at, draft_players with fixed seats,
// cube_cards with gaps in card_idx and rows without image (not found, D-036),
// and optionally a pick log.
//
// D1 is isolated per file, not per test (D-019): callers use their own user
// names, and every id here is a fresh UUID.
import type { DraftConfig, PickRecord } from "@mtg-draft/engine";

export type DraftStatus = "setup" | "lobby" | "running" | "done";

// One cube_cards row. imageUrl null = not found in the catalog (D-036).
export type SeedCard = {
  cardIdx: number;
  scryfallId: string;
  oracleId: string | null;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

// Smallest card index of the test cubes: any number in [FIRST_CARD_IDX,
// max card_idx] in a response is suspected to be a card index.
export const FIRST_CARD_IDX = 1000;

const COLORS: string[][] = [["W"], ["U", "B"], [], ["R"], ["G", "W", "U"]];
const MANA: (string | null)[] = ["{1}{W}", "{U}{B}", null, "{2}{R}{R}", "{X}"];
const TYPES: (string | null)[] = [
  "Creature — Elf Druid",
  "Instant",
  "Artifact",
  null,
  "Sorcery",
];
const CMC: (number | null)[] = [2, 2, 0, 4.5, null];
// Made-up words, so a card name never matches other text by chance.
const WORDS = ["Quorvex", "Zanthil", "Murkwyrm", "Pellidor", "Xyloquent"];

// A cube of `count` rows. card_idx starts at FIRST_CARD_IDX and has gaps;
// every row whose position is in `notFound` has no image (not found).
// Names are unique and contain `tag`.
export function testCube(
  tag: string,
  count: number,
  notFound: readonly number[] = [],
): SeedCard[] {
  const missing = new Set(notFound);
  return Array.from({ length: count }, (_, i) => {
    const cardIdx = FIRST_CARD_IDX + 3 * i + (i % 2);
    const k = i % WORDS.length;
    const found = !missing.has(i);
    return {
      cardIdx,
      scryfallId: `${tag}-scryfall-${String(cardIdx)}`,
      oracleId: i % 4 === 3 ? null : `${tag}-oracle-${String(cardIdx)}`,
      name: `${WORDS[k] ?? "Card"} ${tag} Relic ${String(cardIdx)}`,
      manaCost: MANA[k] ?? null,
      typeLine: TYPES[k] ?? null,
      cmc: CMC[k] ?? null,
      colors: COLORS[k] ?? [],
      imageUrl: found
        ? `https://cards.scryfall.io/normal/front/${String(cardIdx)}.jpg`
        : null,
      backImageUrl:
        found && i % 3 === 0
          ? `https://cards.scryfall.io/normal/back/${String(cardIdx)}.jpg`
          : null,
    };
  });
}

// card_idx of the found cards, ascending: the list the engine gets (D-029).
export function foundIdxs(cards: readonly SeedCard[]): number[] {
  return cards
    .filter((card) => card.imageUrl !== null)
    .map((card) => card.cardIdx)
    .sort((a, b) => a - b);
}

// A group with `ownerId` as owner and member, plus `memberIds`.
export async function insertGroup(
  db: D1Database,
  name: string,
  ownerId: string,
  memberIds: readonly string[] = [],
): Promise<string> {
  const groupId = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        "INSERT INTO groups (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(groupId, name, ownerId, now),
    ...[ownerId, ...memberIds].map((userId) =>
      db
        .prepare(
          "INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)",
        )
        .bind(groupId, userId, now),
    ),
  ]);
  return groupId;
}

export async function insertCubeCards(
  db: D1Database,
  draftId: string,
  cards: readonly SeedCard[],
): Promise<void> {
  const insert = db.prepare(
    `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, oracle_id, name,
       mana_cost, type_line, cmc, colors, image_url, back_image_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch(
    cards.map((card) =>
      insert.bind(
        draftId,
        card.cardIdx,
        card.scryfallId,
        card.oracleId,
        card.name,
        card.manaCost,
        card.typeLine,
        card.cmc,
        JSON.stringify(card.colors),
        card.imageUrl,
        card.backImageUrl,
      ),
    ),
  );
}

// Appends rows to picks, in order (the id order is the pick order).
export async function insertPickRows(
  db: D1Database,
  draftId: string,
  rows: readonly PickRecord[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const insert = db.prepare(
    `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
       pack_origin_seat, pick_no, card_idx, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch(
    rows.map((row) =>
      insert.bind(
        draftId,
        row.seatNo,
        row.seatPickNo,
        row.slot,
        row.round,
        row.packOriginSeat,
        row.pickNo,
        row.cardIdx,
        row.createdAt,
      ),
    ),
  );
}

export type PickRow = {
  id: number;
  draft_id: string;
  seat_no: number;
  seat_pick_no: number;
  slot: number;
  round: number;
  pack_origin_seat: number;
  pick_no: number;
  card_idx: number;
  created_at: number;
};

// Rows of picks of the draft in id order.
export async function readPickRows(
  db: D1Database,
  draftId: string,
): Promise<PickRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM picks WHERE draft_id = ? ORDER BY id")
    .bind(draftId)
    .all<PickRow>();
  return results;
}

export function toPickRecord(row: PickRow): PickRecord {
  return {
    seatNo: row.seat_no,
    seatPickNo: row.seat_pick_no,
    slot: row.slot,
    round: row.round,
    packOriginSeat: row.pack_origin_seat,
    pickNo: row.pick_no,
    cardIdx: row.card_idx,
    createdAt: row.created_at,
  };
}

export type SeedDraftOptions = {
  groupId: string;
  adminId: string;
  status: DraftStatus;
  config: DraftConfig;
  cards: readonly SeedCard[];
  // seat_no of each player: seats[i] sits at seat i. In setup and lobby the
  // players are written with seat_no NULL.
  seats: readonly string[];
  // Ignored in setup and lobby.
  seed?: string;
  startedAt?: number;
  finishedAt?: number | null;
  picks?: readonly PickRecord[];
};

export type SeededDraft = {
  draftId: string;
  seed: string;
  startedAt: number;
};

export const DEFAULT_SEED = "5eed0f2d1a7b4c3e9f60a1b2c3d4e5f6";

// A draft written with SQL: the drafts row (with seed and started_at once
// started), its players, its imported cube and its pick log.
export async function seedDraft(
  db: D1Database,
  options: SeedDraftOptions,
): Promise<SeededDraft> {
  const draftId = crypto.randomUUID();
  const started = options.status === "running" || options.status === "done";
  const seed = options.seed ?? DEFAULT_SEED;
  const startedAt = options.startedAt ?? Date.now() - 3_600_000;
  const { config } = options;
  await db
    .prepare(
      `INSERT INTO drafts (id, group_id, admin_user_id, admin_plays, status,
         cubecobra_id, cube_name, cube_synced_at, players, packs_per_player,
         pack_size, picks_per_pass, seed, created_at, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      draftId,
      options.groupId,
      options.adminId,
      options.seats.includes(options.adminId) ? 1 : 0,
      options.status,
      "m4-t2-cube",
      "M4-T2 Test Cube",
      startedAt - 60_000,
      config.players,
      config.packsPerPlayer,
      config.packSize,
      config.picksPerPass,
      started ? seed : null,
      startedAt - 120_000,
      started ? startedAt : null,
      options.status === "done" ? (options.finishedAt ?? Date.now()) : null,
    )
    .run();
  await insertCubeCards(db, draftId, options.cards);
  if (options.seats.length > 0) {
    const insert = db.prepare(
      "INSERT INTO draft_players (draft_id, user_id, seat_no, joined_at) VALUES (?, ?, ?, ?)",
    );
    await db.batch(
      options.seats.map((userId, seatNo) =>
        insert.bind(
          draftId,
          userId,
          started ? seatNo : null,
          startedAt - 90_000,
        ),
      ),
    );
  }
  if (started) {
    await insertPickRows(db, draftId, options.picks ?? []);
  }
  return { draftId, seed, startedAt };
}
