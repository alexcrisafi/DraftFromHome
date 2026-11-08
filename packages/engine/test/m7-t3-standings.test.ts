import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { standings, type StandingRow } from "../src/index";

// Acceptance tests for M7-T3: the standings of a draft (design: Mazzi,
// partite e classifica > Classifica del draft; A-003, A-025, D-043).
//
// standings(players, matches) lists every seated player once. Only matches
// with status "reported" count. Win = more games than the opponent, draw =
// same games: 3 / 1 / 0 points. gamesPlayed = won + lost + drawn; gameWinRate
// = won / played, null with no games. Order: points desc, gameWinRate desc
// (null counts as 0), then head-to-head (A-025, changed by Alex on 8/11),
// then seatNo asc. Rank 1 is the first row.
//
// Head-to-head (M7-T3-AC4): only when exactly two players have equal points
// and equal rate and their match is reported with a winner (games differ):
// the winner comes first, with distinct ranks. Otherwise (3+ players tied,
// or their match drawn, not_played, pending or missing) the tied players
// share the rank, listed by seat, and the next rank skips (1, 1, 3).

type Status = "pending" | "reported" | "not_played";

type MatchInput = {
  homeUserId: string;
  awayUserId: string;
  status: Status;
  gamesHome: number | null;
  gamesAway: number | null;
  gamesDraw: number | null;
};

type PlayerInput = { userId: string; seatNo: number };

function seats(n: number): PlayerInput[] {
  return Array.from({ length: n }, (_, seatNo) => ({
    userId: `u${String(seatNo)}`,
    seatNo,
  }));
}

function reported(
  home: string,
  away: string,
  gamesHome: number,
  gamesAway: number,
  gamesDraw: number,
): MatchInput {
  return {
    homeUserId: home,
    awayUserId: away,
    status: "reported",
    gamesHome,
    gamesAway,
    gamesDraw,
  };
}

function pending(home: string, away: string): MatchInput {
  return {
    homeUserId: home,
    awayUserId: away,
    status: "pending",
    gamesHome: null,
    gamesAway: null,
    gamesDraw: null,
  };
}

function notPlayed(home: string, away: string): MatchInput {
  return {
    homeUserId: home,
    awayUserId: away,
    status: "not_played",
    gamesHome: null,
    gamesAway: null,
    gamesDraw: null,
  };
}

type Tally = {
  points: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
};

// A full row: gamesPlayed and gameWinRate follow from the games.
function row(
  rank: number,
  userId: string,
  seatNo: number,
  t: Tally,
): StandingRow {
  const gamesPlayed = t.gamesWon + t.gamesLost + t.gamesDrawn;
  return {
    rank,
    userId,
    seatNo,
    ...t,
    gamesPlayed,
    gameWinRate: gamesPlayed === 0 ? null : t.gamesWon / gamesPlayed,
  };
}

const EMPTY: Tally = {
  points: 0,
  matchesWon: 0,
  matchesDrawn: 0,
  matchesLost: 0,
  gamesWon: 0,
  gamesLost: 0,
  gamesDrawn: 0,
};

