// The cards the catalog did not find in the last import of a draft, kept in
// the browser's localStorage (D-039). A new import clears the list.
import type { NotFoundCard } from "./api";

const KEY_PREFIX = "import-notfound:";

function key(draftId: string): string {
  return `${KEY_PREFIX}${draftId}`;
}

function isNotFoundCard(value: unknown): value is NotFoundCard {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const card = value as Record<string, unknown>;
  return (
    typeof card.cardIdx === "number" &&
    typeof card.scryfallId === "string" &&
    typeof card.name === "string"
  );
}

export function loadNotFound(draftId: string): NotFoundCard[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(key(draftId)) ?? "[]",
    );
    return Array.isArray(value) ? value.filter(isNotFoundCard) : [];
  } catch {
    return [];
  }
}

export function saveNotFound(draftId: string, cards: NotFoundCard[]): void {
  try {
    if (cards.length === 0) {
      localStorage.removeItem(key(draftId));
    } else {
      localStorage.setItem(key(draftId), JSON.stringify(cards));
    }
  } catch {
    // Storage full or disabled: the list is only lost after a reload.
  }
}
