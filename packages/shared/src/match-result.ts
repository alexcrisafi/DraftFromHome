// Match results (design: Mazzi, partite e classifica > Risultati; A-003,
// A-025, D-043), shared by the Worker and the web app.

// Best of 3 games, 2 wins needed (A-003).
export const MATCH_BEST_OF = 3;
export const MATCH_WINS_NEEDED = 2;

export type MatchResult = {
  gamesHome: number;
  gamesAway: number;
  gamesDraw: number;
};

// Games won by each side 0..MATCH_WINS_NEEDED, not both at the maximum;
// total games, draws included, 1..MATCH_BEST_OF. 0-0-0 is not a result: the
// match is marked not played instead (A-025).
export function isValidMatchResult(r: MatchResult): boolean {
  const { gamesHome, gamesAway, gamesDraw } = r;
  if (
    ![gamesHome, gamesAway, gamesDraw].every(
      (g) => Number.isInteger(g) && g >= 0,
    )
  ) {
    return false;
  }
  if (gamesHome > MATCH_WINS_NEEDED || gamesAway > MATCH_WINS_NEEDED) {
    return false;
  }
  if (gamesHome === MATCH_WINS_NEEDED && gamesAway === MATCH_WINS_NEEDED) {
    return false;
  }
  const total = gamesHome + gamesAway + gamesDraw;
  return total >= 1 && total <= MATCH_BEST_OF;
}
