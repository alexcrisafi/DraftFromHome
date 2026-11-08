import { ok, type EngineResult } from "./errors";
import { buildPacks, packFor } from "./packs";
import { replay, type DraftState, type ReplayInput } from "./replay";

/** One decision of the log, with the pack its seat saw before it (D-046). */
export interface ReplayStep {
  readonly seatNo: number;
  readonly seatPickNo: number;
  readonly round: number;
  /** Decision number inside the pack, from 1. */
  readonly pickNo: number;
  readonly packOriginSeat: number;
  /** Cards of the head pack before the decision, in pack order. */
  readonly pack: readonly number[];
  /** Cards of the decision, in slot order. */
  readonly taken: readonly number[];
  /** `createdAt` of the decision's last row. */
  readonly pickedAt: number;
}

const packKey = (round: number, originSeat: number) =>
  `${String(round)}:${String(originSeat)}`;

/**
 * The pick-by-pick replay of a draft (design "Statistiche", D-046): one step
 * per decision, in log order, plus the state at the end of the log.
 *
 * The log is validated first by `replay`, so a broken log gives the same
 * `INVALID_LOG`. Then one pass over the decision blocks, keeping the cards
 * left in each pack by round and origin seat.
 */
export function replaySteps(
  input: ReplayInput,
): EngineResult<{ state: DraftState; steps: ReplayStep[] }> {
  const state = replay(input);
  if (!state.ok) {
    return state;
  }
  const built = buildPacks(input.config, input.cardIdxs, input.seed);
  if (!built.ok) {
    return built;
  }
  const packs = built.value;
  const { picks } = input;
  const n = input.config.picksPerPass;

  const remaining = new Map<string, readonly number[]>();
  const steps: ReplayStep[] = [];
  for (let start = 0; start < picks.length; start += n) {
    const block = picks.slice(start, start + n);
    const first = block[0];
    const last = block[block.length - 1];
    if (first === undefined || last === undefined) {
      break;
    }
    const key = packKey(first.round, first.packOriginSeat);
    const pack =
      remaining.get(key) ?? packFor(packs, first.round, first.packOriginSeat);
    if (pack === undefined) {
      // `replay` accepted the log, so every decision has a dealt pack.
      throw new Error("validated log without a pack");
    }
    // `replay` checked that the rows are in slot order 0..n-1.
    const taken = block.map((row) => row.cardIdx);
    const gone = new Set(taken);
    remaining.set(
      key,
      pack.filter((cardIdx) => !gone.has(cardIdx)),
    );
    steps.push({
      seatNo: first.seatNo,
      seatPickNo: first.seatPickNo,
      round: first.round,
      pickNo: first.pickNo,
      packOriginSeat: first.packOriginSeat,
      pack: [...pack],
      taken,
      pickedAt: last.createdAt,
    });
  }
  return ok({ state: state.value, steps });
}
