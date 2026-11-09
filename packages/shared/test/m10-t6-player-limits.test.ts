import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_CONFIG_LIMITS,
  PLAYER_LIMITS,
  cardsPerPlayer,
  cubeCheckFor,
  maxPlayersForCube,
  packSizeOptions,
  packsPerPlayerFor,
} from "../src/index";

// Acceptance tests for M10-T6, shared part: the players are the joined
// members, not a setting (D-050, DEV-013, A-009 as changed by D-050).
//
// - PLAYER_LIMITS = { min: 2, max: 8 }: how many joined members a draft
//   starts with (D-050).
// - DRAFT_CONFIG_LIMITS and DEFAULT_DRAFT_SETTINGS have no `players` any
//   more (A-009, A-019 as changed by D-050).
// - cardsPerPlayer({ packsPerPlayer, packSize }): the cards each player has
//   at the end (D-048); it never depends on the joined members (AC12).
// - cubeCheckFor(config, players, available): { players, required,
//   available, missing, enough }, with required = players x packsPerPlayer
//   x packSize and missing = max(0, required - available) (AC9).
// - maxPlayersForCube(config, available): for how many players the cube is
//   enough, min(8, floor(available / cardsPerPlayer)), from 0 to 8 (AC9).

// Pick 1, 15 x 3: 45 cards a player (A-019 as changed by D-048, D-050).
const DEFAULT_CONFIG = {
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
};
// Pick 1, 20 x 5: 100 cards a player (A-009 API limits, not D-048).
const BIG_CONFIG = {
  packsPerPlayer: 5,
  packSize: 20,
  picksPerPass: 1,
};
// The found cards of the fixture cube (540 rows, one not found).
const FIXTURE_FOUND = 539;

function expectedCheck(
  config: { packsPerPlayer: number; packSize: number },
  players: number,
  available: number,
) {
  const required = players * config.packsPerPlayer * config.packSize;
  const missing = Math.max(0, required - available);
  return { players, required, available, missing, enough: missing === 0 };
}

