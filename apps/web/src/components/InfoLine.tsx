// The info line of a player under the table (D-063, which replaces the info
// bar of M4-T3): the pack and the pick in progress. The pick counts the
// decisions (A-011) and reads «Pick M di M» at the barrier and at the end
// (A-017), as GET /table gives it.
import type { InfoBarView } from "../api";

export function InfoLine({ info }: { info: InfoBarView }) {
  return (
    <p className="info-line">
      {`Pacchetto ${info.round} di ${info.totalRounds} · Pick ${info.pick} di ${info.totalPicks}`}
    </p>
  );
}
