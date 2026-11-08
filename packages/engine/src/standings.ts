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
 * The standings of a draft (design "Mazzi, partite e classifica > Classifica
 * del draft"; A-003, A-025, D-043). Every player is listed once; only
 * reported matches count. Order: points, game win rate (null as 0), seat.
 * Equal points and rate share the rank, and the next rank skips (1, 1, 3).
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
  let rank = 0;
  return rows.map((r, i) => {
    const prev = rows[i - 1];
    if (
      prev === undefined ||
      prev.points !== r.points ||
      rate(prev) !== rate(r)
    ) {
      rank = i + 1;
    }
    return {
      rank,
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
    };
  });
}
