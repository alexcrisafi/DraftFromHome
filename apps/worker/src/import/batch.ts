// Pure part of the cube import (design: Import del cubo; D-016, D-037): what
// one batch changes in cube_cards, from the catalog lookup.
import type { CatalogCard, CatalogLookup } from "../catalog/catalog";

// Cards completed by one import call: one catalog request each.
export const IMPORT_BATCH_SIZE = 75;
// Largest cube list accepted by the first call.
export const MAX_CUBE_CARDS = 1000;

// A cube_cards row still without catalog data.
export type PendingCard = { cardIdx: number; scryfallId: string; name: string };

export type CardUpdate = {
  cardIdx: number;
  scryfallId: string;
  card: CatalogCard;
};

export type BatchPlan = {
  // Rows that get the catalog data.
  updates: CardUpdate[];
  // Rows the catalog does not know: deleted and reported to the admin.
  notFound: PendingCard[];
};

export function batchesLeft(pendingCards: number): number {
  return Math.ceil(pendingCards / IMPORT_BATCH_SIZE);
}

// The ids to look up, once each (a duplicate card is two rows).
export function lookupIds(rows: readonly PendingCard[]): string[] {
  return [...new Set(rows.map((row) => row.scryfallId))];
}

// A row whose id is not in `lookup.found` is not found.
export function planBatch(
  rows: readonly PendingCard[],
  lookup: CatalogLookup,
): BatchPlan {
  const found = new Map(lookup.found.map((card) => [card.id, card]));
  const plan: BatchPlan = { updates: [], notFound: [] };
  for (const { cardIdx, scryfallId, name } of rows) {
    const card = found.get(scryfallId);
    if (card === undefined) {
      plan.notFound.push({ cardIdx, scryfallId, name });
    } else {
      plan.updates.push({ cardIdx, scryfallId, card });
    }
  }
  return plan;
}
