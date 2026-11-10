// Card types for «Raggruppa: Tipo» in «Le mie carte» (D-079). Read from the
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

// The English word of each type on the Scryfall type line.
export const CARD_TYPE_WORDS: readonly { type: CardType; word: string }[] = [
  { type: "creature", word: "Creature" },
  { type: "instant", word: "Instant" },
  { type: "sorcery", word: "Sorcery" },
  { type: "artifact", word: "Artifact" },
  { type: "enchantment", word: "Enchantment" },
  { type: "planeswalker", word: "Planeswalker" },
  { type: "land", word: "Land" },
  { type: "battle", word: "Battle" },
];

export function cardTypes(typeLine: string | null): CardType[] {
  const front = (typeLine ?? "").split(" // ")[0] ?? "";
  const head = front.split("—")[0] ?? "";
  const words = new Set(head.split(/\s+/));
  return CARD_TYPE_WORDS.filter((entry) => words.has(entry.word)).map(
    (entry) => entry.type,
  );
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
