// Rows of the deck screen (M10-T28; D-085, D-088; A-004, A-022, A-023): one
// row per card name in the open tab, with the quantity. Pure helpers.
import { BASIC_COLORS, type BasicColor, type Basics } from "@mtg-draft/shared";
import { sortPool, type SortableCard } from "./pool-sort";

export type DeckTab = "main" | "side";
export type DeckCard = SortableCard & { cardIdx: number };

// English names, like every card name in the app.
export const BASIC_CARD_NAMES: Readonly<Record<BasicColor, string>> = {
  W: "Plains",
  U: "Island",
  B: "Swamp",
  R: "Mountain",
  G: "Forest",
};

export type DeckRow<T extends DeckCard> = {
  name: string;
  // Copies in the tab plus, in the main, the basics of `basic`.
  count: number;
  // Pool cardIdx of the copies in this tab, in pool (input) order.
  ids: number[];
  // First copy in pool order; null for a basics-only row.
  card: T | null;
  basic: BasicColor | null;
};

function basicTotal(basics: Basics): number {
  return BASIC_COLORS.reduce((sum, color) => sum + basics[color], 0);
}

export function deckRows<T extends DeckCard>(
  cards: readonly T[],
  main: ReadonlySet<number>,
  basics: Basics,
  tab: DeckTab,
): DeckRow<T>[] {
  const byName = new Map<string, DeckRow<T>>();
  for (const card of cards) {
    if (main.has(card.cardIdx) !== (tab === "main")) {
      continue;
    }
    const row = byName.get(card.name);
    if (row === undefined) {
      byName.set(card.name, {
        name: card.name,
        count: 1,
        ids: [card.cardIdx],
        card,
        basic: null,
      });
    } else {
      row.count += 1;
      row.ids.push(card.cardIdx);
    }
  }
  if (tab === "main") {
    for (const color of BASIC_COLORS) {
      const n = basics[color];
      if (n <= 0) {
        continue;
      }
      const name = BASIC_CARD_NAMES[color];
      const row = byName.get(name);
      if (row === undefined) {
        byName.set(name, { name, count: n, ids: [], card: null, basic: color });
      } else {
        row.count += n;
        row.basic = color;
      }
    }
  }
  const sortable = [...byName.values()].map((row) => ({
    name: row.name,
    typeLine: row.card?.typeLine ?? "Basic Land",
    cmc: row.card === null ? 0 : row.card.cmc,
    colors: row.card?.colors ?? [],
    row,
  }));
  return sortPool(sortable).flatMap((section) =>
    section.cards.map((entry) => entry.row),
  );
}

export function deckCounts(
  cards: readonly DeckCard[],
  main: ReadonlySet<number>,
  basics: Basics,
): { main: number; side: number } {
  const inMain = cards.filter((card) => main.has(card.cardIdx)).length;
  return {
    main: inMain + basicTotal(basics),
    side: cards.length - inMain,
  };
}

export function initialDeckTab(
  saved: { main: readonly number[]; basics: Basics } | null,
): DeckTab {
  return saved !== null && saved.main.length + basicTotal(saved.basics) > 0
    ? "main"
    : "side";
}

// A tap: the first copy of the row in the open tab goes to the other tab.
export function moveOne<T extends DeckCard>(
  main: ReadonlySet<number>,
  row: DeckRow<T>,
  tab: DeckTab,
): Set<number> {
  const next = new Set(main);
  const first = row.ids[0];
  if (first === undefined) {
    return next;
  }
  if (tab === "main") {
    next.delete(first);
  } else {
    next.add(first);
  }
  return next;
}
