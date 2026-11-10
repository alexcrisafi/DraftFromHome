// The pick timer on the screen (M10-T9, D-059, A-062): pure functions on the
// server clock. The phone's wall clock (Date) is never an input: the time
// elapsed since the answer is read from a monotonic clock (performance.now).

// The timer of the open pack as the server told it (GET /pack, 409
// timer_not_expired): both on the server clock, in ms.
export type ServerTimer = { deadline: number; now: number };

const MINUTE_MS = 60_000;

// The minutes left, rounded up; 0 when the time is over.
export function minutesLeft(ms: number): number {
  return ms <= 0 ? 0 : Math.ceil(ms / MINUTE_MS);
}

export const EXPIRED_TEXT = "Tempo scaduto: l'app sceglie per te…";

export function timerText(minutes: number): string {
  if (minutes <= 0) {
    return EXPIRED_TEXT;
  }
  return minutes === 1
    ? "Hai ancora 1 minuto"
    : `Hai ancora ${String(minutes)} minuti`;
}

// The time left: (deadline − now) of the answer, minus the time elapsed
// since (`startedAt` and `perfNow` are performance.now() readings).
export function remainingMs(
  timer: ServerTimer,
  startedAt: number,
  perfNow: number,
): number {
  return Math.max(0, timer.deadline - timer.now - (perfNow - startedAt));
}

// The filled part of the timer ring and bar, 0 to 1 (M10-T23, D-080,
// M10-T26, D-083): leftMs over the time of that pack (`durationMs` of the
// server), clamped. Not a number, or a bad total, counts as empty.
export function timerRatio(leftMs: number, totalMs: number): number {
  if (Number.isNaN(leftMs) || !Number.isFinite(totalMs) || totalMs <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, leftMs / totalMs));
}
