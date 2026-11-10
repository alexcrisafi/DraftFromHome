import { cubeShortfall, validateConfig, type DraftConfig } from "./config";
import { err, ok, type EngineResult } from "./errors";
import { createRng, shuffle } from "./random";

/**
 * RNG stream of the packs (D-027, D-029). Fixed stream names have no ":", the
 * separator between stream and seed in `createRng`; only the autopick stream
 * (`autopick:<seat>:<seatPickNo>`, M10-T9) has them, built from integers.
 */
const PACKS_STREAM = "packs";

/**
 * All packs of a draft, indexed by round and seat. Read it only through
 * `packFor`: the internal layout is not part of the API.
 */
export type Packs = readonly (readonly (readonly number[])[])[];

function hasValidCardIdxs(cardIdxs: readonly number[]): boolean {
  const seen = new Set<number>();
  for (const idx of cardIdxs) {
    if (!Number.isSafeInteger(idx) || idx < 0 || seen.has(idx)) {
      return false;
    }
    seen.add(idx);
  }
  return true;
}

/**
 * Builds the packs of a draft (design "Motore del draft > Avvio", D-029).
 * `cardIdxs` are the `card_idx` of the cards found in the catalog (D-024), so
 * they can have holes. The indices are sorted, shuffled with the "packs"
 * stream of `seed` and cut into pieces of `packSize`: piece i goes to round
 * floor(i / players) + 1 and seat i % players. Extra cards are ignored.
 * Golden tests freeze this layout: changing it changes saved drafts.
 *
 * Checks, in order: config, seed, card indices, cube size.
 */
export function buildPacks(
  config: DraftConfig,
  cardIdxs: readonly number[],
  seed: string,
): EngineResult<Packs> {
  const valid = validateConfig(config);
  if (!valid.ok) {
    return valid;
  }
  if (seed.length === 0) {
    return err({ code: "INVALID_INPUT", field: "seed" });
  }
  if (!hasValidCardIdxs(cardIdxs)) {
    return err({ code: "INVALID_INPUT", field: "cardIdxs" });
  }

  const shortfall = cubeShortfall(config, cardIdxs.length);
  if (shortfall.missing > 0) {
    return err({ code: "CUBE_TOO_SMALL", ...shortfall });
  }

  const { players, packsPerPlayer, packSize } = config;

  const sorted = [...cardIdxs].sort((a, b) => a - b);
  const shuffled = shuffle(sorted, createRng(seed, PACKS_STREAM));

  const packs: number[][][] = [];
  for (let round = 0; round < packsPerPlayer; round += 1) {
    const seats: number[][] = [];
    for (let seat = 0; seat < players; seat += 1) {
      const start = (round * players + seat) * packSize;
      seats.push(shuffled.slice(start, start + packSize));
    }
    packs.push(seats);
  }
  return ok(packs);
}

/**
 * Pack of `round` (from 1) for `seat` (from 0), as dealt at the start of the
 * round (D-029). Returns `undefined` outside the draft.
 */
export function packFor(
  packs: Packs,
  round: number,
  seat: number,
): readonly number[] | undefined {
  if (!Number.isInteger(round) || !Number.isInteger(seat)) {
    return undefined;
  }
  if (round < 1 || seat < 0) {
    return undefined;
  }
  return packs[round - 1]?.[seat];
}
