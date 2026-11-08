/** A seated player of the draft. */
export interface StandingPlayer {
  readonly userId: string;
  readonly seatNo: number;
}

/** The fields of a match the standings read. */
export interface StandingMatch {
  readonly homeUserId: string;
  readonly awayUserId: string;
  readonly status: "pending" | "reported" | "not_played";
  readonly gamesHome: number | null;
  readonly gamesAway: number | null;
  readonly gamesDraw: number | null;
}

/** One row of the standings. */
export interface StandingRow {
  readonly rank: number;
  readonly userId: string;
  readonly seatNo: number;
  readonly points: number;
  readonly matchesWon: number;
  readonly matchesDrawn: number;
  readonly matchesLost: number;
  readonly gamesWon: number;
  readonly gamesLost: number;
  readonly gamesDrawn: number;
  readonly gamesPlayed: number;
  /** gamesWon ÷ gamesPlayed, null with no games (A-003). */
  readonly gameWinRate: number | null;
}

/** Points of a match win and draw (design "Classifica del draft"). */
export const POINTS_WIN = 3;
export const POINTS_DRAW = 1;

interface Tally {
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
}

function addSide(t: Tally, won: number, lost: number, drawn: number): void {
  t.gamesWon += won;
  t.gamesLost += lost;
  t.gamesDrawn += drawn;
  if (won > lost) {
    t.matchesWon += 1;
  } else if (won < lost) {
    t.matchesLost += 1;
  } else {
    t.matchesDrawn += 1;
  }
}

/**
 * The winner of the reported match between a and b, or null when there is no
 * such match or it has no winner (equal games). Used for the head-to-head
 * tie-break (A-025).
 */
function headToHeadWinner(
  matches: readonly StandingMatch[],
  a: string,
  b: string,
): string | null {
  for (const m of matches) {
    const pair =
      (m.homeUserId === a && m.awayUserId === b) ||
      (m.homeUserId === b && m.awayUserId === a);
    if (!pair || m.status !== "reported") {
      continue;
    }
    const home = m.gamesHome ?? 0;
    const away = m.gamesAway ?? 0;
    if (home > away) {
      return m.homeUserId;
    }
    if (away > home) {
      return m.awayUserId;
    }
  }
  return null;
}

/**
 * The standings of a draft (design "Mazzi, partite e classifica > Classifica
 * del draft"; A-003, A-025, D-043). Every player is listed once; only
 * reported matches count. Order: points, game win rate (null as 0), then
 * head-to-head, then seat. Head-to-head (A-025) applies only when exactly two
 * players tie on points and rate and their reported match has a winner: the
 * winner ranks r, the loser r + 1. Any other tie (3+ players, or their match
 * drawn, pending, not_played or missing) shares the rank, listed by seat, and
 * the next rank skips (1, 1, 3).
 */
export function standings(
  players: readonly StandingPlayer[],
  matches: readonly StandingMatch[],
): StandingRow[] {
  const tallies = new Map<string, Tally>(
    players.map((p) => [
      p.userId,
      {
        matchesWon: 0,
        matchesDrawn: 0,
        matchesLost: 0,
        gamesWon: 0,
        gamesLost: 0,
        gamesDrawn: 0,
      },
    ]),
  );
  for (const m of matches) {
    if (m.status !== "reported") {
      continue;
    }
    const home = m.gamesHome ?? 0;
    const away = m.gamesAway ?? 0;
    const draw = m.gamesDraw ?? 0;
    const h = tallies.get(m.homeUserId);
    const a = tallies.get(m.awayUserId);
    if (h !== undefined) {
      addSide(h, home, away, draw);
    }
    if (a !== undefined) {
      addSide(a, away, home, draw);
    }
  }
  const rows = players.map((p) => {
    const t = tallies.get(p.userId);
    if (t === undefined) {
      throw new Error("missing tally");
    }
    const gamesPlayed = t.gamesWon + t.gamesLost + t.gamesDrawn;
    return {
      userId: p.userId,
      seatNo: p.seatNo,
      points: POINTS_WIN * t.matchesWon + POINTS_DRAW * t.matchesDrawn,
      ...t,
      gamesPlayed,
      gameWinRate: gamesPlayed === 0 ? null : t.gamesWon / gamesPlayed,
    };
  });
  const rate = (r: { gameWinRate: number | null }): number =>
    r.gameWinRate ?? 0;
  rows.sort(
    (x, y) => y.points - x.points || rate(y) - rate(x) || x.seatNo - y.seatNo,
  );
  const sameTier = (
    x: { points: number; gameWinRate: number | null },
    y: { points: number; gameWinRate: number | null },
  ): boolean => x.points === y.points && rate(x) === rate(y);
  const out: StandingRow[] = [];
  let start = 0;
  while (start < rows.length) {
    const head = rows[start];
    if (head === undefined) {
      throw new Error("missing row");
    }
    let end = start + 1;
    for (let next = rows[end]; next !== undefined && sameTier(head, next);) {
      end += 1;
      next = rows[end];
    }
    const group = rows.slice(start, end);
    const second = group[1];
    const winner =
      group.length === 2 && second !== undefined
        ? headToHeadWinner(matches, head.userId, second.userId)
        : null;
    if (winner !== null && second?.userId === winner) {
      group.reverse();
    }
    group.forEach((r, k) => {
      out.push({
        rank: winner === null ? start + 1 : start + 1 + k,
        userId: r.userId,
        seatNo: r.seatNo,
        points: r.points,
        matchesWon: r.matchesWon,
        matchesDrawn: r.matchesDrawn,
        matchesLost: r.matchesLost,
        gamesWon: r.gamesWon,
        gamesLost: r.gamesLost,
        gamesDrawn: r.gamesDrawn,
        gamesPlayed: r.gamesPlayed,
        gameWinRate: r.gameWinRate,
      });
    });
    start = end;
  }
  return out;
}
