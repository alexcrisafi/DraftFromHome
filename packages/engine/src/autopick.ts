import { err, ok, type EngineResult } from "./errors";
import { createRng, shuffle } from "./random";
import type { DraftState } from "./replay";

/** Bonus for a card whose colours are all main colours (A-057). */
export const AUTOPICK_COLOR_BONUS = 100;
/** Elo of a card without one (A-057). */
export const AUTOPICK_DEFAULT_ELO = 1200;
/** Time to choose once the pack is open: 15 minutes (D-059). */
export const PICK_TIMER_MS = 900000;
/** One minute per card left in the pack (D-083). */
export const PICK_TIMER_PER_CARD_MS = 60000;

/**
 * The time to choose from a pack of `cardsInPack` cards: 1 minute per card,
 * at most PICK_TIMER_MS (D-083). Cards count, not picks.
 */
export function pickTimerMs(cardsInPack: number): number {
  return Math.min(cardsInPack * PICK_TIMER_PER_CARD_MS, PICK_TIMER_MS);
}

/**
 * The cards of a forced pick (D-083, A-078): the head pack of the seat when
 * it holds no more cards than a pick takes, in pack order, ready for
 * applyPick. Null with no head pack, a done draft or a seat outside the
 * table. Pure.
 */
export function forcedPick(state: DraftState, seatNo: number): number[] | null {
  const seat = Number.isInteger(seatNo) ? state.seats[seatNo] : undefined;
  const head = seat?.queue[0];
  if (
    state.status === "done" ||
    head === undefined ||
    head.cards.length > state.config.picksPerPass
  ) {
    return null;
  }
  return [...head.cards];
}

const MAIN_COLORS = 2;
const COLOR_ORDER = ["W", "U", "B", "R", "G"] as const;

/** Card data the autopick reads: a cube_cards row. */
export interface AutopickCard {
  readonly cardIdx: number;
  readonly elo: number | null;
  readonly colors: readonly string[];
  readonly typeLine: string | null;
}

/** 0 creature, 1 other spell, 2 land, by the front face. */
function typeRank(typeLine: string | null): number {
  const front = (typeLine ?? "").split(" // ")[0] ?? "";
  if (front.includes("Creature")) {
    return 0;
  }
  return front.includes("Land") ? 2 : 1;
}

/** The 2 most present colours of the pool, ties in WUBRG order (A-057). */
function mainColors(
  pool: readonly number[],
  data: ReadonlyMap<number, AutopickCard>,
): Set<string> {
  const counts = new Map<string, number>(COLOR_ORDER.map((c) => [c, 0]));
  for (const cardIdx of pool) {
    for (const color of data.get(cardIdx)?.colors ?? []) {
      if (counts.has(color)) {
        counts.set(color, (counts.get(color) ?? 0) + 1);
      }
    }
  }
  const ranked = COLOR_ORDER.filter((c) => (counts.get(c) ?? 0) >= 1).sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0),
  ); // Array.prototype.sort is stable: ties keep WUBRG order.
  return new Set(ranked.slice(0, MAIN_COLORS));
}

/**
 * The cards an autopick takes from the head pack of a seat (D-059, A-057).
 * Pure. Errors are values (D-028): INVALID_INPUT (seat, or a head-pack card
 * without data), DRAFT_DONE, NO_PACK, in that order.
 */
export function autopickChoice(
  state: DraftState,
  seatNo: number,
  cards: readonly AutopickCard[],
  seed: string,
): EngineResult<number[]> {
  const seat = Number.isInteger(seatNo) ? state.seats[seatNo] : undefined;
  if (seat === undefined) {
    return err({ code: "INVALID_INPUT", field: "seatNo" });
  }
  if (state.status === "done") {
    return err({ code: "DRAFT_DONE" });
  }
  const head = seat.queue[0];
  if (head === undefined) {
    return err({ code: "NO_PACK" });
  }
  const data = new Map<number, AutopickCard>();
  // Duplicate cardIdx cannot happen with real cube_cards rows (primary key).
  for (const card of cards) {
    data.set(card.cardIdx, card);
  }
  const candidates: AutopickCard[] = [];
  for (const cardIdx of [...head.cards].sort((a, b) => a - b)) {
    const card = data.get(cardIdx);
    if (card === undefined) {
      return err({ code: "INVALID_INPUT", field: "cards" });
    }
    candidates.push(card);
  }
  if (seed.length === 0) {
    return err({ code: "INVALID_INPUT", field: "seed" });
  }

  const main = mainColors(seat.pool, data);
  const score = (card: AutopickCard): number => {
    const base = Number.isFinite(card.elo)
      ? (card.elo as number)
      : AUTOPICK_DEFAULT_ELO;
    const inColor =
      card.colors.length > 0 && card.colors.every((c) => main.has(c));
    return base + (inColor ? AUTOPICK_COLOR_BONUS : 0);
  };

  const rng = createRng(
    seed,
    `autopick:${String(seatNo)}:${String(seat.decisions + 1)}`,
  );
  const seeded = new Map(
    shuffle(candidates, rng).map((card, rank) => [card.cardIdx, rank]),
  );
  const rankOf = (card: AutopickCard): number => seeded.get(card.cardIdx) ?? 0;
  const ordered = [...candidates].sort(
    (a, b) =>
      score(b) - score(a) ||
      typeRank(a.typeLine) - typeRank(b.typeLine) ||
      rankOf(a) - rankOf(b),
  );
  return ok(
    ordered.slice(0, state.config.picksPerPass).map((card) => card.cardIdx),
  );
}
