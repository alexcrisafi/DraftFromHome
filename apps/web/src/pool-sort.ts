// Order of a pool «per colore e costo» (A-023, provisional): the single
// colours W, U, B, R, G, then multicolour, colourless and lands. A card is a
// land when the type of its front face contains "Land". Inside a group:
// mana value ascending (null = 0), then name in code-unit order.

export type PoolGroup =
  | "white"
  | "blue"
  | "black"
  | "red"
  | "green"
  | "multicolor"
  | "colorless"
  | "lands";

// The groups in screen order, with their headings (A-023).
export const POOL_GROUPS: readonly { group: PoolGroup; label: string }[] = [
  { group: "white", label: "Bianco" },
  { group: "blue", label: "Blu" },
  { group: "black", label: "Nero" },
  { group: "red", label: "Rosso" },
  { group: "green", label: "Verde" },
  { group: "multicolor", label: "Multicolore" },
  { group: "colorless", label: "Incolore" },
  { group: "lands", label: "Terre" },
];

const SINGLE_COLOR_GROUP: Readonly<Record<string, PoolGroup>> = {
  W: "white",
  U: "blue",
  B: "black",
  R: "red",
  G: "green",
};

export type SortableCard = {
  name: string;
  typeLine: string | null;
  cmc: number | null;
  colors: readonly string[];
};

export function poolGroupOf(card: SortableCard): PoolGroup {
  const frontType = (card.typeLine ?? "").split(" // ")[0] ?? "";
  if (frontType.includes("Land")) {
    return "lands";
  }
  if (card.colors.length > 1) {
    return "multicolor";
  }
  return SINGLE_COLOR_GROUP[card.colors[0] ?? ""] ?? "colorless";
}

function compareInGroup(a: SortableCard, b: SortableCard): number {
  const byCost = (a.cmc ?? 0) - (b.cmc ?? 0);
  if (byCost !== 0) {
    return byCost;
  }
  if (a.name < b.name) {
    return -1;
  }
  return a.name > b.name ? 1 : 0;
}

export type PoolSection<T> = { group: PoolGroup; label: string; cards: T[] };

// The non-empty groups in order, each one sorted.
export function sortPool<T extends SortableCard>(
  cards: readonly T[],
): PoolSection<T>[] {
  return POOL_GROUPS.flatMap(({ group, label }) => {
    const inGroup = cards
      .filter((card) => poolGroupOf(card) === group)
      .sort(compareInGroup);
    return inGroup.length === 0 ? [] : [{ group, label, cards: inGroup }];
  });
}
