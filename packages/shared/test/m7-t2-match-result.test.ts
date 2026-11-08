import { describe, expect, it } from "vitest";
import {
  MATCH_BEST_OF,
  MATCH_WINS_NEEDED,
  isValidMatchResult,
} from "../src/index";

// Acceptance test for M7-T2-AC6, shared part: the result of a best-of-3
// match (A-003, A-025, D-043).
//
// isValidMatchResult({gamesHome, gamesAway, gamesDraw}): integers >= 0;
// gamesHome and gamesAway at most MATCH_WINS_NEEDED (2) and not both 2;
// total games (draws included) at most MATCH_BEST_OF (3) and at least 1
// (0-0-0 is not a result: «non giocato» is used instead).

type Result = { gamesHome: number; gamesAway: number; gamesDraw: number };

function result(
  gamesHome: number,
  gamesAway: number,
  gamesDraw: number,
): Result {
  return { gamesHome, gamesAway, gamesDraw };
}

function label(r: Result): string {
  return `${String(r.gamesHome)}-${String(r.gamesAway)}-${String(r.gamesDraw)}`;
}

// Every valid result, written out (home-away-draw).
const VALID: readonly string[] = [
  // 1 game
  "1-0-0",
  "0-1-0",
  "0-0-1",
  // 2 games
  "2-0-0",
  "0-2-0",
  "1-1-0",
  "1-0-1",
  "0-1-1",
  "0-0-2",
  // 3 games
  "2-1-0",
  "1-2-0",
  "2-0-1",
  "0-2-1",
  "1-1-1",
  "1-0-2",
  "0-1-2",
  "0-0-3",
];

describe("M7-T2 match result validation", () => {
  it("M7-T2-AC6: best of 3, 2 wins needed", () => {
    expect(MATCH_BEST_OF).toBe(3);
    expect(MATCH_WINS_NEEDED).toBe(2);
  });

  it("M7-T2-AC6: exactly the 17 listed results are valid among all of 0..4 games each", () => {
    const valid = new Set(VALID);
    expect(valid.size).toBe(17);
    for (let h = 0; h <= 4; h += 1) {
      for (let a = 0; a <= 4; a += 1) {
        for (let d = 0; d <= 4; d += 1) {
          const r = result(h, a, d);
          expect(isValidMatchResult(r), label(r)).toBe(valid.has(label(r)));
        }
      }
    }
  });

  it("M7-T2-AC6: invalid examples from the AC: negative games, more than 3 games, 2-2, 0-0-0", () => {
    const cases: [string, Result][] = [
      ["negative home", result(-1, 2, 0)],
      ["negative away", result(2, -1, 0)],
      ["negative draw", result(1, 0, -1)],
      ["3 home wins", result(3, 0, 0)],
      ["3 away wins", result(0, 3, 0)],
      ["both 2", result(2, 2, 0)],
      ["4 games with draws", result(2, 1, 1)],
      ["4 draws", result(0, 0, 4)],
      ["no games", result(0, 0, 0)],
    ];
    for (const [name, r] of cases) {
      expect(isValidMatchResult(r), name).toBe(false);
    }
  });

  it("M7-T2-AC6: non-integer and non-finite numbers are invalid", () => {
    const cases: [string, Result][] = [
      ["fraction home", result(1.5, 0, 0)],
      ["fraction away", result(0, 0.5, 1)],
      ["fraction draw", result(1, 0, 0.5)],
      ["NaN", result(Number.NaN, 1, 0)],
      ["Infinity", result(Number.POSITIVE_INFINITY, 0, 0)],
      ["-Infinity draw", result(1, 0, Number.NEGATIVE_INFINITY)],
      ["negative draw lowering the total", result(2, 0, -1)],
    ];
    for (const [name, r] of cases) {
      expect(isValidMatchResult(r), name).toBe(false);
    }
  });
});
