import { err, ok, type EngineResult } from "./errors";
import type { DraftState, SeatState } from "./replay";

/** Passing direction: 1 to seat + 1 (odd rounds), −1 to seat − 1 (even). */
export type Direction = 1 | -1;

/** Public view of one seat at the table: no cards (D-033). */
export interface SeatView {
  readonly seatNo: number;
  readonly queueLength: number;
  readonly cardsTaken: number;
  /** The seat has a pack to pick from. */
  readonly lit: boolean;
  /** `arrivedAt` of the head pack, null when unlit. The UI derives waits. */
  readonly headArrivedAt: number | null;
}

/** The table as every member sees it: counts and times, never cards. */
export interface TableView {
  readonly status: DraftState["status"];
  readonly round: number;
  readonly totalRounds: number;
  readonly direction: Direction;
  readonly seats: readonly SeatView[];
}

/** The info bar of one seat (requisiti "Interfaccia", A-011, A-017). */
export interface InfoBar {
  readonly round: number;
  readonly totalRounds: number;
  /** Decision number in the round, from 1 to totalPicks (A-011). */
  readonly pick: number;
  /** Decisions per pack: packSize / picksPerPass (A-011). */
  readonly totalPicks: number;
  readonly direction: Direction;
  readonly cardsTaken: number;
  /** Cards in the head pack, 0 without a pack (A-017). */
  readonly cardsInHand: number;
  /** Packs in the queue, head included (A-017). */
  readonly packsInQueue: number;
}

/** The seat at `seatNo`, or undefined when it is not 0..players-1. */
export function seatOf(
  state: DraftState,
  seatNo: number,
): SeatState | undefined {
  return Number.isInteger(seatNo) && seatNo >= 0
    ? state.seats[seatNo]
    : undefined;
}

const direction = (round: number): Direction => (round % 2 === 1 ? 1 : -1);

const invalidSeat = () => err({ code: "INVALID_INPUT", field: "seatNo" });

/**
 * The table view (D-033): per seat, queue length, cards taken, lit and the
 * arrival time of the head pack. It carries no card indices, so it is safe
 * to show to every member.
 */
export function tableView(state: DraftState): TableView {
  return {
    status: state.status,
    round: state.round,
    totalRounds: state.config.packsPerPlayer,
    direction: direction(state.round),
    seats: state.seats.map((seat, seatNo) => ({
      seatNo,
      queueLength: seat.queue.length,
      cardsTaken: seat.pool.length,
      lit: seat.queue.length > 0,
      headArrivedAt: seat.queue[0]?.arrivedAt ?? null,
    })),
  };
}

/**
 * The info bar of a seat. `pick` counts decisions, not cards (A-011):
 * min(decisions in the round + 1, totalPicks), so a seat at the barrier or
 * a done draft shows totalPicks of totalPicks (A-017).
 */
export function infoBar(
  state: DraftState,
  seatNo: number,
): EngineResult<InfoBar> {
  const seat = seatOf(state, seatNo);
  if (seat === undefined) {
    return invalidSeat();
  }
  const { packsPerPlayer, packSize, picksPerPass } = state.config;
  const totalPicks = packSize / picksPerPass;
  const decisionsInRound = seat.decisions - (state.round - 1) * totalPicks;
  return ok({
    round: state.round,
    totalRounds: packsPerPlayer,
    pick: Math.min(decisionsInRound + 1, totalPicks),
    totalPicks,
    direction: direction(state.round),
    cardsTaken: seat.pool.length,
    cardsInHand: seat.queue[0]?.cards.length ?? 0,
    packsInQueue: seat.queue.length,
  });
}

/** A copy of the seat's cards, in pick order. */
export function pool(
  state: DraftState,
  seatNo: number,
): EngineResult<number[]> {
  const seat = seatOf(state, seatNo);
  if (seat === undefined) {
    return invalidSeat();
  }
  return ok([...seat.pool]);
}
