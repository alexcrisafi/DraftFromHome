// Card types for the filter of «Le mie carte» (D-072, A-068). Read from the
// English type line of Scryfall, front face only, as whole words.

export type CardType =
  | "creature"
  | "instant"
  | "sorcery"
  | "artifact"
  | "enchantment"
  | "planeswalker"
  | "land"
  | "battle";

// Canonical order, with the filter labels (Italian UI text).
export const CARD_TYPE_FILTERS: readonly {
  type: CardType;
  word: string;
  label: string;
}[] = [
  { type: "creature", word: "Creature", label: "Creature" },
  { type: "instant", word: "Instant", label: "Istantanei" },
  { type: "sorcery", word: "Sorcery", label: "Stregonerie" },
  { type: "artifact", word: "Artifact", label: "Artefatti" },
  { type: "enchantment", word: "Enchantment", label: "Incantesimi" },
  { type: "planeswalker", word: "Planeswalker", label: "Planeswalker" },
  { type: "land", word: "Land", label: "Terre" },
  { type: "battle", word: "Battle", label: "Battaglie" },
];

export function cardTypes(typeLine: string | null): CardType[] {
  const front = (typeLine ?? "").split(" // ")[0] ?? "";
  const head = front.split("—")[0] ?? "";
  const words = new Set(head.split(/\s+/));
  return CARD_TYPE_FILTERS.filter((entry) => words.has(entry.word)).map(
    (entry) => entry.type,
  );
}

export type TypeCounts = { all: number } & Partial<Record<CardType, number>>;

// `all` is the card count; a type is present only when some card has it.
export function typeCounts(
  cards: readonly { typeLine: string | null }[],
): TypeCounts {
  const counts: TypeCounts = { all: cards.length };
  for (const card of cards) {
    for (const type of cardTypes(card.typeLine)) {
      counts[type] = (counts[type] ?? 0) + 1;
    }
  }
  return counts;
}
