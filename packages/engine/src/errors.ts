/**
 * Errors returned by the pure engine. The engine never throws for invalid
 * input: it returns an `EngineResult`. Later tasks extend the union.
 */
export type EngineError =
  | {
      code: "INVALID_CONFIG";
      field: "players" | "packsPerPlayer" | "packSize" | "picksPerPass";
      value: number;
    }
  | { code: "PACK_SIZE_NOT_MULTIPLE"; packSize: number; picksPerPass: number }
  | {
      code: "CUBE_TOO_SMALL";
      required: number;
      available: number;
      missing: number;
    }
  | {
      code: "INVALID_INPUT";
      field: "seed" | "cardIdxs" | "userIds" | "seatNo" | "cards";
    }
  | { code: "INVALID_LOG"; index: number; reason: InvalidLogReason }
  // Pick request errors (D-033). HTTP mapping is done by the worker.
  | { code: "DRAFT_DONE" }
  | { code: "STALE_PICK"; expected: number }
  | { code: "NO_PACK" }
  | { code: "WRONG_PICK_COUNT"; expected: number; received: number }
  | { code: "CARD_NOT_IN_PACK"; cardIdx: number };

/**
 * Why a pick log does not replay (D-030). `index` is the offending row, or
 * the position of the missing row for an incomplete decision.
 */
export type InvalidLogReason =
  | "DRAFT_DONE"
  | "SEAT_OUT_OF_RANGE"
  | "WRONG_SEAT_PICK_NO"
  | "NO_PACK"
  | "WRONG_SLOT"
  | "INCOMPLETE_DECISION"
  | "CARD_NOT_IN_PACK"
  | "ROUND_MISMATCH"
  | "ORIGIN_MISMATCH"
  | "PICK_NO_MISMATCH";

export type EngineResult<T> =
  { ok: true; value: T } | { ok: false; error: EngineError };

export const ok = <T>(value: T): EngineResult<T> => ({ ok: true, value });

export const err = (error: EngineError): EngineResult<never> => ({
  ok: false,
  error,
});
