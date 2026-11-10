import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { remainingMs, timerRatio } from "../src/pick-timer.ts";

// Acceptance tests for M10-T26-AC3, unit part (D-083): the pick bar and the
// seat ring start full and empty over the time of that pack.
//
// Contract of apps/web/src/pick-timer.ts: timerRatio(leftMs, totalMs) =
// leftMs / totalMs clamped to [0, 1]; totalMs is `durationMs` of GET /pack
// or of the seat in GET /table. NaN, a total of 0 or less, or a total that
// is not finite give 0 (no ring).

const MINUTE = 60_000;

describe("M10-T26 fill over the pack's own time", () => {
  it("M10-T26-AC3: a 5-minute pack is full at 5 minutes left and half full at 2.5", () => {
    expect(timerRatio(5 * MINUTE, 5 * MINUTE)).toBe(1);
    expect(timerRatio(2.5 * MINUTE, 5 * MINUTE)).toBe(0.5);
    expect(timerRatio(MINUTE, 5 * MINUTE)).toBeCloseTo(0.2, 10);
  });

  it("M10-T26-AC3: a 2-minute pack starts full, not at 2/15", () => {
    expect(timerRatio(2 * MINUTE, 2 * MINUTE)).toBe(1);
    expect(timerRatio(MINUTE, 2 * MINUTE)).toBe(0.5);
  });

  it("M10-T26-AC3: the same time left fills differently with different totals", () => {
    expect(timerRatio(3 * MINUTE, 15 * MINUTE)).toBeCloseTo(0.2, 10);
    expect(timerRatio(3 * MINUTE, 6 * MINUTE)).toBe(0.5);
    expect(timerRatio(3 * MINUTE, 3 * MINUTE)).toBe(1);
  });

  it("M10-T26-AC3: clamped to [0, 1]; a bad total gives 0", () => {
    expect(timerRatio(6 * MINUTE, 5 * MINUTE)).toBe(1);
    expect(timerRatio(0, 5 * MINUTE)).toBe(0);
    expect(timerRatio(-MINUTE, 5 * MINUTE)).toBe(0);
    expect(timerRatio(Number.NaN, 5 * MINUTE)).toBe(0);
    expect(timerRatio(MINUTE, 0)).toBe(0);
    expect(timerRatio(MINUTE, -MINUTE)).toBe(0);
    expect(timerRatio(MINUTE, Number.NaN)).toBe(0);
  });

  it("M10-T26-AC3: with the server clock: a 4-minute pack opened 1 minute ago is 3/4 full", () => {
    const now = Date.UTC(2026, 10, 10, 15, 0, 0);
    const timer = { deadline: now + 3 * MINUTE, now };
    expect(timerRatio(remainingMs(timer, 0, 0), 4 * MINUTE)).toBe(0.75);
    expect(timerRatio(remainingMs(timer, 0, MINUTE), 4 * MINUTE)).toBe(0.5);
  });

  it("M10-T26-AC3: property: ratio = left / total within [0, 1] for every pack time of 1 to 15 minutes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 15 }),
        fc.integer({ min: -20 * MINUTE, max: 20 * MINUTE }),
        (cards, left) => {
          const total = cards * MINUTE;
          const ratio = timerRatio(left, total);
          expect(ratio).toBeGreaterThanOrEqual(0);
          expect(ratio).toBeLessThanOrEqual(1);
          if (left >= 0 && left <= total) {
            expect(ratio).toBeCloseTo(left / total, 10);
          }
        },
      ),
    );
  });
});
