// Decks in D1 (M6-T3; design: Mazzi, Modello dati: deck_cards, decks;
// D-042, DEV-008).
import { BASIC_COLORS, type Basics } from "@mtg-draft/shared";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { deckCards, decks } from "../db/schema";

export type SavedDeck = {
  main: number[];
  side: number[];
  basics: Basics;
  updatedAt: number;
};

export type DeckInput = {
  main: readonly number[];
  basics: Basics;
};

// Stores the caller's deck in ONE batch: the old deck_cards rows go, the main
// cards are written as 'main' and the rest of the pool as 'side', and the
// decks row is upserted. `main` must be a subset of `pool` (checked before).
export async function saveDeck(
  db: D1Database,
  draftId: string,
  userId: string,
  pool: readonly number[],
  deck: DeckInput,
  now: number,
): Promise<SavedDeck> {
  const mainSet = new Set(deck.main);
  const main = [...deck.main];
  const side = pool.filter((cardIdx) => !mainSet.has(cardIdx));
  const basics = Object.fromEntries(
    BASIC_COLORS.map((color) => [color, deck.basics[color]]),
  ) as Basics;
  const insert = db.prepare(
    `INSERT INTO deck_cards (draft_id, user_id, card_idx, zone)
     VALUES (?, ?, ?, ?)`,
  );
  await db.batch([
    db
      .prepare("DELETE FROM deck_cards WHERE draft_id = ? AND user_id = ?")
      .bind(draftId, userId),
    ...main.map((cardIdx) => insert.bind(draftId, userId, cardIdx, "main")),
    ...side.map((cardIdx) => insert.bind(draftId, userId, cardIdx, "side")),
    db
      .prepare(
        `INSERT INTO decks (draft_id, user_id, basics, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (draft_id, user_id)
         DO UPDATE SET basics = ?3, updated_at = ?4`,
      )
      .bind(draftId, userId, JSON.stringify(basics), now),
  ]);
  return { main, side, basics, updatedAt: now };
}

function parseBasics(json: string): Basics {
  const value: unknown = JSON.parse(json);
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    BASIC_COLORS.map((color) => {
      const count = record[color];
      return [color, typeof count === "number" ? count : 0];
    }),
  ) as Basics;
}

// The caller's saved deck, or null when there is none.
export async function loadDeck(
  db: D1Database,
  draftId: string,
  userId: string,
): Promise<SavedDeck | null> {
  const owner = (table: typeof decks | typeof deckCards) =>
    and(eq(table.draftId, draftId), eq(table.userId, userId));
  const [[deck], cards] = await Promise.all([
    drizzle(db)
      .select({ basics: decks.basics, updatedAt: decks.updatedAt })
      .from(decks)
      .where(owner(decks))
      .limit(1),
    drizzle(db)
      .select({ cardIdx: deckCards.cardIdx, zone: deckCards.zone })
      .from(deckCards)
      .where(owner(deckCards))
      .orderBy(asc(deckCards.cardIdx)),
  ]);
  if (deck === undefined) {
    return null;
  }
  const zone = (name: "main" | "side") =>
    cards.filter((card) => card.zone === name).map((card) => card.cardIdx);
  return {
    main: zone("main"),
    side: zone("side"),
    basics: parseBasics(deck.basics),
    updatedAt: deck.updatedAt,
  };
}
