import { err, ok, type EngineResult } from "./errors";
import { createRng, shuffle } from "./random";

/**
 * RNG stream of the seats (D-027, D-029). Fixed stream names have no ":", the
 * separator between stream and seed in `createRng`; only the autopick stream
 * (`autopick:<seat>:<seatPickNo>`, M10-T9) has them, built from integers.
 */
const SEATS_STREAM = "seats";

/** One player at the table. Seats are numbered from 0 (D-029). */
export interface SeatAssignment {
  readonly userId: string;
  readonly seatNo: number;
}

/** Code-unit order, the same in every runtime (not `localeCompare`). */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * Random seats for the players (design "Motore del draft > Avvio", D-029).
 * The user ids are sorted by code unit, so their input order does not
 * matter, then shuffled with the "seats" stream of `seed`: `seatNo` is the
 * position. The result is ordered by `seatNo`. Golden tests freeze it.
 */
export function assignSeats(
  userIds: readonly string[],
  seed: string,
): EngineResult<SeatAssignment[]> {
  if (seed.length === 0) {
    return err({ code: "INVALID_INPUT", field: "seed" });
  }
  if (new Set(userIds).size !== userIds.length) {
    return err({ code: "INVALID_INPUT", field: "userIds" });
  }

  const sorted = [...userIds].sort(compareCodeUnits);
  const shuffled = shuffle(sorted, createRng(seed, SEATS_STREAM));
  return ok(shuffled.map((userId, seatNo) => ({ userId, seatNo })));
}
