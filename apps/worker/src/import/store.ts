// The cube copy in D1 (design: Import del cubo, Modello dati; D-036, D-037).
// Rows are written set-based from one JSON parameter with json_each: one
// statement per step whatever the number of cards, so a call stays within
// the D1 limits of bound parameters and queries per invocation.
import { EDITABLE_STATUSES } from "../drafts/store";
import type { BatchPlan, PendingCard } from "./batch";

const [SETUP, LOBBY] = EDITABLE_STATUSES;

// True while the cube copy can change. Parameters: ?1 draft id, ?2 and ?3
// the editable statuses.
const DRAFT_EDITABLE =
  "EXISTS (SELECT 1 FROM drafts WHERE id = ?1 AND status IN (?2, ?3))";

export type CubeList = {
  cubecobraId: string;
  cubeName: string;
  cards: readonly {
    scryfallId: string;
    name: string;
    elo?: number | null;
  }[];
};

// Replaces the copy of the cube in one transaction: the draft gets the cube
// id and name and cube_synced_at NULL; cube_cards gets one row per card,
// card_idx 0..n-1 in list order, without catalog data. False, with nothing
// written, when the draft is no longer editable.
export async function replaceCubeCards(
  db: D1Database,
  draftId: string,
  cube: CubeList,
): Promise<boolean> {
  const cards = JSON.stringify(
    cube.cards.map((card) => [card.scryfallId, card.name, card.elo ?? null]),
  );
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE drafts SET cubecobra_id = ?4, cube_name = ?5, cube_synced_at = NULL
         WHERE id = ?1 AND status IN (?2, ?3)`,
      )
      .bind(draftId, SETUP, LOBBY, cube.cubecobraId, cube.cubeName),
    db
      .prepare(
        `DELETE FROM cube_cards WHERE draft_id = ?1 AND ${DRAFT_EDITABLE}`,
      )
      .bind(draftId, SETUP, LOBBY),
    db
      .prepare(
        `INSERT INTO cube_cards (draft_id, card_idx, scryfall_id, name, elo)
         SELECT ?1, j.key, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'),
                json_extract(j.value, '$[2]')
         FROM json_each(?4) AS j
         WHERE ${DRAFT_EDITABLE}`,
      )
      .bind(draftId, SETUP, LOBBY, cards),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}

// The next rows without catalog data, by card_idx.
export async function pendingCubeRows(
  db: D1Database,
  draftId: string,
  limit: number,
): Promise<PendingCard[]> {
  const { results } = await db
    .prepare(
      `SELECT card_idx AS cardIdx, scryfall_id AS scryfallId, name
       FROM cube_cards WHERE draft_id = ? AND image_url IS NULL
       ORDER BY card_idx LIMIT ?`,
    )
    .bind(draftId, limit)
    .all<PendingCard>();
  return results;
}

export type CubeProgress = { foundCards: number; pendingCards: number };

// Applies one batch in one transaction and returns the progress after it.
// Updates and deletes touch only rows still without an image and with the
// same card id, so a new sync in the meantime is never overwritten. When no
// row is left without an image, cube_synced_at is set (once).
export async function applyBatch(
  db: D1Database,
  draftId: string,
  plan: BatchPlan,
  now: number,
): Promise<CubeProgress> {
  const statements: D1PreparedStatement[] = [];
  if (plan.updates.length > 0) {
    const updates = JSON.stringify(
      plan.updates.map(({ cardIdx, scryfallId, card }) => ({
        i: cardIdx,
        s: scryfallId,
        o: card.oracleId,
        n: card.name,
        m: card.manaCost,
        t: card.typeLine,
        c: card.cmc,
        k: JSON.stringify(card.colors),
        f: card.imageUrl,
        b: card.backImageUrl,
      })),
    );
    statements.push(
      db
        .prepare(
          `UPDATE cube_cards SET
             oracle_id = u.o, name = u.n, mana_cost = u.m, type_line = u.t,
             cmc = u.c, colors = u.k, image_url = u.f, back_image_url = u.b
           FROM (
             SELECT json_extract(value, '$.i') AS i, json_extract(value, '$.s') AS s,
                    json_extract(value, '$.o') AS o, json_extract(value, '$.n') AS n,
                    json_extract(value, '$.m') AS m, json_extract(value, '$.t') AS t,
                    json_extract(value, '$.c') AS c, json_extract(value, '$.k') AS k,
                    json_extract(value, '$.f') AS f, json_extract(value, '$.b') AS b
             FROM json_each(?2)
           ) AS u
           WHERE cube_cards.draft_id = ?1 AND cube_cards.card_idx = u.i
             AND cube_cards.scryfall_id = u.s AND cube_cards.image_url IS NULL`,
        )
        .bind(draftId, updates),
    );
  }
  if (plan.notFound.length > 0) {
    const notFound = JSON.stringify(
      plan.notFound.map((row) => [row.cardIdx, row.scryfallId]),
    );
    statements.push(
      db
        .prepare(
          `DELETE FROM cube_cards
           WHERE draft_id = ?1 AND image_url IS NULL
             AND EXISTS (
               SELECT 1 FROM json_each(?2) AS j
               WHERE json_extract(j.value, '$[0]') = cube_cards.card_idx
                 AND json_extract(j.value, '$[1]') = cube_cards.scryfall_id
             )`,
        )
        .bind(draftId, notFound),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE drafts SET cube_synced_at = ?2
         WHERE id = ?1 AND cubecobra_id IS NOT NULL AND cube_synced_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM cube_cards WHERE draft_id = ?1 AND image_url IS NULL
           )`,
      )
      .bind(draftId, now),
    db
      .prepare(
        `SELECT COUNT(image_url) AS foundCards,
                COUNT(*) - COUNT(image_url) AS pendingCards
         FROM cube_cards WHERE draft_id = ?`,
      )
      .bind(draftId),
  );
  const results = await db.batch<CubeProgress>(statements);
  const progress = results.at(-1)?.results[0];
  return {
    foundCards: progress?.foundCards ?? 0,
    pendingCards: progress?.pendingCards ?? 0,
  };
}
