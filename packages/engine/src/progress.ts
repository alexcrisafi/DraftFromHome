import { validateConfig, type DraftConfig } from "./config";
import { err, ok, type EngineResult } from "./errors";

/** Decisions taken from pack (round, originSeat). */
export interface PackCount {
  readonly round: number;
  readonly originSeat: number;
  readonly decisions: number;
}

/** Where a seat stands, from the pick counts only (D-052, DEV-011). */
export interface SeatProgress {
  readonly status: "running" | "done";
  /** The first round with an open pack; packsPerPlayer when done. */
  readonly round: number;
  /** Open packs of the current round at the seat (0 when done). */
  readonly queueLength: number;
  /**
   * With an empty queue, the seat holding the nearest pack that will still
   * reach this seat (A-039); null otherwise or when none can.
   */
  readonly nextFrom: number | null;
}

const mod = (value: number, n: number): number => ((value % n) + n) % n;

/**
 * The progress of `seatNo` computed from the decisions per pack, without a
 * replay of the cards. Every pack moves one seat per decision, to seat + 1
 * in odd rounds and seat − 1 in even rounds, and closes after
 * D = packSize / picksPerPass decisions. Missing packs count 0 decisions.
 */
export function seatProgress(
  config: DraftConfig,
  packs: readonly PackCount[],
  seatNo: number,
): EngineResult<SeatProgress> {
  const valid = validateConfig(config);
  if (!valid.ok) {
    return valid;
  }
  const { players, packsPerPlayer, packSize, picksPerPass } = config;
  if (!Number.isInteger(seatNo) || seatNo < 0 || seatNo >= players) {
    return err({ code: "INVALID_INPUT", field: "seatNo" });
  }
  const totalDecisions = packSize / picksPerPass;

  // decisions[round - 1][originSeat]
  const decisions = Array.from({ length: packsPerPlayer }, () =>
    Array.from({ length: players }, () => 0),
  );
  for (const pack of packs) {
    const row = decisions[pack.round - 1];
    // Packs outside the draft (round or origin out of range) are ignored.
    if (
      row !== undefined &&
      Number.isInteger(pack.originSeat) &&
      pack.originSeat >= 0 &&
      pack.originSeat < players
    ) {
      row[pack.originSeat] = pack.decisions;
    }
  }

  const roundIndex = decisions.findIndex((row) =>
    row.some((k) => k < totalDecisions),
  );
  const current = decisions[roundIndex];
  if (current === undefined) {
    return ok({
      status: "done",
      round: packsPerPlayer,
      queueLength: 0,
      nextFrom: null,
    });
  }
  const round = roundIndex + 1;
  const dir = round % 2 === 1 ? 1 : -1;

  let queueLength = 0;
  let nearest = Number.POSITIVE_INFINITY;
  let nextFrom: number | null = null;
  current.forEach((k, originSeat) => {
    if (k >= totalDecisions) {
      return;
    }
    const position = mod(originSeat + dir * k, players);
    if (position === seatNo) {
      queueLength += 1;
      return;
    }
    // Seats the pack still has to travel to reach this seat; it closes
    // after totalDecisions − k more decisions, the last one at distance
    // totalDecisions − k − 1.
    const dist = mod((seatNo - position) * dir, players);
    if (dist >= 1 && dist <= totalDecisions - k - 1 && dist < nearest) {
      nearest = dist;
      nextFrom = position;
    }
  });

  return ok({
    status: "running",
    round,
    queueLength,
    nextFrom: queueLength === 0 ? nextFrom : null,
  });
}
