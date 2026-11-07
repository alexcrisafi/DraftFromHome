import type { DraftConfig } from "./config";
import { err, ok, type EngineResult, type InvalidLogReason } from "./errors";
import { buildPacks, packFor } from "./packs";

/**
 * One row of the `picks` table, as the engine sees it (D-030). A decision is
 * a contiguous block of `picksPerPass` rows of one seat, slots 0..n-1.
 */
export interface PickRecord {
  readonly seatNo: number;
  /** Decision number of the seat, from 1: decisions already made + 1. */
  readonly seatPickNo: number;
  /** Position of the row inside its decision, from 0. */
  readonly slot: number;
  readonly round: number;
  readonly packOriginSeat: number;
  /** Decision number inside the pack, from 1 to packSize / picksPerPass. */
  readonly pickNo: number;
  readonly cardIdx: number;
  readonly createdAt: number;
}

/** Everything the replay needs: the draft row, the cube and the pick log. */
export interface ReplayInput {
  readonly config: DraftConfig;
  /** `card_idx` of the cards found in the catalog (D-024, D-029). */
  readonly cardIdxs: readonly number[];
  readonly seed: string;
  /** `started_at` of the draft: arrival time of the round-1 packs. */
  readonly startedAt: number;
  /** Rows of `picks` in insertion order. */
  readonly picks: readonly PickRecord[];
}

/** A non-empty pack waiting in a seat's queue. */
export interface PackInPlay {
  readonly round: number;
  readonly originSeat: number;
  readonly cards: readonly number[];
  /** `createdAt` of the pick that passed it, or the start of its round. */
  readonly arrivedAt: number;
}

export interface SeatState {
  /** Packs in arrival order: the head (index 0) is the one in hand. */
  readonly queue: readonly PackInPlay[];
  /** Cards taken, in pick order. */
  readonly pool: readonly number[];
  /** Decisions made so far. */
  readonly decisions: number;
}

/** State of a draft recomputed from its log. Plain data, JSON-safe. */
export interface DraftState {
  readonly config: DraftConfig;
  readonly status: "running" | "done";
  /** Current round, from 1. Stays at the last round once done. */
  readonly round: number;
  /** One entry per seat, indexed by `seatNo`. */
  readonly seats: readonly SeatState[];
}

interface MutablePack {
  round: number;
  originSeat: number;
  cards: number[];
  arrivedAt: number;
}

interface MutableSeat {
  queue: MutablePack[];
  pool: number[];
  decisions: number;
}

const invalidLog = (index: number, reason: InvalidLogReason) =>
  err({ code: "INVALID_LOG", index, reason });

/**
 * Recomputes the state of a draft from its pick log (design "Motore del
 * draft > Round e barriera", D-028, D-030).
 *
 * - At the start each seat holds its own round-1 pack, arrived at startedAt.
 * - Each decision takes its cards from the seat's head pack, then the pack
 *   goes to the back of the neighbour's queue (odd rounds seat + 1, even
 *   rounds seat − 1, mod players) at the createdAt of the decision's last
 *   row. An emptied pack is dropped (D-028).
 * - Barrier: when every pack of round r is empty, each seat gets its own pack
 *   of round r + 1 at that same time; after the last round the draft is done.
 *
 * The stored `round`, `packOriginSeat` and `pickNo` are checked against the
 * recomputed values. Any disagreement gives `INVALID_LOG` with the index of
 * the offending row (or `picks.length` for a missing trailing row).
 */
export function replay(input: ReplayInput): EngineResult<DraftState> {
  const { config, picks } = input;
  const built = buildPacks(config, input.cardIdxs, input.seed);
  if (!built.ok) {
    return built;
  }
  const packs = built.value;
  const { players, packsPerPlayer, packSize, picksPerPass: n } = config;

  const deal = (round: number, seat: number, arrivedAt: number) => ({
    round,
    originSeat: seat,
    cards: [...(packFor(packs, round, seat) ?? [])],
    arrivedAt,
  });

  let status: DraftState["status"] = "running";
  let round = 1;
  let emptied = 0;
  const seats: MutableSeat[] = Array.from({ length: players }, (_, s) => ({
    queue: [deal(1, s, input.startedAt)],
    pool: [],
    decisions: 0,
  }));

  for (let start = 0; start < picks.length; start += n) {
    const first = picks[start];
    if (first === undefined) {
      break;
    }
    if (status === "done") {
      return invalidLog(start, "DRAFT_DONE");
    }
    const { seatNo, seatPickNo } = first;
    const seat =
      Number.isInteger(seatNo) && seatNo >= 0 ? seats[seatNo] : undefined;
    if (seat === undefined) {
      return invalidLog(start, "SEAT_OUT_OF_RANGE");
    }
    if (seatPickNo !== seat.decisions + 1) {
      return invalidLog(start, "WRONG_SEAT_PICK_NO");
    }
    const head = seat.queue[0];
    if (head === undefined) {
      return invalidLog(start, "NO_PACK");
    }

    const pickNo = (packSize - head.cards.length) / n + 1;
    const taken = new Set<number>();
    let lastAt = first.createdAt;
    for (let j = 0; j < n; j += 1) {
      const index = start + j;
      const rec = picks[index];
      if (
        rec === undefined ||
        rec.seatNo !== seatNo ||
        rec.seatPickNo !== seatPickNo
      ) {
        return invalidLog(index, "INCOMPLETE_DECISION");
      }
      if (rec.slot !== j) {
        return invalidLog(index, "WRONG_SLOT");
      }
      if (taken.has(rec.cardIdx) || !head.cards.includes(rec.cardIdx)) {
        return invalidLog(index, "CARD_NOT_IN_PACK");
      }
      if (rec.round !== head.round) {
        return invalidLog(index, "ROUND_MISMATCH");
      }
      if (rec.packOriginSeat !== head.originSeat) {
        return invalidLog(index, "ORIGIN_MISMATCH");
      }
      if (rec.pickNo !== pickNo) {
        return invalidLog(index, "PICK_NO_MISMATCH");
      }
      taken.add(rec.cardIdx);
      seat.pool.push(rec.cardIdx);
      lastAt = rec.createdAt;
    }

    seat.decisions += 1;
    seat.queue.shift();
    head.cards = head.cards.filter((cardIdx) => !taken.has(cardIdx));

    if (head.cards.length > 0) {
      const step = round % 2 === 1 ? 1 : players - 1;
      const neighbour = seats[(seatNo + step) % players];
      head.arrivedAt = lastAt;
      neighbour?.queue.push(head);
      continue;
    }

    // Emptied packs are dropped (D-028). Barrier of design step 3.
    emptied += 1;
    if (emptied === players) {
      if (round < packsPerPlayer) {
        round += 1;
        emptied = 0;
        seats.forEach((other, s) => other.queue.push(deal(round, s, lastAt)));
      } else {
        status = "done";
      }
    }
  }

  return ok({ config: { ...config }, status, round, seats });
}
