// Pure helpers of the oval table (M4-T3, D-041): where each seat sits, how
// a wait reads and which arrow shows the passing direction.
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

// How long a seat has been waiting (A-012): «da poco», «da 5 min»,
// «da 3 h», «da 2 g».
export function formatWait(ms: number): string {
  if (ms < MINUTE_MS) {
    return "da poco";
  }
  if (ms < HOUR_MS) {
    return `da ${Math.floor(ms / MINUTE_MS)} min`;
  }
  if (ms < DAY_MS) {
    return `da ${Math.floor(ms / HOUR_MS)} h`;
  }
  return `da ${Math.floor(ms / DAY_MS)} g`;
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
