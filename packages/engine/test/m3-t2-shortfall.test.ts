import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cubeShortfall } from "../src/index";
import type { DraftConfig } from "../src/index";

// Acceptance tests for M3-T2, engine side (requirements: Configurazione del
// draft; D-036). cubeShortfall(config, availableCards) says whether the cube
// is big enough for the configuration:
// - required = players x packsPerPlayer x packSize;
// - available = the cards given (found cards only, counted by the worker);
// - missing = required - available, never below 0.

const CONFIG: DraftConfig = {
  players: 8,
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
};
// 8 x 3 x 15.
const REQUIRED = 360;

describe("M3-T2 cubeShortfall", () => {
  it("M3-T2-AC3: a cube with exactly the required cards misses nothing", () => {
    expect(cubeShortfall(CONFIG, REQUIRED)).toEqual({
      required: REQUIRED,
      available: REQUIRED,
      missing: 0,
    });
  });

  it("M3-T2-AC3: a short cube reports how many cards are missing", () => {
    expect(cubeShortfall(CONFIG, 300)).toEqual({
      required: REQUIRED,
      available: 300,
      missing: 60,
    });
    expect(cubeShortfall(CONFIG, REQUIRED - 1)).toEqual({
      required: REQUIRED,
      available: REQUIRED - 1,
      missing: 1,
    });
    expect(cubeShortfall(CONFIG, 0)).toEqual({
      required: REQUIRED,
      available: 0,
      missing: REQUIRED,
    });
  });

  it("M3-T2-AC3: a cube with more cards than required misses nothing", () => {
    expect(cubeShortfall(CONFIG, 540)).toEqual({
      required: REQUIRED,
      available: 540,
      missing: 0,
    });
  });

  it("M3-T2-AC3: picksPerPass does not change the required cards", () => {
    const pickTwo: DraftConfig = { ...CONFIG, packSize: 14, picksPerPass: 2 };
    expect(cubeShortfall(pickTwo, 100)).toEqual({
      required: 8 * 3 * 14,
      available: 100,
      missing: 8 * 3 * 14 - 100,
    });
  });

  it("M3-T2-AC3: missing is max(0, players x packs x size - available) for every config", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 5, max: 20 }),
        fc.integer({ min: 1, max: 3 }),
        fc.nat({ max: 1000 }),
        (players, packsPerPlayer, packSize, picksPerPass, available) => {
          const required = players * packsPerPlayer * packSize;
          const result = cubeShortfall(
            { players, packsPerPlayer, packSize, picksPerPass },
            available,
          );
          expect(result).toEqual({
            required,
            available,
            missing: Math.max(0, required - available),
          });
        },
      ),
    );
  });
});
