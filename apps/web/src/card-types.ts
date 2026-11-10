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

// Sections of «Raggruppa: Tipo» in «Le mie carte» (D-079), in screen order.
export const TYPE_GROUPS: readonly { type: CardType; label: string }[] = [
  { type: "creature", label: "Creature" },
  { type: "planeswalker", label: "Planeswalker" },
  { type: "instant", label: "Istantanei" },
  { type: "sorcery", label: "Stregonerie" },
  { type: "artifact", label: "Artefatti" },
  { type: "enchantment", label: "Incantesimi" },
  { type: "battle", label: "Battaglie" },
  { type: "land", label: "Terre" },
];

// Last section: cards without a recognised type.
export const OTHER_GROUP_LABEL = "Altro";

export type TypeGroup = CardType | "other";

// The first TYPE_GROUPS entry among the card's types, else "other".
export function typeGroupOf(typeLine: string | null): TypeGroup {
  const types = cardTypes(typeLine);
  return (
    TYPE_GROUPS.find((entry) => types.includes(entry.type))?.type ?? "other"
  );
}

// Only the non-empty sections, "other" last. Stable; the input is not changed.
export function groupByType<T extends { typeLine: string | null }>(
  cards: readonly T[],
): { group: TypeGroup; label: string; cards: T[] }[] {
  const sections = [
    ...TYPE_GROUPS.map(({ type, label }) => ({
      group: type as TypeGroup,
      label,
      cards: [] as T[],
    })),
    { group: "other" as TypeGroup, label: OTHER_GROUP_LABEL, cards: [] as T[] },
  ];
  for (const card of cards) {
    const group = typeGroupOf(card.typeLine);
    sections.find((section) => section.group === group)?.cards.push(card);
  }
  return sections.filter((section) => section.cards.length > 0);
}
