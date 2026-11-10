import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { minutesLeft, remainingMs, timerText } from "../src/pick-timer.ts";

// Acceptance tests for M10-T9 part d, unit part: the time and the text of
// the pick timer bar (D-059, A-062; M10-T9-AC22, AC23, AC24).
//
// Contract of apps/web/src/pick-timer.ts (pure, no clock of its own):
// - minutesLeft(ms): the minutes left, rounded up: ceil(ms / 60000); 0 when
//   ms <= 0.
// - timerText(minutes): «Hai ancora X minuti», «Hai ancora 1 minuto» with 1
//   (A-062), «Tempo scaduto: l'app sceglie per te…» with 0 or less.
// - remainingMs(timer, startedAt, perfNow): the time left of the open pack,
//   from the server clock only: (deadline − now) − (perfNow − startedAt),
//   never below 0. `timer` is {deadline, now} of GET /pack (server time);
//   startedAt and perfNow are readings of a monotonic clock
//   (performance.now()), taken when the answer came and now. The phone's
//   wall clock (Date) is not an input (AC23).

const MINUTE = 60_000;
const PICK_TIMER_MS = 15 * MINUTE;
const EXPIRED_TEXT = "Tempo scaduto: l'app sceglie per te…";

describe("M10-T9 minutes left", () => {
  it("M10-T9-AC22: the minutes are rounded up: 15 min → 15, 14:59 → 15, 60 s → 1, 61 s → 2, 1 ms → 1", () => {
    expect(minutesLeft(PICK_TIMER_MS)).toBe(15);
    expect(minutesLeft(PICK_TIMER_MS - 1000)).toBe(15);
    expect(minutesLeft(14 * MINUTE)).toBe(14);
    expect(minutesLeft(14 * MINUTE + 1)).toBe(15);
    expect(minutesLeft(61_000)).toBe(2);
    expect(minutesLeft(MINUTE)).toBe(1);
    expect(minutesLeft(59_999)).toBe(1);
    expect(minutesLeft(1)).toBe(1);
  });

  it("M10-T9-AC22: no time left gives 0 minutes, also below zero", () => {
    expect(minutesLeft(0)).toBe(0);
    expect(minutesLeft(-1)).toBe(0);
    expect(minutesLeft(-5 * MINUTE)).toBe(0);
  });

  it("M10-T9-AC22: property: for any time left in (0, 15 min] the minutes are ceil(ms / 60000), between 1 and 15", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: PICK_TIMER_MS }), (ms) => {
        const minutes = minutesLeft(ms);
        expect(minutes).toBe(Math.ceil(ms / MINUTE));
        expect(minutes).toBeGreaterThanOrEqual(1);
        expect(minutes).toBeLessThanOrEqual(15);
        // Rounded up: never less time shown than there is.
        expect(minutes * MINUTE).toBeGreaterThanOrEqual(ms);
        expect((minutes - 1) * MINUTE).toBeLessThan(ms);
      }),
    );
  });
});

describe("M10-T9 timer text", () => {
  it("M10-T9-AC22: «Hai ancora X minuti» from 2 to 15 minutes", () => {
    expect(timerText(15)).toBe("Hai ancora 15 minuti");
    expect(timerText(7)).toBe("Hai ancora 7 minuti");
    expect(timerText(2)).toBe("Hai ancora 2 minuti");
  });

  it("M10-T9-AC22: «Hai ancora 1 minuto» with one minute (A-062)", () => {
    expect(timerText(1)).toBe("Hai ancora 1 minuto");
  });

  it("M10-T9-AC24: at zero the text is «Tempo scaduto: l'app sceglie per te…» (A-062)", () => {
    expect(timerText(0)).toBe(EXPIRED_TEXT);
    expect(timerText(-3)).toBe(EXPIRED_TEXT);
  });

  it("M10-T9-AC22: the text of the time left reads the rounded-up minutes: 61 s «Hai ancora 2 minuti», 60 s and 1 s «Hai ancora 1 minuto», 0 the expired text", () => {
    expect(timerText(minutesLeft(61_000))).toBe("Hai ancora 2 minuti");
    expect(timerText(minutesLeft(MINUTE))).toBe("Hai ancora 1 minuto");
    expect(timerText(minutesLeft(1000))).toBe("Hai ancora 1 minuto");
    expect(timerText(minutesLeft(0))).toBe(EXPIRED_TEXT);
  });
});

describe("M10-T9 time from the server clock", () => {
  it("M10-T9-AC23: the time left is (deadline − now) of the server minus the monotonic time elapsed since the answer", () => {
    const now = Date.UTC(2026, 10, 10, 12, 0, 0);
    const timer = { deadline: now + 10 * MINUTE, now };
    expect(remainingMs(timer, 5000, 5000)).toBe(10 * MINUTE);
    expect(remainingMs(timer, 5000, 5000 + 30_000)).toBe(10 * MINUTE - 30_000);
    expect(remainingMs(timer, 0, 9 * MINUTE + 59_000)).toBe(1000);
  });

  it("M10-T9-AC24: the time left stops at zero, also long after the deadline", () => {
    const now = 1_000_000;
    const timer = { deadline: now + MINUTE, now };
    expect(remainingMs(timer, 0, MINUTE)).toBe(0);
    expect(remainingMs(timer, 0, 2 * MINUTE)).toBe(0);
    // A deadline already behind the server time (a late answer).
    expect(remainingMs({ deadline: now - 1000, now }, 0, 0)).toBe(0);
  });

  it("M10-T9-AC23: property: the time left depends only on deadline − now and on the elapsed monotonic time, never on the absolute times", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: -PICK_TIMER_MS, max: 2 * PICK_TIMER_MS }),
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: 0, max: 3 * PICK_TIMER_MS }),
        fc.integer({ min: -7_200_000, max: 7_200_000 }),
        (now, left, startedAt, elapsed, shift) => {
          const timer = { deadline: now + left, now };
          const expected = Math.max(0, left - elapsed);
          expect(remainingMs(timer, startedAt, startedAt + elapsed)).toBe(
            expected,
          );
          // The same timer seen from another absolute instant (another
          // server time, another monotonic origin): the same time left.
          expect(
            remainingMs(
              { deadline: timer.deadline + shift, now: timer.now + shift },
              startedAt + Math.abs(shift),
              startedAt + Math.abs(shift) + elapsed,
            ),
          ).toBe(expected);
        },
      ),
    );
  });

  it("M10-T9-AC23: the phone's wall clock does not change the time left", () => {
    const realNow = Date.now;
    try {
      const now = 1_700_000_000_000;
      const timer = { deadline: now + 10 * MINUTE, now };
      const before = remainingMs(timer, 100, 100 + 30_000);
      for (const offset of [3_600_000, -3_600_000]) {
        Date.now = () => realNow() + offset;
        expect(remainingMs(timer, 100, 100 + 30_000)).toBe(before);
      }
      expect(before).toBe(10 * MINUTE - 30_000);
    } finally {
      Date.now = realNow;
    }
  });
});
