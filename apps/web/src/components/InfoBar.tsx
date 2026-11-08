// The info bar of a player (M4-T3; requirements: Barra informazioni; A-011,
// A-017): pack and pick in progress, passing direction, cards taken, cards
// in the pack in hand and packs in the queue (head pack included).
import type { ReactNode } from "react";
import type { InfoBarView } from "../api";
import { directionSymbol } from "../table-layout";

export function InfoBar({
  info,
  towards,
}: {
  info: InfoBarView;
  // The name of the player who receives the packs in this round.
  towards: string;
}) {
  const items: { term: string; value: ReactNode }[] = [
    { term: "Pacchetto", value: `${info.round} di ${info.totalRounds}` },
    { term: "Pick", value: `${info.pick} di ${info.totalPicks}` },
    {
      term: "Direzione",
      value: (
        <>
          {directionSymbol(info.direction)}{" "}
          <span className="info-towards">verso {towards}</span>
        </>
      ),
    },
    { term: "Carte prese", value: String(info.cardsTaken) },
    { term: "Carte in mano", value: String(info.cardsInHand) },
    { term: "Pacchetti in coda", value: String(info.packsInQueue) },
  ];
  return (
    <dl aria-label="Informazioni" className="info-bar">
      {items.map((item) => (
        <div key={item.term} className="info-item">
          <dt>{item.term}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