// The winner of the reported match between a and b, or null when there is
// no such match or it is a draw.
function headToHeadWinner(
  matches: readonly MatchInput[],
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

function shuffledCopy<T>(items: readonly T[]): T[] {
  // Fixed permutation: reverse, then move the first to the end.
  const reversed = [...items].reverse();
  const [first, ...rest] = reversed;
  return first === undefined ? [] : [...rest, first];
}

describe("M7-T3 standings", () => {
  it("M7-T3-AC1: a win gives 3 points, a draw 1, a loss 0", () => {
    const players = seats(4);
    const matches = [
      reported("u0", "u1", 2, 0, 0), // u0 wins
      reported("u2", "u3", 1, 1, 1), // draw
      reported("u0", "u2", 1, 2, 0), // u2 (away) wins
    ];
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u2", 2, {
        points: 4,
        matchesWon: 1,
        matchesDrawn: 1,
        matchesLost: 0,
        gamesWon: 3,
        gamesLost: 2,
        gamesDrawn: 1,
      }),
      row(2, "u0", 0, {
        points: 3,
        matchesWon: 1,
        matchesDrawn: 0,
        matchesLost: 1,
        gamesWon: 3,
        gamesLost: 2,
        gamesDrawn: 0,
      }),
      row(3, "u3", 3, {
        points: 1,
        matchesWon: 0,
        matchesDrawn: 1,
        matchesLost: 0,
        gamesWon: 1,
        gamesLost: 1,
        gamesDrawn: 1,
      }),
      row(4, "u1", 1, {
        points: 0,
        matchesWon: 0,
        matchesDrawn: 0,
        matchesLost: 1,
        gamesWon: 0,
        gamesLost: 2,
        gamesDrawn: 0,
      }),
    ]);
  });

  it("M7-T3-AC1: win = more games than the opponent, also with drawn games; equal games = draw", () => {
    const players = seats(2);
    // 1-0 with 2 draws: home wins.
    expect(standings(players, [reported("u0", "u1", 1, 0, 2)])).toStrictEqual([
      row(1, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 1,
        gamesDrawn: 2,
      }),
      row(2, "u1", 1, {
        ...EMPTY,
        matchesLost: 1,
        gamesLost: 1,
        gamesDrawn: 2,
      }),
    ]);
    // 0-0 with 1 draw: a draw, 1 point each, rate 0 for both: shared rank.
    expect(standings(players, [reported("u0", "u1", 0, 0, 1)])).toStrictEqual([
      row(1, "u0", 0, { ...EMPTY, points: 1, matchesDrawn: 1, gamesDrawn: 1 }),
      row(1, "u1", 1, { ...EMPTY, points: 1, matchesDrawn: 1, gamesDrawn: 1 }),
    ]);
    // 0-2 at home: the away player wins.
    expect(standings(players, [reported("u1", "u0", 0, 2, 0)])).toStrictEqual([
      row(1, "u0", 0, { ...EMPTY, points: 3, matchesWon: 1, gamesWon: 2 }),
      row(2, "u1", 1, { ...EMPTY, matchesLost: 1, gamesLost: 2 }),
    ]);
  });

  it("M7-T3-AC2: on equal points the higher game win rate comes first, not the seat", () => {
    const players = seats(4);
    const matches = [
      reported("u0", "u1", 2, 1, 0), // u0 wins
      reported("u2", "u3", 2, 0, 0), // u2 wins
      reported("u1", "u3", 2, 0, 0), // u1 wins
      reported("u3", "u0", 2, 1, 0), // u3 wins
    ];
    // Everyone has 3 points. Rates: u2 2/2, u1 3/5, u0 3/6, u3 2/7.
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u2", 2, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
      }),
      row(2, "u1", 1, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 1,
        gamesWon: 3,
        gamesLost: 2,
      }),
      row(3, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 1,
        gamesWon: 3,
        gamesLost: 3,
      }),
      row(4, "u3", 3, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 2,
        gamesWon: 2,
        gamesLost: 5,
      }),
    ]);
  });

  it("M7-T3-AC2: drawn games count in the games played of the rate", () => {
    const players = seats(4);
    const matches = [
      reported("u1", "u3", 2, 1, 0), // u1 wins: 2 of 3 games
      reported("u0", "u2", 1, 0, 2), // u0 wins: 1 of 3 games
    ];
    // Without the draws u0 would have rate 1 and come first.
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u1", 1, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
        gamesLost: 1,
      }),
      row(2, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 1,
        gamesDrawn: 2,
      }),
      row(3, "u3", 3, {
        ...EMPTY,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 2,
      }),
      row(4, "u2", 2, {
        ...EMPTY,
        matchesLost: 1,
        gamesLost: 1,
        gamesDrawn: 2,
      }),
    ]);
  });

  it("M7-T3-AC2: equal points and equal rate share the rank, listed by seat; no games = rate null, ranked as 0", () => {
    const players = shuffledCopy(seats(4));
    const matches = [
      reported("u3", "u2", 2, 0, 0), // u3 wins, u2 rate 0
      // u0 and u1 have no reported match: rate null.
      pending("u0", "u1"),
    ];
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u3", 3, { ...EMPTY, points: 3, matchesWon: 1, gamesWon: 2 }),
      row(2, "u0", 0, EMPTY),
      row(2, "u1", 1, EMPTY),
      row(2, "u2", 2, { ...EMPTY, matchesLost: 1, gamesLost: 2 }),
    ]);
  });

  it("M7-T3-AC2: a draw with equal games gives both players the same rank, seat order", () => {
    const players = [
      { userId: "late", seatNo: 1 },
      { userId: "early", seatNo: 0 },
    ];
    expect(
      standings(players, [reported("late", "early", 1, 1, 0)]),
    ).toStrictEqual([
      row(1, "early", 0, {
        ...EMPTY,
        points: 1,
        matchesDrawn: 1,
        gamesWon: 1,
        gamesLost: 1,
      }),
      row(1, "late", 1, {
        ...EMPTY,
        points: 1,
        matchesDrawn: 1,
        gamesWon: 1,
        gamesLost: 1,
      }),
    ]);
  });

  it("M7-T3-AC3: pending and not_played matches do not count; every seated player is listed", () => {
    const players = seats(3);
    expect(
      standings(players, [pending("u0", "u1"), notPlayed("u1", "u2")]),
    ).toStrictEqual([
      row(1, "u0", 0, EMPTY),
      row(1, "u1", 1, EMPTY),
      row(1, "u2", 2, EMPTY),
    ]);
    expect(standings(players, [])).toStrictEqual([
      row(1, "u0", 0, EMPTY),
      row(1, "u1", 1, EMPTY),
      row(1, "u2", 2, EMPTY),
    ]);
  });

  it("M7-T3-AC3: a not_played match is ignored even if it still holds games", () => {
    const players = seats(3);
    const stale: MatchInput = {
      homeUserId: "u2",
      awayUserId: "u0",
      status: "not_played",
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
    };
    expect(
      standings(players, [reported("u0", "u1", 2, 1, 0), stale]),
    ).toStrictEqual([
      row(1, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
        gamesLost: 1,
      }),
      row(2, "u1", 1, {
        ...EMPTY,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 2,
      }),
      row(3, "u2", 2, EMPTY),
    ]);
  });

  it("M7-T3-AC1: totals add up and the order rules hold for random results", () => {
    const resultArb = fc.constantFrom(
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [2, 0, 0],
      [0, 2, 0],
      [1, 1, 0],
      [1, 0, 1],
      [0, 1, 1],
      [0, 0, 2],
      [2, 1, 0],
      [1, 2, 0],
      [2, 0, 1],
      [0, 2, 1],
      [1, 1, 1],
      [1, 0, 2],
      [0, 1, 2],
      [0, 0, 3],
    );
    const statusArb = fc.constantFrom<Status>(
      "reported",
      "reported",
      "pending",
      "not_played",
    );
    const caseArb = fc.integer({ min: 2, max: 8 }).chain((n) => {
      const pairs: [number, number][] = [];
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          pairs.push([i, j]);
        }
      }
      return fc.record({
        n: fc.constant(n),
        matches: fc.tuple(
          ...pairs.map(([i, j]) =>
            fc
              .record({ status: statusArb, games: resultArb })
              .map(({ status, games }): MatchInput => {
                const [h, a, d] = games;
                const home = `u${String(i)}`;
                const away = `u${String(j)}`;
                return status === "reported"
                  ? reported(home, away, h ?? 0, a ?? 0, d ?? 0)
                  : status === "pending"
                    ? pending(home, away)
                    : notPlayed(home, away);
              }),
          ),
        ),
      });
    });

    fc.assert(
      fc.property(caseArb, ({ n, matches }) => {
        const players = seats(n);
        const rows = standings(players, matches);
        expect(rows.map((r) => r.userId).sort()).toEqual(
          players.map((p) => p.userId).sort(),
        );
        const counted = matches.filter((m) => m.status === "reported");
        let draws = 0;
        let decided = 0;
        for (const m of counted) {
          if (m.gamesHome === m.gamesAway) {
            draws += 1;
          } else {
            decided += 1;
          }
        }
        const sum = (f: (r: StandingRow) => number): number =>
          rows.reduce((acc, r) => acc + f(r), 0);
        expect(sum((r) => r.points)).toBe(3 * decided + 2 * draws);
        expect(sum((r) => r.matchesWon)).toBe(decided);
        expect(sum((r) => r.matchesLost)).toBe(decided);
        expect(sum((r) => r.matchesDrawn)).toBe(2 * draws);
        expect(sum((r) => r.gamesWon)).toBe(sum((r) => r.gamesLost));

        const rate = (r: StandingRow): number => r.gameWinRate ?? 0;
        for (const r of rows) {
          expect(r.points).toBe(3 * r.matchesWon + r.matchesDrawn);
          expect(r.gamesPlayed).toBe(r.gamesWon + r.gamesLost + r.gamesDrawn);
          expect(r.gameWinRate).toBe(
            r.gamesPlayed === 0 ? null : r.gamesWon / r.gamesPlayed,
          );
        }
        expect(rows[0]?.rank).toBe(1);
        for (let k = 1; k < rows.length; k += 1) {
          const prev = rows[k - 1];
          const cur = rows[k];
          if (prev === undefined || cur === undefined) {
            throw new Error("missing row");
          }
          expect(
            prev.points > cur.points ||
              (prev.points === cur.points && rate(prev) >= rate(cur)),
          ).toBe(true);
        }
        // Groups of rows with equal points and rate (A-025, M7-T3-AC4).
        let start = 0;
        while (start < rows.length) {
          const first = rows[start];
          if (first === undefined) {
            throw new Error("missing row");
          }
          let end = start + 1;
          while (
            end < rows.length &&
            rows[end]?.points === first.points &&
            rate(rows[end] as StandingRow) === rate(first)
          ) {
            end += 1;
          }
          const group = rows.slice(start, end);
          const winner =
            group.length === 2
              ? headToHeadWinner(
                  matches,
                  group[0]?.userId ?? "",
                  group[1]?.userId ?? "",
                )
              : null;
          if (winner !== null) {
            expect(group.map((r) => r.userId)[0]).toBe(winner);
            expect(group.map((r) => r.rank)).toEqual([start + 1, start + 2]);
          } else {
            for (let k = 0; k < group.length; k += 1) {
              expect(group[k]?.rank).toBe(start + 1);
              if (k > 0) {
                expect(group[k]?.seatNo).toBeGreaterThan(
                  group[k - 1]?.seatNo ?? Infinity,
                );
              }
            }
          }
          start = end;
        }
      }),
      { numRuns: 300 },
    );
  });

  it("M7-T3-AC4: two players tied on points and rate, their match decided: the winner ranks above, ranks 1 and 2", () => {
    const players = seats(4);
    const matches = [
      reported("u3", "u0", 1, 0, 1), // u3 beats u0: u3 1/2, u0 0/2
      reported("u0", "u1", 2, 0, 0), // u0 wins: u0 2/4
      pending("u1", "u2"),
    ];
    // u0 and u3: 3 points, rate 1/2. u3 won their match, so u3 is first
    // although its seat is higher. u1 and u2: 0 points, rate 0 (u2 null),
    // no reported match between them: shared rank 3.
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u3", 3, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 1,
        gamesDrawn: 1,
      }),
      row(2, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 1,
        gamesWon: 2,
        gamesLost: 1,
        gamesDrawn: 1,
      }),
      row(3, "u1", 1, { ...EMPTY, matchesLost: 1, gamesLost: 2 }),
      row(3, "u2", 2, EMPTY),
    ]);
  });

  it("M7-T3-AC4: head-to-head works whichever side won and whatever the input order", () => {
    // Same results as above, the winner is the home player and the players
    // and matches come in another order.
    const players = shuffledCopy(seats(4));
    const matches = [
      pending("u2", "u1"),
      reported("u1", "u0", 0, 2, 0), // u0 wins away: u0 2/2
      reported("u0", "u3", 0, 1, 1), // u3 beats u0 away: u0 2/4, u3 1/2
    ];
    expect(standings(players, matches).map((r) => [r.rank, r.userId])).toEqual([
      [1, "u3"],
      [2, "u0"],
      [3, "u1"],
      [3, "u2"],
    ]);
  });

  it("M7-T3-AC4: two players tied on points and rate whose match is a draw share the rank, listed by seat", () => {
    const players = seats(4);
    const matches = [
      reported("u3", "u0", 1, 1, 0), // draw
      reported("u0", "u1", 2, 0, 0), // u0 wins
      reported("u3", "u2", 2, 0, 0), // u3 wins
    ];
    // u0 and u3: 4 points, rate 3/5 each.
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u0", 0, {
        ...EMPTY,
        points: 4,
        matchesWon: 1,
        matchesDrawn: 1,
        gamesWon: 3,
        gamesLost: 1,
      }),
      row(1, "u3", 3, {
        ...EMPTY,
        points: 4,
        matchesWon: 1,
        matchesDrawn: 1,
        gamesWon: 3,
        gamesLost: 1,
      }),
      row(3, "u1", 1, { ...EMPTY, matchesLost: 1, gamesLost: 2 }),
      row(3, "u2", 2, { ...EMPTY, matchesLost: 1, gamesLost: 2 }),
    ]);
  });

  it("M7-T3-AC4: two players tied on points and rate whose match is not_played or still pending share the rank", () => {
    const players = seats(4);
    const others = [
      reported("u0", "u1", 2, 1, 0), // u0 wins: 2/3
      reported("u3", "u2", 2, 1, 0), // u3 wins: 2/3
    ];
    const expected = [
      row(1, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
        gamesLost: 1,
      }),
      row(1, "u3", 3, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
        gamesLost: 1,
      }),
      row(3, "u1", 1, {
        ...EMPTY,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 2,
      }),
      row(3, "u2", 2, {
        ...EMPTY,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 2,
      }),
    ];
    // not_played, even with stale games that would give u3 the win.
    const stale: MatchInput = {
      homeUserId: "u3",
      awayUserId: "u0",
      status: "not_played",
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
    };
    expect(standings(players, [...others, stale])).toStrictEqual(expected);
    expect(
      standings(players, [...others, notPlayed("u3", "u0")]),
    ).toStrictEqual(expected);
    // Not yet reported.
    expect(standings(players, [...others, pending("u3", "u0")])).toStrictEqual(
      expected,
    );
  });

  it("M7-T3-AC4: three players tied on points and rate in a cycle share the rank, listed by seat", () => {
    const players = seats(4);
    const matches = [
      reported("u2", "u0", 2, 1, 0), // u2 beats u0
      reported("u0", "u1", 2, 1, 0), // u0 beats u1
      reported("u1", "u2", 2, 1, 0), // u1 beats u2
    ];
    // u0, u1, u2: 3 points, rate 3/6 each. u3 has no games.
    const tied: Tally = {
      ...EMPTY,
      points: 3,
      matchesWon: 1,
      matchesLost: 1,
      gamesWon: 3,
      gamesLost: 3,
    };
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u0", 0, tied),
      row(1, "u1", 1, tied),
      row(1, "u2", 2, tied),
      row(4, "u3", 3, EMPTY),
    ]);
  });

  it("M7-T3-AC4: three players tied on points and rate share the rank even if one beat both others", () => {
    const players = seats(5);
    const matches = [
      reported("u0", "u1", 2, 1, 0), // u0 beats u1
      reported("u0", "u2", 2, 1, 0), // u0 beats u2
      reported("u3", "u0", 2, 1, 0), // u0 loses to u3
      reported("u1", "u3", 2, 1, 0),
      reported("u1", "u4", 2, 1, 0),
      reported("u2", "u3", 2, 1, 0),
      reported("u2", "u4", 2, 1, 0),
    ];
    // u0, u1, u2: 6 points, rate 5/9 each. u3: 3 points, 4/9. u4: 0, 2/6.
    const tied: Tally = {
      ...EMPTY,
      points: 6,
      matchesWon: 2,
      matchesLost: 1,
      gamesWon: 5,
      gamesLost: 4,
    };
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u0", 0, tied),
      row(1, "u1", 1, tied),
      row(1, "u2", 2, tied),
      row(4, "u3", 3, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 2,
        gamesWon: 4,
        gamesLost: 5,
      }),
      row(5, "u4", 4, {
        ...EMPTY,
        matchesLost: 2,
        gamesWon: 2,
        gamesLost: 4,
      }),
    ]);
  });

  it("M7-T3-AC4: two players tied for second while the first is clear get ranks 1, 2, 3", () => {
    const players = seats(4);
    const matches = [
      reported("u3", "u0", 2, 1, 0), // u3 beats u0
      reported("u0", "u1", 2, 1, 0), // u0 wins
      reported("u2", "u3", 2, 1, 0), // u2 beats u3
    ];
    // u2: 3 points, 2/3. u3 and u0: 3 points, 3/6; u3 won their match.
    expect(standings(players, matches)).toStrictEqual([
      row(1, "u2", 2, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        gamesWon: 2,
        gamesLost: 1,
      }),
      row(2, "u3", 3, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 1,
        gamesWon: 3,
        gamesLost: 3,
      }),
      row(3, "u0", 0, {
        ...EMPTY,
        points: 3,
        matchesWon: 1,
        matchesLost: 1,
        gamesWon: 3,
        gamesLost: 3,
      }),
      row(4, "u1", 1, {
        ...EMPTY,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 2,
      }),
    ]);
  });
});
