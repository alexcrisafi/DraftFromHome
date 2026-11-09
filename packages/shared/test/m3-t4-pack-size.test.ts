import { describe, expect, it } from "vitest";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_CONFIG_LIMITS,
  formatDefaults,
  packSizeOptions,
  packsPerPlayerFor,
} from "../src/index";

// Acceptance test for M3-T4-AC6, shared part: the choices the setup screen
// offers (requirements: Configurazione del draft; D-023, D-047, D-048, A-019).
//
// - D-047: the formats are only Pick 1 and Pick 2 (picksPerPass 1..2).
// - D-048: every player ends the draft with 42..50 cards
//   (packsPerPlayer x packSize), in at most 4 packs. Valid combinations:
//   11x4 (44), 12x4 (48), 14x3 (42), 15x3 (45), 16x3 (48); with Pick 2 only
//   the even sizes. The packs per player are not chosen: they follow from
//   the pack size.
// - packSizeOptions(picksPerPass): the pack sizes offered for a format, in
//   ascending order: exact multiples of the format (D-023) with a D-048 total.
// - packsPerPlayerFor(packSize): the packs per player for a pack size, or
//   undefined when no D-048 total exists for it.
// - formatDefaults(picksPerPass): the configuration a format change goes to
//   (Pick 1: 15x3, Pick 2: 14x3).
// - DEFAULT_DRAFT_SETTINGS (A-019 as changed by D-048 and D-050): Pick 1,
//   15x3, the admin plays. No players: they are the joined members.
// The API limits of A-009 do not change (DRAFT_CONFIG_LIMITS, M3-T2-AC2).

const PICKS = [1, 2] as const;
const MIN_CARDS_PER_PLAYER = 42;
const MAX_CARDS_PER_PLAYER = 50;
const MAX_PACKS = 4;

function range(from: number, to: number, step = 1): number[] {
  const values: number[] = [];
  for (let value = from; value <= to; value += step) {
    values.push(value);
  }
  return values;
}

// The packs per player that give a D-048 total for a pack size, found by
// brute force over 1..MAX_PACKS.
function d048Packs(packSize: number): number[] {
  return range(1, MAX_PACKS).filter((packs) => {
    const total = packs * packSize;
    return total >= MIN_CARDS_PER_PLAYER && total <= MAX_CARDS_PER_PLAYER;
  });
}

describe("M3-T4 pack size options", () => {
  it("M3-T4-AC6: the formats are only Pick 1 and Pick 2 (D-047)", () => {
    const { min, max } = DRAFT_CONFIG_LIMITS.picksPerPass;
    expect(range(min, max)).toEqual([...PICKS]);
  });

  it("M3-T4-AC6: packSizeOptions, packsPerPlayerFor and formatDefaults follow D-048", () => {
    // Exact pack sizes per format.
    expect(packSizeOptions(1)).toEqual([11, 12, 14, 15, 16]);
    expect(packSizeOptions(2)).toEqual([12, 14, 16]);

    // Exact packs per player per pack size.
    expect(packsPerPlayerFor(11)).toBe(4);
    expect(packsPerPlayerFor(12)).toBe(4);
    expect(packsPerPlayerFor(14)).toBe(3);
    expect(packsPerPlayerFor(15)).toBe(3);
    expect(packsPerPlayerFor(16)).toBe(3);
    // No D-048 total for these sizes.
    for (const size of [5, 10, 13, 17, 20]) {
      expect(packsPerPlayerFor(size), `pack size ${size}`).toBeUndefined();
    }

    // Every pack size of the A-009 range and around it: the packs are the
    // only D-048 combination, or undefined.
    for (const size of range(1, 25)) {
      const candidates = d048Packs(size);
      expect(candidates.length, `pack size ${size}`).toBeLessThanOrEqual(1);
      expect(packsPerPlayerFor(size), `pack size ${size}`).toBe(candidates[0]);
    }

    for (const picks of PICKS) {
      const options = packSizeOptions(picks);
      expect(options.length).toBeGreaterThan(0);
      expect([...options].sort((a, b) => a - b)).toEqual(options);
      expect(new Set(options).size).toBe(options.length);

      // Every option: exact multiple of the format, within the API limits,
      // 42..50 cards per player in at most 4 packs.
      for (const size of options) {
        const label = `${size} with pick ${picks}`;
        expect(Number.isInteger(size), label).toBe(true);
        expect(size % picks, label).toBe(0);
        expect(size, label).toBeGreaterThanOrEqual(
          DRAFT_CONFIG_LIMITS.packSize.min,
        );
        expect(size, label).toBeLessThanOrEqual(
          DRAFT_CONFIG_LIMITS.packSize.max,
        );
        const packs = packsPerPlayerFor(size);
        expect(packs, label).toBeDefined();
        const total = (packs ?? 0) * size;
        expect(packs, label).toBeGreaterThanOrEqual(
          DRAFT_CONFIG_LIMITS.packsPerPlayer.min,
        );
        expect(packs, label).toBeLessThanOrEqual(MAX_PACKS);
        expect(total, label).toBeGreaterThanOrEqual(MIN_CARDS_PER_PLAYER);
        expect(total, label).toBeLessThanOrEqual(MAX_CARDS_PER_PLAYER);
      }

      // No valid size within the API limits is missing.
      const valid = range(
        DRAFT_CONFIG_LIMITS.packSize.min,
        DRAFT_CONFIG_LIMITS.packSize.max,
      ).filter((size) => size % picks === 0 && d048Packs(size).length > 0);
      expect(options).toEqual(valid);
    }

    // Defaults of each format.
    expect(formatDefaults(1)).toEqual({ packSize: 15, packsPerPlayer: 3 });
    expect(formatDefaults(2)).toEqual({ packSize: 14, packsPerPlayer: 3 });
    for (const picks of PICKS) {
      const defaults = formatDefaults(picks);
      expect(packSizeOptions(picks)).toContain(defaults.packSize);
      expect(packsPerPlayerFor(defaults.packSize)).toBe(
        defaults.packsPerPlayer,
      );
    }

    // A new draft: Pick 1, 15x3, the admin plays (A-019, D-048). The
    // players are not a setting: they are the joined members (D-050).
    expect(DEFAULT_DRAFT_SETTINGS).toEqual({
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
      adminPlays: true,
    });
  });
});
