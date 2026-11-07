import { buildPacks, packFor } from "../../src/index";
import type {
  DraftConfig,
  DraftState,
  EngineResult,
  PackInPlay,
  PickRecord,
} from "../../src/index";

// Test helpers for the pick log of M1-T4 (D-030). They build `picks` rows by
// hand and play whole drafts with their own queue model, so the tests do not
// depend on `replay` to produce their inputs or their expected states.

/** Value at `index`, or a thrown error: keeps `noUncheckedIndexedAccess` quiet. */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at index ${String(index)}`);
  }
  return item;
}

/**
 * One `picks` row. Defaults: first decision of the seat, slot 0, round 1, the
 * seat's own pack, pick 1, created at 0.
 */
export function row(
  fields: Pick<PickRecord, "seatNo" | "cardIdx"> & Partial<PickRecord>,
): PickRecord {
  return {
    seatPickNo: 1,
    slot: 0,
    round: 1,
    packOriginSeat: fields.seatNo,
    pickNo: 1,
    createdAt: 0,
    ...fields,
  };
}

export interface DecisionMeta {
  readonly round: number;
  readonly origin: number;
  readonly pickNo: number;
}

/** The rows of one decision: one row per card, slots 0..n-1, same time. */
export function decision(
  seatNo: number,
  seatPickNo: number,
  cards: readonly number[],
  meta: DecisionMeta,
  createdAt: number,
): PickRecord[] {
  return cards.map((cardIdx, slot) => ({
    seatNo,
    seatPickNo,
    slot,
    round: meta.round,
    packOriginSeat: meta.origin,
    pickNo: meta.pickNo,
    cardIdx,
    createdAt,
  }));
}

/** Pack of `round` for `seat`, or a thrown error. */
export function packOf(
  config: DraftConfig,
  cardIdxs: readonly number[],
  seed: string,
  round: number,
  seat: number,
): readonly number[] {
  const packs = buildPacks(config, cardIdxs, seed);
  if (!packs.ok) {
    throw new Error(`buildPacks failed: ${JSON.stringify(packs.error)}`);
  }
  const pack = packFor(packs.value, round, seat);
  if (pack === undefined) {
    throw new Error(`no pack for round ${String(round)}, seat ${String(seat)}`);
  }
  return pack;
}

export interface PlayOptions {
  readonly config: DraftConfig;
  readonly cardIdxs: readonly number[];
  readonly seed: string;
  readonly startedAt: number;
  /**
   * Seat that decides next, among the seats with a pack (`ready`, ascending).
   * Must return one of them. Default: the first ready seat.
   */
  readonly chooseSeat?: (
    ready: readonly number[],
    decisionNo: number,
  ) => number;
  /**
   * Positions (in the head pack) of the n cards to take. Default: the first
   * n cards.
   */
  readonly chooseCards?: (
    cards: readonly number[],
    n: number,
    decisionNo: number,
  ) => readonly number[];
  /** `createdAt` of the row at `rowIndex`. Default: startedAt + 1000 × (i + 1). */
  readonly clock?: (rowIndex: number) => number;
  /** Stop after this many decisions. Default: play the whole draft. */
  readonly maxDecisions?: number;
}

export interface PlayedDraft {
  readonly rows: PickRecord[];
  /** State after the last decision played. */
  readonly expected: DraftState;
  /** `snapshots[k]` is the state after k decisions (snapshots[0]: start). */
  readonly snapshots: DraftState[];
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

/**
 * Independent oracle of the replay rules (design "Round e barriera", D-030):
 * own round-1 pack at start; after a decision the pack goes to the back of
 * the neighbour's queue (odd rounds seat + 1, even rounds seat − 1, mod
 * players) at the createdAt of the decision's last row, or is dropped when
 * empty; when all packs of a round are empty the next round deals each seat
 * its own pack at that same time, or the draft is done after the last round.
 */
export function playDraft(options: PlayOptions): PlayedDraft {
  const { config, cardIdxs, seed, startedAt } = options;
  const { players, packsPerPlayer, packSize, picksPerPass: n } = config;
  const chooseSeat =
    options.chooseSeat ?? ((ready: readonly number[]) => at(ready, 0));
  const chooseCards =
    options.chooseCards ??
    ((_cards: readonly number[], count: number) =>
      Array.from({ length: count }, (_, i) => i));
  const clock =
    options.clock ?? ((rowIndex: number) => startedAt + 1000 * (rowIndex + 1));
  const maxDecisions = options.maxDecisions ?? Number.POSITIVE_INFINITY;

  const built = buildPacks(config, cardIdxs, seed);
  if (!built.ok) {
    throw new Error(`buildPacks failed: ${JSON.stringify(built.error)}`);
  }
  const packs = built.value;
  const dealt = (round: number, seat: number, arrivedAt: number) => {
    const cards = packFor(packs, round, seat);
    if (cards === undefined) {
      throw new Error(`no pack for round ${String(round)}`);
    }
    return { round, originSeat: seat, cards: [...cards], arrivedAt };
  };

  let status: DraftState["status"] = "running";
  let round = 1;
  let emptied = 0;
  const seats: MutableSeat[] = Array.from({ length: players }, (_, s) => ({
    queue: [dealt(1, s, startedAt)],
    pool: [],
    decisions: 0,
  }));
  const rows: PickRecord[] = [];

  const snapshot = (): DraftState => ({
    config: { ...config },
    status,
    round,
    seats: seats.map((seat) => ({
      queue: seat.queue.map((pack): PackInPlay => ({
        round: pack.round,
        originSeat: pack.originSeat,
        cards: [...pack.cards],
        arrivedAt: pack.arrivedAt,
      })),
      pool: [...seat.pool],
      decisions: seat.decisions,
    })),
  });
  const snapshots: DraftState[] = [snapshot()];

  let decisionNo = 0;
  while (status === "running" && decisionNo < maxDecisions) {
    const ready = seats.flatMap((seat, s) =>
      seat.queue.length > 0 ? [s] : [],
    );
    if (ready.length === 0) {
      throw new Error("running draft with no ready seat");
    }
    const seatNo = chooseSeat(ready, decisionNo);
    if (!ready.includes(seatNo)) {
      throw new Error(`seat ${String(seatNo)} has no pack`);
    }
    const seat = at(seats, seatNo);
    const head = at(seat.queue, 0);

    const positions = chooseCards(head.cards, n, decisionNo);
    if (
      positions.length !== n ||
      new Set(positions).size !== n ||
      positions.some(
        (p) => !Number.isInteger(p) || p < 0 || p >= head.cards.length,
      )
    ) {
      throw new Error(`bad card positions ${JSON.stringify(positions)}`);
    }
    const taken = positions.map((p) => at(head.cards, p));
    const pickNo = (packSize - head.cards.length) / n + 1;
    const seatPickNo = seat.decisions + 1;

    let lastAt = startedAt;
    taken.forEach((cardIdx, slot) => {
      lastAt = clock(rows.length);
      rows.push({
        seatNo,
        seatPickNo,
        slot,
        round,
        packOriginSeat: head.originSeat,
        pickNo,
        cardIdx,
        createdAt: lastAt,
      });
    });

    const takenSet = new Set(taken);
    const remaining = head.cards.filter((card) => !takenSet.has(card));
    seat.pool.push(...taken);
    seat.decisions += 1;
    seat.queue.shift();

    if (remaining.length > 0) {
      const neighbour =
        round % 2 === 1
          ? (seatNo + 1) % players
          : (seatNo - 1 + players) % players;
      at(seats, neighbour).queue.push({
        round,
        originSeat: head.originSeat,
        cards: remaining,
        arrivedAt: lastAt,
      });
    } else {
      emptied += 1;
      if (emptied === players) {
        if (round < packsPerPlayer) {
          round += 1;
          emptied = 0;
          seats.forEach((other, s) => {
            other.queue.push(dealt(round, s, lastAt));
          });
        } else {
          status = "done";
        }
      }
    }

    decisionNo += 1;
    snapshots.push(snapshot());
  }

  return { rows, expected: snapshot(), snapshots };
}

/** Card indices 0..length-1, a cube without holes. */
export function indices(length: number): number[] {
  return Array.from({ length }, (_, i) => i);
}

/** Smallest cube for `config`. */
export function cubeFor(config: DraftConfig): number[] {
  return indices(config.players * config.packsPerPlayer * config.packSize);
}

/** The error type carried by a failed `EngineResult<T>`. */
export type EngineErrorOf<T> = Extract<EngineResult<T>, { ok: false }>["error"];

/** The value of an ok result, or a thrown error with the engine error. */
export function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected ok, got error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** The error of a failed result, or a thrown error with the value. */
export function expectErr<T>(result: EngineResult<T>): EngineErrorOf<T> {
  if (result.ok) {
    throw new Error(`expected error, got ok ${JSON.stringify(result.value)}`);
  }
  return result.error;
}

/**
 * A `playDraft` clock that gives every row of a decision the same time:
 * decision k (rows k·n .. k·n + n − 1) is at startedAt + 1000 × (k + 1) plus
 * an optional gap from `gaps`.
 */
export function decisionClock(
  startedAt: number,
  picksPerPass: number,
  gaps: readonly number[] = [0],
): (rowIndex: number) => number {
  return (rowIndex) => {
    const k = Math.floor(rowIndex / picksPerPass);
    return startedAt + 1000 * (k + 1) + at(gaps, k % gaps.length);
  };
}
