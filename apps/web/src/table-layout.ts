// Pure helpers of the oval table (M4-T3, D-041): where each seat sits, how
// a wait and an arrival time read (D-060, A-055) and which arrow shows the
// passing direction.
import type { PassDirection } from "./api";

// Seat centres on an ellipse, in % of the table box. The seats sit a little
// outside the oval rim (see styles.css, .table-oval).
export const SEAT_RADIUS_X_PERCENT = 37;
export const SEAT_RADIUS_Y_PERCENT = 40;

export type SeatPosition = {
  seatNo: number;
  leftPercent: number;
  topPercent: number;
};

// The seat `me` (or seat 0 for a member who does not play) at the bottom,
// the others clockwise in seat order (D-041). Screen y grows downwards, so
// 90° is the bottom and a growing angle turns clockwise.
export function seatPositions(
  count: number,
  mySeatNo: number | null,
): SeatPosition[] {
  const bottom = mySeatNo ?? 0;
  const positions: SeatPosition[] = [];
  for (let seatNo = 0; seatNo < count; seatNo += 1) {
    const step = (seatNo - bottom + count) % count;
    const angle = ((90 + (step * 360) / count) * Math.PI) / 180;
    positions.push({
      seatNo,
      leftPercent: 50 + SEAT_RADIUS_X_PERCENT * Math.cos(angle),
      topPercent: 50 + SEAT_RADIUS_Y_PERCENT * Math.sin(angle),
    });
  }
  return positions;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// A pack younger than a minute has just arrived (D-060): «ora».
export function isJustArrived(ms: number): boolean {
  return ms < MINUTE_MS;
}

// How long a seat has been waiting (D-060, which changes A-012): «ora»
// under a minute, then «5 min», «3 h», «2 g», rounded down.
export function formatWait(ms: number): string {
  if (isJustArrived(ms)) {
    return "ora";
  }
  if (ms < HOUR_MS) {
    return `${Math.floor(ms / MINUTE_MS)} min`;
  }
  if (ms < DAY_MS) {
    return `${Math.floor(ms / HOUR_MS)} h`;
  }
  return `${Math.floor(ms / DAY_MS)} g`;
}

// The days of the month that elide the article (A-055): «l'8 nov», «l'11 nov».
const ELIDED_DAYS: ReadonlySet<string> = new Set(["8", "11"]);

type ZonedParts = {
  date: string;
  day: string;
  month: string;
  time: string;
};

function zonedFormat(timeZone: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("it-IT", { ...options, timeZone });
  } catch {
    // An unknown time zone: the browser's one.
    return new Intl.DateTimeFormat("it-IT", options);
  }
}

function zonedParts(at: number, format: Intl.DateTimeFormat): ZonedParts {
  const parts = new Map<string, string>();
  for (const part of format.formatToParts(at)) {
    parts.set(part.type, part.value);
  }
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.get(type) ?? "";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    day: part("day"),
    month: part("month"),
    // Hours always with two digits (A-055): «09:05».
    time: `${part("hour").padStart(2, "0")}:${part("minute").padStart(2, "0")}`,
  };
}

// When a pack arrived, in the user's time zone (D-060, A-055): «alle 14:32»
// on the same calendar date as `now`, else «il 7 nov alle 14:32».
export function arrivalPhrase(
  at: number,
  now: number,
  timeZone: string,
): string {
  const format = zonedFormat(timeZone);
  const arrival = zonedParts(at, format);
  if (arrival.date === zonedParts(now, format).date) {
    return `alle ${arrival.time}`;
  }
  const article = ELIDED_DAYS.has(arrival.day) ? "l'" : "il ";
  return `${article}${arrival.day} ${arrival.month} alle ${arrival.time}`;
}

// Direction 1 passes to seat + 1, which is clockwise on this table.
export function directionSymbol(direction: PassDirection): string {
  return direction === 1 ? "↻" : "↺";
}

// The seat that receives the packs of `seatNo` in this round.
export function nextSeat(
  seatNo: number,
  direction: PassDirection,
  count: number,
): number {
  return (seatNo + direction + count) % count;
}
