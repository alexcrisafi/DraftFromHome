// Guards of the group statistics queries (apps/worker/src/stats/store.ts),
// beside the acceptance tests of M8-T1:
//
// - Query plan: no full scan of picks, cube_cards, deck_cards, decks,
//   matches or draft_players; only drafts (no index on group_id), the CTEs
//   and json_each are scanned.
// - Rows read: the batch of a group stays small however many rows other
//   groups have.
// - Deck colours leave lands out, coloured lands included (A-030); the main
//   card list keeps them.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { STATS_STATEMENTS, groupStats } from "../src/stats/store";
import { loginAs } from "./helpers/auth";
import { insertGroup, seedDraft, type SeedCard } from "./helpers/draft-seed";

type PlanRow = { id: number; parent: number; detail: string };

async function planOf(sql: string): Promise<string[]> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind("any-group")
    .all<PlanRow>();
  return results.map((row) => row.detail);
}

// drafts, the CTEs read as a whole (sides, seated as s, deck_keys as dk)
// and the json_each virtual table.
const ALLOWED_SCAN = /^SCAN (drafts|sides|s|dk)$|^SCAN c VIRTUAL TABLE/;

const NOISE_ROWS = 1200;

// A done draft with NOISE_ROWS cube cards, picks and main cards of one deck.
async function seedNoise(): Promise<void> {
  const owner = await loginAs("stats_plan_noise_owner");
  const groupId = await insertGroup(env.DB, "Stats plan noise", owner.userId);
  const { draftId } = await seedDraft(env.DB, {
    groupId,
    adminId: owner.userId,
    status: "done",
    config: { players: 2, packsPerPlayer: 1, packSize: 2, picksPerPass: 1 },
    // seedDraft needs at least one card; its card_idx is past the noise.
    cards: [card(NOISE_ROWS, "Noise seed", "Artifact", [])],
    seats: [owner.userId],
  });
  // ?2: the JSON array [0, 1, ..., NOISE_ROWS - 1].
  const numbers = JSON.stringify(
    Array.from({ length: NOISE_ROWS }, (_, i) => i),
  );
  const n = "(SELECT value AS i FROM json_each(?2))";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, name, colors)
       SELECT ?1, i, 'noise-' || i, 'Noise ' || i, '["G"]' FROM ${n}`,
    ).bind(draftId, numbers),
    env.DB.prepare(
      `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
         pack_origin_seat, pick_no, card_idx, created_at)
       SELECT ?1, 0, i + 1, 0, 1, 0, 1, i, 0 FROM ${n}`,
    ).bind(draftId, numbers),
    env.DB.prepare(
      `INSERT INTO deck_cards (draft_id, user_id, card_idx, zone)
       SELECT ?1, ?3, i, 'main' FROM ${n}`,
    ).bind(draftId, numbers, owner.userId),
    env.DB.prepare(
      "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', 0)",
    ).bind(draftId, owner.userId),
  ]);
}

function card(
  cardIdx: number,
  name: string,
  typeLine: string,
  colors: string[],
): SeedCard {
  return {
    cardIdx,
    scryfallId: `stats-plan-${String(cardIdx)}`,
    oracleId: `stats-plan-oracle-${name}`,
    name,
    manaCost: null,
    typeLine,
    cmc: null,
    colors,
    imageUrl: `https://cards.scryfall.io/normal/front/${String(cardIdx)}.jpg`,
    backImageUrl: null,
  };
}

