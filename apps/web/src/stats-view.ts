// What the statistics page shows of GET /api/groups/:id/stats (M8-T3;
// A-029, A-033, D-046): the minimum samples and the length of the lists live
// here, in one place, and the texts of the numbers.
import type { FirstPickEntry, MainCardStats, PickOrderEntry } from "./api";

// Average pick position only for cards picked at least this many times.
export const MIN_PICKS = 2;
// Main deck win rate only for cards with at least this many matches.
export const MIN_MATCHES = 3;
// The longest lists; the first picks are shorter.
export const TOP_N = 20;
export const TOP_FIRST_PICKS = 10;

type MatchRecord = {
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
};

export function matchesOf(entry: MatchRecord): number {
  return entry.matchesWon + entry.matchesDrawn + entry.matchesLost;
}

// V-P-S: won-drawn-lost, e.g. «2-1-0».
export function recordText(entry: MatchRecord): string {
  return `${entry.matchesWon}-${entry.matchesDrawn}-${entry.matchesLost}`;
}

// A whole percentage, «—» with no data.
export function percentText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

// One decimal with the Italian comma, e.g. «2,5». toFixed rounds the exact
// value of the number, like the rest of the app's arithmetic.
export function averageText(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

// «1 mazzo», «3 mazzi».
export function countText(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

// The most frequent first picks; ties keep the API order (name, key).
export function topFirstPicks(
  entries: readonly FirstPickEntry[],
): FirstPickEntry[] {
  return [...entries]
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_FIRST_PICKS);
}

// The cards picked earliest, among those with enough picks.
export function topPickOrder(
  entries: readonly PickOrderEntry[],
): PickOrderEntry[] {
  return entries
    .filter((entry) => entry.picks >= MIN_PICKS)
    .sort((a, b) => a.avgPick - b.avgPick || b.picks - a.picks)
    .slice(0, TOP_N);
}

// The main deck cards with the best win rate, among those with enough
// matches; more matches first on a tie.
export function topMainCards(
  entries: readonly MainCardStats[],
): MainCardStats[] {
  return entries
    .filter((entry) => matchesOf(entry) >= MIN_MATCHES)
    .sort(
      (a, b) =>
        (b.winRate ?? -1) - (a.winRate ?? -1) || matchesOf(b) - matchesOf(a),
    )
    .slice(0, TOP_N);
}
