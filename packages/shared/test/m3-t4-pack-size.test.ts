import { describe, expect, it } from "vitest";
import {
  DRAFT_CONFIG_LIMITS,
  fitPackSize,
  packSizeOptions,
} from "../src/index";

// Acceptance test for M3-T4-AC6, shared part: the pack sizes the setup screen
// offers for a format (requirements: Configurazione del draft; D-023, A-009).
//
// - packSizeOptions(picksPerPass): the exact multiples of picksPerPass
//   within the packSize limits of A-009 (5..20), in ascending order.
// - fitPackSize(packSize, picksPerPass): the pack size kept when the format
//   changes: the largest option <= packSize, else the smallest option.
// - D-047: the formats are only Pick 1 and Pick 2 (picksPerPass 1..2).

const PICKS = [1, 2] as const;
const { min: PACK_MIN, max: PACK_MAX } = DRAFT_CONFIG_LIMITS.packSize;

function range(from: number, to: number, step = 1): number[] {
  const values: number[] = [];
  for (let value = from; value <= to; value += step) {
    values.push(value);
  }
  return values;
}

describe("M3-T4 pack size options", () => {
  it("M3-T4-AC6: the formats are only Pick 1 and Pick 2 (D-047)", () => {
    const { min, max } = DRAFT_CONFIG_LIMITS.picksPerPass;
    expect(range(min, max)).toEqual([...PICKS]);
  });

  it("M3-T4-AC6: packSizeOptions and fitPackSize follow D-023 and A-009", () => {
    // Exact values per format.
    expect(packSizeOptions(1)).toEqual(range(5, 20));
    expect(packSizeOptions(2)).toEqual(range(6, 20, 2));

    // Every option is an exact multiple of the format, within the limits.
    for (const picks of PICKS) {
      const options = packSizeOptions(picks);
      expect(options.length).toBeGreaterThan(0);
      expect([...options].sort((a, b) => a - b)).toEqual(options);
      expect(new Set(options).size).toBe(options.length);
      for (const size of options) {
        expect(Number.isInteger(size)).toBe(true);
        expect(size % picks, `${size} with pick ${picks}`).toBe(0);
        expect(size).toBeGreaterThanOrEqual(PACK_MIN);
        expect(size).toBeLessThanOrEqual(PACK_MAX);
      }
      // No multiple within the limits is missing.
      const multiples = range(PACK_MIN, PACK_MAX).filter(
        (size) => size % picks === 0,
      );
      expect(options).toEqual(multiples);
    }

    // Changing the format keeps the closest size that does not grow.
    expect(fitPackSize(15, 2)).toBe(14);
    expect(fitPackSize(17, 2)).toBe(16);
    expect(fitPackSize(19, 2)).toBe(18);
    expect(fitPackSize(20, 2)).toBe(20);
    expect(fitPackSize(15, 1)).toBe(15);
    expect(fitPackSize(14, 1)).toBe(14);
    // Below the smallest option: the smallest option.
    expect(fitPackSize(5, 2)).toBe(6);

    // Every pack size within the limits, for every format.
    for (const picks of PICKS) {
      const options = packSizeOptions(picks);
      const smallest = options[0];
      for (const size of range(PACK_MIN, PACK_MAX)) {
        const fitted = fitPackSize(size, picks);
        expect(options, `fit ${size} to pick ${picks}`).toContain(fitted);
        const notAbove = options.filter((option: number) => option <= size);
        const expected = notAbove.length > 0 ? Math.max(...notAbove) : smallest;
        expect(fitted, `fit ${size} to pick ${picks}`).toBe(expected);
        // A size that is already an option stays the same.
        if (options.includes(size)) {
          expect(fitted).toBe(size);
        }
      }
    }
  });
});
