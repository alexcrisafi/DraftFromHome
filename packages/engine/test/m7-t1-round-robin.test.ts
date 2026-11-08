import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { roundRobin } from "../src/index";

// Acceptance tests for M7-T1: round-robin pairings (design: Mazzi, partite e
// classifica > Partite; D-043).
//
// roundRobin(seatOrdered) uses the circle method: slots = the input (plus a
// null when the count is odd), m = slots.length; rounds 1..m−1; in each round
// slots[i] plays slots[m−1−i] for i < m/2, the first of the pair at home
// (null = rest); then the slots rotate to [slots[0], slots[m−1],
// ...slots.slice(1, m−1)]. Pairs with a null are not returned. Fewer than 2
// players give []. The output is in round order, then pair order.

type Pairing = { round: number; home: string; away: string };

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;

function ids(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `player-${String(i)}`);
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function expectedRounds(n: number): number {
  return n % 2 === 0 ? n - 1 : n;
}

// Pairings grouped by round, rounds 1..R.
function byRound(pairings: readonly Pairing[], rounds: number): Pairing[][] {
  const groups: Pairing[][] = Array.from({ length: rounds }, () => []);
  for (const pairing of pairings) {
    const group = groups[pairing.round - 1];
    if (group === undefined) {
      throw new Error(`round ${String(pairing.round)} out of range`);
    }
    group.push(pairing);
  }
  return groups;
}

// Distinct player ids, 2 to 8 of them, in random order.
const playersArb = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 12 }), {
  minLength: MIN_PLAYERS,
  maxLength: MAX_PLAYERS,
});

const evenPlayersArb = playersArb.filter((p) => p.length % 2 === 0);
const oddPlayersArb = playersArb.filter((p) => p.length % 2 === 1);

