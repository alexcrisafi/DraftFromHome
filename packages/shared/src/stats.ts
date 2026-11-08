// Group statistics helpers (design: Statistiche; D-046, A-030, A-031,
// A-033), shared by the Worker and the web app.

import { CARD_COLORS } from "./cube.ts";

// A colour is part of a deck with at least this many main cards (A-030).
export const DECK_COLOR_MIN_CARDS = 3;

// Main cards of each colour, CARD_COLORS being in WUBRG order.
export type ColorCounts = Readonly<
  Record<(typeof CARD_COLORS)[number], number>
>;

// The colour key of a deck: the colours with at least `min` main cards, in
// WUBRG order; "C" when no colour reaches the threshold (A-030, A-031).
export function deckColors(
  counts: ColorCounts,
  min: number = DECK_COLOR_MIN_CARDS,
): string {
  const key = CARD_COLORS.filter((color) => counts[color] >= min).join("");
  return key === "" ? "C" : key;
}

// Matches won ÷ matches played; a draw is not a win (A-033). Null with no
// matches.
export function winRate(
  won: number,
  drawn: number,
  lost: number,
): number | null {
  const total = won + drawn + lost;
  return total === 0 ? null : won / total;
}