describe("group statistics queries", () => {
  it("never scan the tables read by draft and use their draft_id indexes", async () => {
    const all: string[] = [];
    for (const [name, sql] of Object.entries(STATS_STATEMENTS)) {
      const plan = await planOf(sql);
      const scans = plan.filter((detail) => detail.startsWith("SCAN "));
      expect(
        scans.filter((d) => !ALLOWED_SCAN.test(d)),
        `${name}: ${plan.join(" | ")}`,
      ).toStrictEqual([]);
      all.push(...plan);
    }
    const uses = (index: string) => all.some((d) => d.includes(index));
    expect(uses("picks_draft_")).toBe(true);
    expect(uses("matches_draft_id_idx")).toBe(true);
    expect(uses("sqlite_autoindex_deck_cards_1")).toBe(true);
    expect(uses("sqlite_autoindex_decks_1")).toBe(true);
  });

  it("read a bounded number of rows whatever the size of other groups", async () => {
    await seedNoise();
    // A small done draft in the group: with no done draft at all SQLite
    // stops early even with a full-scan plan.
    const owner = await loginAs("stats_plan_reader");
    const rival = await loginAs("stats_plan_rival");
    const groupId = await insertGroup(
      env.DB,
      "Stats plan small",
      owner.userId,
      [rival.userId],
    );
    const { draftId } = await seedDraft(env.DB, {
      groupId,
      adminId: owner.userId,
      status: "done",
      config: { players: 2, packsPerPlayer: 1, packSize: 1, picksPerPass: 1 },
      cards: [
        card(1, "Small A", "Instant", ["U"]),
        card(2, "Small B", "Instant", ["U"]),
      ],
      seats: [owner.userId, rival.userId],
    });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
           pack_origin_seat, pick_no, card_idx, created_at)
         VALUES (?1, 0, 1, 0, 1, 0, 1, 1, 0), (?1, 1, 1, 0, 1, 1, 1, 2, 0)`,
      ).bind(draftId),
      env.DB.prepare(
        "INSERT INTO deck_cards (draft_id, user_id, card_idx, zone) VALUES (?1, ?2, 1, 'main')",
      ).bind(draftId, owner.userId),
      env.DB.prepare(
        "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', 0)",
      ).bind(draftId, owner.userId),
      env.DB.prepare(
        `INSERT INTO matches (id, draft_id, home_user_id, away_user_id, status,
           games_home, games_away, games_draw)
         VALUES (?, ?, ?, ?, 'reported', 2, 0, 0)`,
      ).bind(crypto.randomUUID(), draftId, owner.userId, rival.userId),
    ]);
    const results = await env.DB.batch(
      Object.values(STATS_STATEMENTS).map((sql) =>
        env.DB.prepare(sql).bind(groupId),
      ),
    );
    const rowsRead = results.reduce((n, r) => n + r.meta.rows_read, 0);
    // A full scan of the noise alone would read NOISE_ROWS rows per table.
    expect(rowsRead).toBeLessThan(NOISE_ROWS / 4);
  });

  it("leave lands out of the deck colours, coloured lands included, and keep them in the main cards", async () => {
    const user = await loginAs("stats_plan_lands");
    const groupId = await insertGroup(env.DB, "Stats plan lands", user.userId);
    const cards = [
      card(1, "Arbor A", "Land Creature — Forest Dryad", ["G"]),
      card(2, "Arbor B", "Land Creature — Forest Dryad", ["G"]),
      card(3, "Arbor C", "Land Creature — Forest Dryad", ["G"]),
      // Front face a creature, back face a land: it counts.
      card(4, "Elf A", "Creature — Elf // Land", ["W"]),
      card(5, "Elf B", "Creature — Elf // Land", ["W"]),
      card(6, "Elf C", "Creature — Elf // Land", ["W"]),
      // A subtype containing "land" in lower case is not a land.
      card(7, "Islander", "Creature — Islandwalker", ["U"]),
    ];
    const { draftId } = await seedDraft(env.DB, {
      groupId,
      adminId: user.userId,
      status: "done",
      config: { players: 2, packsPerPlayer: 1, packSize: 2, picksPerPass: 1 },
      cards,
      seats: [user.userId],
      finishedAt: 1_000,
    });
    const insert = env.DB.prepare(
      "INSERT INTO deck_cards (draft_id, user_id, card_idx, zone) VALUES (?, ?, ?, 'main')",
    );
    await env.DB.batch([
      ...cards.map((c) => insert.bind(draftId, user.userId, c.cardIdx)),
      env.DB.prepare(
        "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', 0)",
      ).bind(draftId, user.userId),
    ]);

    const stats = await groupStats(env.DB, groupId);
    expect(stats.players.map((p) => p.decks)).toStrictEqual([
      [{ draftId, finishedAt: 1_000, colors: "W" }],
    ]);
    expect(stats.mainCards.map((c) => c.name).sort()).toStrictEqual(
      cards.map((c) => c.name).sort(),
    );
  });
});
