// Pure helpers of the oval table (M4-T3, D-041): where each seat and its
// pack stack sit (D-063, A-063), how a wait, a queue and an arrival time
// read (D-060, A-055) and which arrow shows the passing direction.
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

// The table box is 6 wide and 7 tall (styles.css, .table): one % of its
// height is this many % of its width.
export const TABLE_HEIGHT_PER_WIDTH = 7 / 6;

// The boxes the stack placement keeps apart, in px (styles.css): a seat
// (.seat, the avatar with room for the ring included) and the widest
// stack, three pack backs (.seat-packs) with the «+N» badge sticking out
// of their top-right corner (.pack-more, A-063).
export const SEAT_BOX_WIDTH_PX = 84;
export const SEAT_BOX_HEIGHT_PX = 76;
export const STACK_WIDTH_PX = 24;
export const STACK_HEIGHT_PX = 19;
// How far «+N» sticks out of the backs, up and to the right (.pack-more,
// top and right).
export const PACK_MORE_OVERHANG_PX = 4;
// Space between the seat box and its stack.
export const STACK_GAP_PX = 3;

// A seat below the centre has the label «Pacchetto X di Y» between it and
// the centre: its stack leans that much less sideways than the ray to the
// centre, so it sits over the seat, clear of the label and of the rim.
export const LOWER_STACK_SIDEWAYS_FACTOR = 0.5;

export type StackOffset = { xPx: number; yPx: number };

// Where the centre of a seat's pack backs sits, in px from the seat centre
// (D-063, A-063). The whole stack, «+N» included, is centred along the ray
// from the seat towards the table centre, just past the edge of the seat
// box, so the stack stays attached to its seat and lies on the oval. The
// direction does not depend on the table width.
export function packStackOffset(position: SeatPosition): StackOffset {
  let ux = 50 - position.leftPercent;
  let uy = (50 - position.topPercent) * TABLE_HEIGHT_PER_WIDTH;
  if (uy < 0) {
    ux *= LOWER_STACK_SIDEWAYS_FACTOR;
  }
  const length = Math.hypot(ux, uy);
  if (length === 0) {
    return { xPx: 0, yPx: 0 };
  }
  ux /= length;
  uy /= length;
  // The distance at which the whole stack box just clears the seat box.
  const halfX =
    (SEAT_BOX_WIDTH_PX + STACK_WIDTH_PX + PACK_MORE_OVERHANG_PX) / 2 +
    STACK_GAP_PX;
  const halfY =
    (SEAT_BOX_HEIGHT_PX + STACK_HEIGHT_PX + PACK_MORE_OVERHANG_PX) / 2 +
    STACK_GAP_PX;
  const distance = Math.min(
    Math.abs(ux) > 1e-9 ? halfX / Math.abs(ux) : Infinity,
    Math.abs(uy) > 1e-9 ? halfY / Math.abs(uy) : Infinity,
  );
  // The backs sit left of and below the centre of the whole stack: the
  // badge sticks out up and to the right.
  const shift = PACK_MORE_OVERHANG_PX / 2;
  const round = (value: number): number => Math.round(value * 10) / 10;
  return {
    xPx: round(distance * ux - shift),
    yPx: round(distance * uy + shift),
  };
}

// A stack draws one pack back per queued pack up to this many, then «+N»
// (A-063).
export const MAX_DRAWN_PACKS = 3;

// «1 pacchetto in coda», «2 pacchetti in coda» (D-063).
export function queuePhrase(packs: number): string {
  return packs === 1 ? "1 pacchetto in coda" : `${packs} pacchetti in coda`;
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

// «alle» and the time never break apart (M10-T13-AC9).
const AT = "alle\u00a0";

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
    return `${AT}${arrival.time}`;
  }
  const article = ELIDED_DAYS.has(arrival.day) ? "l'" : "il ";
  return `${article}${arrival.day} ${arrival.month} ${AT}${arrival.time}`;
}

// Direction 1 passes to seat + 1, which is clockwise on this table.
export function directionSymbol(direction: PassDirection): string {
  return direction === 1 ? "↻" : "↺";
}