describe("M7-T1 roundRobin", () => {
  it("M7-T1-AC1: 4 players give the golden pairings of the circle method", () => {
    expect(roundRobin(["a", "b", "c", "d"])).toStrictEqual([
      { round: 1, home: "a", away: "d" },
      { round: 1, home: "b", away: "c" },
      { round: 2, home: "a", away: "c" },
      { round: 2, home: "d", away: "b" },
      { round: 3, home: "a", away: "b" },
      { round: 3, home: "c", away: "d" },
    ]);
  });

  it("M7-T1-AC1: 2 players give one match, home first; fewer than 2 give none", () => {
    expect(roundRobin(["x", "y"])).toStrictEqual([
      { round: 1, home: "x", away: "y" },
    ]);
    expect(roundRobin(["solo"])).toStrictEqual([]);
    expect(roundRobin([])).toStrictEqual([]);
  });

  it("M7-T1-AC1: with n even there are n(n−1)/2 matches, every pair once, n−1 rounds where everyone plays", () => {
    fc.assert(
      fc.property(evenPlayersArb, (players) => {
        const n = players.length;
        const pairings = roundRobin(players);
        expect(pairings).toHaveLength((n * (n - 1)) / 2);

        const keys = pairings.map((p) => pairKey(p.home, p.away));
        expect(new Set(keys).size).toBe(keys.length);
        for (const p of pairings) {
          expect(p.home).not.toBe(p.away);
          expect(players).toContain(p.home);
          expect(players).toContain(p.away);
        }

        const rounds = byRound(pairings, n - 1);
        for (const round of rounds) {
          expect(round).toHaveLength(n / 2);
          const seen = round.flatMap((p) => [p.home, p.away]);
          expect([...seen].sort()).toEqual([...players].sort());
        }
      }),
      { numRuns: 200 },
    );
  });

  it("M7-T1-AC2: 3 players give the golden pairings, one rest per round", () => {
    expect(roundRobin(["a", "b", "c"])).toStrictEqual([
      { round: 1, home: "b", away: "c" },
      { round: 2, home: "a", away: "c" },
      { round: 3, home: "a", away: "b" },
    ]);
  });

  it("M7-T1-AC2: 5 players give the golden pairings, one rest per round", () => {
    expect(roundRobin(["a", "b", "c", "d", "e"])).toStrictEqual([
      { round: 1, home: "b", away: "e" },
      { round: 1, home: "c", away: "d" },
      { round: 2, home: "a", away: "e" },
      { round: 2, home: "b", away: "c" },
      { round: 3, home: "a", away: "d" },
      { round: 3, home: "e", away: "c" },
      { round: 4, home: "a", away: "c" },
      { round: 4, home: "d", away: "b" },
      { round: 5, home: "a", away: "b" },
      { round: 5, home: "d", away: "e" },
    ]);
  });

  it("M7-T1-AC2: with n odd there are n(n−1)/2 matches, every pair once, n rounds with exactly one rest each, everyone rests once", () => {
    fc.assert(
      fc.property(oddPlayersArb, (players) => {
        const n = players.length;
        const pairings = roundRobin(players);
        expect(pairings).toHaveLength((n * (n - 1)) / 2);

        const keys = pairings.map((p) => pairKey(p.home, p.away));
        expect(new Set(keys).size).toBe(keys.length);
        for (const p of pairings) {
          expect(p.home).not.toBe(p.away);
          expect(players).toContain(p.home);
          expect(players).toContain(p.away);
        }

        const rounds = byRound(pairings, n);
        const rested: string[] = [];
        for (const round of rounds) {
          expect(round).toHaveLength((n - 1) / 2);
          const seen = round.flatMap((p) => [p.home, p.away]);
          expect(new Set(seen).size).toBe(seen.length);
          const resting = players.filter((id) => !seen.includes(id));
          expect(resting).toHaveLength(1);
          rested.push(...resting);
        }
        expect([...rested].sort()).toEqual([...players].sort());
      }),
      { numRuns: 200 },
    );
  });

  it("M7-T1-AC1: rounds are numbered 1..R in output order, R = n−1 (even) or n (odd)", () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n += 1) {
      const pairings = roundRobin(ids(n));
      const rounds = pairings.map((p) => p.round);
      expect(rounds, `n = ${String(n)}`).toEqual(
        [...rounds].sort((a, b) => a - b),
      );
      expect(new Set(rounds), `n = ${String(n)}`).toEqual(
        new Set(Array.from({ length: expectedRounds(n) }, (_, i) => i + 1)),
      );
    }
  });

  it("M7-T1-AC3: home is the first of each circle-method pair (slots[i] vs slots[m−1−i])", () => {
    // Reference circle method of D-043, written out for the property.
    function circle(players: readonly string[]): Pairing[] {
      let slots: (string | null)[] = [...players];
      if (slots.length % 2 === 1) {
        slots.push(null);
      }
      const m = slots.length;
      const out: Pairing[] = [];
      if (players.length < 2) {
        return out;
      }
      for (let round = 1; round <= m - 1; round += 1) {
        for (let i = 0; i < m / 2; i += 1) {
          const home = slots[i] ?? null;
          const away = slots[m - 1 - i] ?? null;
          if (home !== null && away !== null) {
            out.push({ round, home, away });
          }
        }
        slots = [
          slots[0] ?? null,
          slots[m - 1] ?? null,
          ...slots.slice(1, m - 1),
        ];
      }
      return out;
    }

    fc.assert(
      fc.property(playersArb, (players) => {
        expect(roundRobin(players)).toStrictEqual(circle(players));
      }),
      { numRuns: 200 },
    );
  });

  it("M7-T1-AC3: the first seat is always home and the input is not changed", () => {
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n += 1) {
      const players = ids(n);
      const copy = [...players];
      const pairings = roundRobin(players);
      expect(players).toEqual(copy);
      for (const p of pairings) {
        expect(p.away, `n = ${String(n)}`).not.toBe(players[0]);
      }
      const firstSeatGames = pairings.filter((p) => p.home === players[0]);
      expect(firstSeatGames, `n = ${String(n)}`).toHaveLength(n - 1);
    }
  });
});
