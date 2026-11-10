// The info line of a player under the table (D-063, D-075): only the pick in
// progress. The pack lives at the table centre. The pick counts the
// decisions (A-011) and reads «Pick M di M» at the barrier and at the end
// (A-017), as GET /table gives it.
import type { InfoBarView } from "../api";

export function InfoLine({ info }: { info: InfoBarView }) {
  return (
    <p className="info-line">{`Pick ${info.pick} di ${info.totalPicks}`}</p>
  );
}
