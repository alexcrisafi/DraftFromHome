import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { remainingMs, timerRatio } from "../src/pick-timer.ts";

// Acceptance tests for M10-T23, unit part: the fill of the amber ring around
// a seat on the table (D-080, A-073; M10-T23-AC1, AC4).
//
// Contract of apps/web/src/pick-timer.ts (pure, no clock of its own):
// - timerRatio(leftMs, totalMs): the filled part of the ring (and of the
//   pick bar), leftMs / totalMs clamped to [0, 1]; NaN gives 0. 0 means no
//   ring. Here totalMs is a 15-card pack (15 min); other totals: M10-T26.
// - remainingMs(timer, startedAt, perfNow) (M10-T9): the time left from the
//   server clock only, {deadline, now} of GET /table and two readings of a
//   monotonic clock. The phone's wall clock (Date) is never an input (AC4,
//   D-041).
//
// UI contract (e2e: apps/web/e2e/m10-t23-seat-timer-ring.dev.spec.ts):
// <svg data-testid="seat-timer-ring" aria-hidden="true"> inside the seat's
// avatar, one <circle> with stroke #c2610a, pathLength 100 and
// stroke-dasharray "<timerRatio × 100> 100"; no svg when the ratio is 0.

const MINUTE = 60_000;
const PICK_TIMER_MS = 15 * MINUTE;

describe("M10-T23 ring fill", () => {
  it("M10-T23-AC1: the ring is full with 15 minutes left and half full with 7.5 minutes", () => {
    expect(timerRatio(PICK_TIMER_MS, PICK_TIMER_MS)).toBe(1);
    expect(timerRatio(7.5 * MINUTE, PICK_TIMER_MS)).toBe(0.5);
    expect(timerRatio(3 * MINUTE, PICK_TIMER_MS)).toBeCloseTo(0.2, 10);
    expect(timerRatio(MINUTE, PICK_TIMER_MS)).toBeCloseTo(1 / 15, 10);
  });

  it("M10-T23-AC1: at zero or below the ring is empty (0): it disappears", () => {
    expect(timerRatio(0, PICK_TIMER_MS)).toBe(0);
    expect(timerRatio(-1, PICK_TIMER_MS)).toBe(0);
    expect(timerRatio(-5 * MINUTE, PICK_TIMER_MS)).toBe(0);
  });

  it("M10-T23-AC1: more than 15 minutes still gives a full ring (1), never more", () => {
    expect(timerRatio(PICK_TIMER_MS + 1, PICK_TIMER_MS)).toBe(1);
    expect(timerRatio(20 * MINUTE, PICK_TIMER_MS)).toBe(1);
    expect(timerRatio(Number.POSITIVE_INFINITY, PICK_TIMER_MS)).toBe(1);
  });

  it("M10-T23-AC1: a time left that is not a number gives an empty ring (0)", () => {
    expect(timerRatio(Number.NaN, PICK_TIMER_MS)).toBe(0);
  });

  it("M10-T23-AC1: property: the fill is leftMs / 15 min within [0, 1] and shrinks as the time runs", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -PICK_TIMER_MS, max: 2 * PICK_TIMER_MS }),
        fc.integer({ min: 0, max: PICK_TIMER_MS }),
        (left, elapsed) => {
          const ratio = timerRatio(left, PICK_TIMER_MS);
          expect(ratio).toBeGreaterThanOrEqual(0);
          expect(ratio).toBeLessThanOrEqual(1);
          if (left >= 0 && left <= PICK_TIMER_MS) {
            expect(ratio).toBeCloseTo(left / PICK_TIMER_MS, 10);
          }
          // Never grows with time.
          expect(timerRatio(left - elapsed, PICK_TIMER_MS)).toBeLessThanOrEqual(
            ratio,
          );
        },
      ),
    );
  });
});

describe("M10-T23 ring on the server clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("M10-T23-AC4: the fill follows deadline − now of GET /table and the monotonic time since the answer: 7.5 min left, 60 s later 6.5 min", () => {
    const now = Date.UTC(2026, 10, 10, 15, 0, 0);
    const timer = { deadline: now + 7.5 * MINUTE, now };
    expect(timerRatio(remainingMs(timer, 1_000, 1_000), PICK_TIMER_MS)).toBe(
      0.5,
    );
    expect(
      timerRatio(remainingMs(timer, 1_000, 61_000), PICK_TIMER_MS),
    ).toBeCloseTo(6.5 / 15, 10);
    // After the deadline: no ring.
    expect(
      timerRatio(remainingMs(timer, 1_000, 1_000 + 8 * MINUTE), PICK_TIMER_MS),
    ).toBe(0);
  });

  it("M10-T23-AC4: the phone's wall clock, hours or days off, does not change the fill", () => {
    const now = Date.UTC(2026, 10, 10, 15, 0, 0);
    const timer = { deadline: now + 7.5 * MINUTE, now };
    const reference = timerRatio(
      remainingMs(timer, 500, 30_500),
      PICK_TIMER_MS,
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const skew of [
      0,
      5 * 60 * MINUTE,
      -9 * 60 * MINUTE,
      3 * 24 * 60 * MINUTE,
      -40 * 24 * 60 * MINUTE,
    ]) {
      vi.setSystemTime(now + skew);
      expect(timerRatio(remainingMs(timer, 500, 30_500), PICK_TIMER_MS)).toBe(
        reference,
      );
    }
    expect(reference).toBeCloseTo(7 / 15, 10);
  });
});