describe("M10-T6 player limits", () => {
  it("M10-T6-AC9: PLAYER_LIMITS is 2..8 and players is no longer a setting (D-050)", () => {
    expect(PLAYER_LIMITS).toEqual({ min: 2, max: 8 });
    // A-009 as changed by D-050: only the three pack fields are limits of
    // the configuration.
    expect(DRAFT_CONFIG_LIMITS).toEqual({
      packsPerPlayer: { min: 1, max: 5 },
      packSize: { min: 5, max: 20 },
      picksPerPass: { min: 1, max: 2 },
    });
    expect(Object.keys(DRAFT_CONFIG_LIMITS)).not.toContain("players");
    // A-019 as changed by D-048 and D-050: Pick 1, 15 x 3, the admin plays.
    expect(DEFAULT_DRAFT_SETTINGS).toEqual({
      packsPerPlayer: 3,
      packSize: 15,
      picksPerPass: 1,
      adminPlays: true,
    });
    expect(Object.keys(DEFAULT_DRAFT_SETTINGS)).not.toContain("players");
  });

  it("M10-T6-AC9: cubeCheckFor counts players x packs x pack size against the found cards", () => {
    // Setup with no joined member: the check is for 2 players.
    expect(cubeCheckFor(DEFAULT_CONFIG, 2, 0)).toEqual({
      players: 2,
      required: 90,
      available: 0,
      missing: 90,
      enough: false,
    });
    // One card short, exactly enough, more than enough.
    expect(cubeCheckFor(DEFAULT_CONFIG, 2, 89)).toEqual({
      players: 2,
      required: 90,
      available: 89,
      missing: 1,
      enough: false,
    });
    expect(cubeCheckFor(DEFAULT_CONFIG, 2, 90)).toEqual({
      players: 2,
      required: 90,
      available: 90,
      missing: 0,
      enough: true,
    });
    expect(cubeCheckFor(DEFAULT_CONFIG, 8, 360)).toEqual({
      players: 8,
      required: 360,
      available: 360,
      missing: 0,
      enough: true,
    });
    expect(cubeCheckFor(DEFAULT_CONFIG, 8, 359)).toEqual({
      players: 8,
      required: 360,
      available: 359,
      missing: 1,
      enough: false,
    });
    // The fixture cube with 20 x 5: enough for 2, 261 short for 8.
    expect(cubeCheckFor(BIG_CONFIG, 2, FIXTURE_FOUND)).toEqual({
      players: 2,
      required: 200,
      available: FIXTURE_FOUND,
      missing: 0,
      enough: true,
    });
    expect(cubeCheckFor(BIG_CONFIG, 8, FIXTURE_FOUND)).toEqual({
      players: 8,
      required: 800,
      available: FIXTURE_FOUND,
      missing: 261,
      enough: false,
    });
    expect(cubeCheckFor(BIG_CONFIG, 6, FIXTURE_FOUND)).toEqual({
      players: 6,
      required: 600,
      available: FIXTURE_FOUND,
      missing: 61,
      enough: false,
    });
  });

  it("M10-T6-AC9: maxPlayersForCube goes from 0 to 8 at the edges", () => {
    // 45 cards a player.
    const edges: [number, number][] = [
      [0, 0],
      [44, 0],
      [45, 1],
      [89, 1],
      [90, 2],
      [134, 2],
      [135, 3],
      [359, 7],
      [360, 8],
      [361, 8],
      [FIXTURE_FOUND, 8],
      [100_000, 8],
    ];
    for (const [available, players] of edges) {
      expect(maxPlayersForCube(DEFAULT_CONFIG, available), `${available}`).toBe(
        players,
      );
    }
    // 100 cards a player: the fixture cube is enough for 5.
    expect(maxPlayersForCube(BIG_CONFIG, FIXTURE_FOUND)).toBe(5);
    expect(maxPlayersForCube(BIG_CONFIG, 199)).toBe(1);
    expect(maxPlayersForCube(BIG_CONFIG, 200)).toBe(2);
    expect(maxPlayersForCube(BIG_CONFIG, 800)).toBe(8);
    // The smallest API config: 5 cards a player.
    const tiny = { packsPerPlayer: 1, packSize: 5, picksPerPass: 1 };
    expect(maxPlayersForCube(tiny, 9)).toBe(1);
    expect(maxPlayersForCube(tiny, 10)).toBe(2);
    expect(maxPlayersForCube(tiny, 40)).toBe(8);
    expect(maxPlayersForCube(tiny, 41)).toBe(8);
  });

  it("M10-T6-AC9: maxPlayersForCube is the largest count in 0..8 that cubeCheckFor says is enough", () => {
    const config = fc.record({
      packsPerPlayer: fc.integer({
        min: DRAFT_CONFIG_LIMITS.packsPerPlayer.min,
        max: DRAFT_CONFIG_LIMITS.packsPerPlayer.max,
      }),
      packSize: fc.integer({
        min: DRAFT_CONFIG_LIMITS.packSize.min,
        max: DRAFT_CONFIG_LIMITS.packSize.max,
      }),
      picksPerPass: fc.constant(1),
    });
    fc.assert(
      fc.property(config, fc.nat({ max: 2_000 }), (cfg, available) => {
        const max = maxPlayersForCube(cfg, available);
        expect(Number.isInteger(max)).toBe(true);
        expect(max).toBeGreaterThanOrEqual(0);
        expect(max).toBeLessThanOrEqual(PLAYER_LIMITS.max);
        expect(max).toBe(
          Math.min(
            PLAYER_LIMITS.max,
            Math.floor(available / (cfg.packsPerPlayer * cfg.packSize)),
          ),
        );
        for (let players = 1; players <= PLAYER_LIMITS.max; players += 1) {
          const check = cubeCheckFor(cfg, players, available);
          expect(check).toEqual(expectedCheck(cfg, players, available));
          expect(check.enough, `${players} players`).toBe(players <= max);
        }
      }),
    );
  });

  it("M10-T6-AC12: the cards per player do not depend on the joined members", () => {
    // Every D-048 choice of the page: the same cards a player for 2 and 8.
    for (const picks of [1, 2]) {
      for (const packSize of packSizeOptions(picks)) {
        const packsPerPlayer = packsPerPlayerFor(packSize) ?? 0;
        const cfg = { packsPerPlayer, packSize, picksPerPass: picks };
        const cards = cardsPerPlayer(cfg);
        expect(cards, `${packsPerPlayer} x ${packSize}`).toBe(
          packsPerPlayer * packSize,
        );
        // One more joined member only changes the cube check: required
        // grows by exactly the cards of one player.
        for (let players = 2; players < 8; players += 1) {
          const now = cubeCheckFor(cfg, players, FIXTURE_FOUND);
          const next = cubeCheckFor(cfg, players + 1, FIXTURE_FOUND);
          expect(next.required - now.required).toBe(cards);
          expect(next.available).toBe(now.available);
        }
      }
    }
    expect(cardsPerPlayer(DEFAULT_CONFIG)).toBe(45);
    expect(cardsPerPlayer({ packsPerPlayer: 4, packSize: 11 })).toBe(44);
    expect(cardsPerPlayer(BIG_CONFIG)).toBe(100);
  });
});
