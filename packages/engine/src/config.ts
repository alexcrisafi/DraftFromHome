import { err, ok, type EngineResult } from "./errors";
import { packSteps } from "./steps";

/** Draft configuration seen by the engine (columns of `drafts`). */
export interface DraftConfig {
  readonly players: number;
  readonly packsPerPlayer: number;
  readonly packSize: number;
  readonly picksPerPass: number;
}

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/**
 * Rejects configurations that make no sense (D-028): non-integers or values
 * below 1, and a pack size that is not a multiple of picksPerPass (D-023).
 * The product limits of A-009 stay in the zod schemas, not here.
 * Order: players, packsPerPlayer, then the pack rules of `packSteps`.
 */
export function validateConfig(config: DraftConfig): EngineResult<DraftConfig> {
  if (!isPositiveInteger(config.players)) {
    return err({
      code: "INVALID_CONFIG",
      field: "players",
      value: config.players,
    });
  }
  if (!isPositiveInteger(config.packsPerPlayer)) {
    return err({
      code: "INVALID_CONFIG",
      field: "packsPerPlayer",
      value: config.packsPerPlayer,
    });
  }
  const steps = packSteps(config.packSize, config.picksPerPass);
  if (!steps.ok) {
    return steps;
  }
  return ok(config);
}

/** How many cards a configuration needs and how many are missing. */
export interface CubeShortfall {
  readonly required: number;
  readonly available: number;
  /** required - available, never below 0. */
  readonly missing: number;
}

/**
 * Compares the cards a configuration needs (players x packsPerPlayer x
 * packSize) with the cards available (found cards only, D-024, D-036).
 */
export function cubeShortfall(
  config: DraftConfig,
  availableCards: number,
): CubeShortfall {
  const required = config.players * config.packsPerPlayer * config.packSize;
  return {
    required,
    available: availableCards,
    missing: Math.max(0, required - availableCards),
  };
}
