/**
 * Errors returned by the pure engine. The engine never throws for invalid
 * input: it returns an `EngineResult`. Later tasks extend the union.
 */
export type EngineError =
  | {
      code: "INVALID_CONFIG";
      field: "packSize" | "picksPerPass";
      value: number;
    }
  | { code: "PACK_SIZE_NOT_MULTIPLE"; packSize: number; picksPerPass: number };

export type EngineResult<T> =
  { ok: true; value: T } | { ok: false; error: EngineError };

export const ok = <T>(value: T): EngineResult<T> => ({ ok: true, value });

export const err = (error: EngineError): EngineResult<never> => ({
  ok: false,
  error,
});
