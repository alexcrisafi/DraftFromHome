// The standings of a draft (M7-T4; requirements: Classifica; A-003, A-025):
// the rows of GET /standings in their order. V-P-S is won-drawn-lost; the
// game win rate is a whole percentage, «—» with no games.
import type { StandingRow } from "../api";

export function gameRateText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

export function StandingsTable({
  rows,
  nameOf,
}: {
  rows: readonly StandingRow[];
  nameOf: (userId: string) => string;
}) {
  return (
    <table className="standings" aria-label="Classifica">
      <thead>
        <tr>
          <th scope="col">#</th>
          <th scope="col">Giocatore</th>
          <th scope="col">Punti</th>
          <th scope="col">V-P-S</th>
          <th scope="col">% game</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.userId}>
            <td>{row.rank}</td>
            <td className="standings-name">{nameOf(row.userId)}</td>
            <td>{row.points}</td>
            <td>
              {row.matchesWon}-{row.matchesDrawn}-{row.matchesLost}
            </td>
            <td>{gameRateText(row.gameWinRate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
