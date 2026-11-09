// Time zones whose local hour is known at the real clock, for the tests of
// the messages sent after a start or a pick (M4-T1-AC5, M5-T2, M10-T4-AC7).
// Those paths use the real clock, so a test that checks the night flag
// (00:00–07:59 local, A-001, A-042) gives every player a zone where it is
// surely day or night right now.
import { expect } from "vitest";

// Local hours used for the night check.
export const NIGHT_HOUR = 3;
export const DAY_HOUR = 15;

// An IANA zone (Etc/GMT±N) where the local hour is `hour` at `now`. Etc
// names have the inverted sign: Etc/GMT-3 is UTC+3.
export function zoneWithLocalHour(hour: number, now = Date.now()): string {
  const utcHour = new Date(now).getUTCHours();
  let offset = (((hour - utcHour) % 24) + 24) % 24;
  if (offset > 14) {
    offset -= 24;
  }
  const zone =
    offset === 0
      ? "Etc/GMT"
      : offset > 0
        ? `Etc/GMT-${String(offset)}`
        : `Etc/GMT+${String(-offset)}`;
  const local = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  expect(local, `local hour in ${zone}`).toBe(hour);
  return zone;
}
