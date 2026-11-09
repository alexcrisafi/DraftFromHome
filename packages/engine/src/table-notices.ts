import { validateConfig, type DraftConfig } from "./config";
import { err, ok, type EngineResult } from "./errors";

/** A decision in the pick log: its seat and its decision number. */
export interface DecisionRef {
  readonly seatNo: number;
  readonly seatPickNo: number;
}

/**
 * A channel notice for the whole table (D-051), turned into a Discord
 * message by the server.
 *
 * - PICK_DONE: every seat has made pick `pickNo` of `round` (pickNo < D).
 * - ROUND_STARTED: every seat has finished the previous round.
 * - DRAFT_DONE: every seat has made its last decision.
 */
export type TableNotice =
  | {
      readonly type: "PICK_DONE";
      readonly round: number;
      readonly pickNo: number;
    }
  | { readonly type: "ROUND_STARTED"; readonly round: number }
  | { readonly type: "DRAFT_DONE" };

/** The fewest decisions of a seat: the wave the whole table has reached. */
function wave(decisions: readonly number[]): number {
  return decisions.length === 0 ? 0 : Math.min(...decisions);
}

/**
 * The notice of one decision, from the decisions per seat before and after
 * it (design "Motore del draft > Pick: procedura del server", step 6). With
 * D = packSize / picksPerPass and G the fewest decisions of a seat, a
 * decision that raises G to w gives: DRAFT_DONE when w is the last decision
 * of a seat; ROUND_STARTED of round w/D + 1 when w is a multiple of D; else
 * PICK_DONE with round ceil(w/D) and pick w − (round − 1)·D. Any other
 * decision gives null. The inputs are never mutated.
 */
export function tableNotice(
  config: DraftConfig,
  before: readonly number[],
  after: readonly number[],
): TableNotice | null {
  const reached = wave(after);
  if (reached <= wave(before)) {
    return null;
  }
  const perRound = config.packSize / config.picksPerPass;
  const last = config.packsPerPlayer * perRound;
  if (reached > last) {
    return null;
  }
  if (reached === last) {
    return { type: "DRAFT_DONE" };
  }
  if (reached % perRound === 0) {
    return { type: "ROUND_STARTED", round: reached / perRound + 1 };
  }
  const round = Math.ceil(reached / perRound);
  return { type: "PICK_DONE", round, pickNo: reached - (round - 1) * perRound };
}

function isSeat(config: DraftConfig, seatNo: number): boolean {
  return Number.isInteger(seatNo) && seatNo >= 0 && seatNo < config.players;
}

/**
 * The notice of a committed decision, from where its rows are in the log
 * (D-044, D-051): the decisions per seat before its first row against the
 * same counts with the decision added. With concurrent picks each decision
 * gets the notice of its own place in the log, so none is lost or sent
 * twice. Only seatNo and seatPickNo of the rows are read (PickRecord rows
 * are accepted).
 *
 * Errors: the config is validated first; INVALID_INPUT for a seat out of
 * range in the decision or in the log before it. ok(null) when the decision
 * is not in the log. The inputs are never mutated.
 */
export function decisionNotice(
  config: DraftConfig,
  log: readonly DecisionRef[],
  decision: DecisionRef,
): EngineResult<TableNotice | null> {
  const valid = validateConfig(config);
  if (!valid.ok) {
    return valid;
  }
  if (!isSeat(config, decision.seatNo)) {
    return err({ code: "INVALID_INPUT", field: "seatNo" });
  }
  const start = log.findIndex(
    (row) =>
      row.seatNo === decision.seatNo && row.seatPickNo === decision.seatPickNo,
  );
  if (start === -1) {
    return ok(null);
  }
  // Decisions per seat: the highest seatPickNo, so the rows of a Pick 2
  // decision count once.
  const before = Array.from({ length: config.players }, () => 0);
  for (const row of log.slice(0, start)) {
    if (!isSeat(config, row.seatNo)) {
      return err({ code: "INVALID_INPUT", field: "seatNo" });
    }
    before[row.seatNo] = Math.max(before[row.seatNo] ?? 0, row.seatPickNo);
  }
  const after = [...before];
  after[decision.seatNo] = Math.max(
    after[decision.seatNo] ?? 0,
    decision.seatPickNo,
  );
  return ok(tableNotice(config, before, after));
}
