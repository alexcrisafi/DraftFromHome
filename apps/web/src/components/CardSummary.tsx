// A pool card as one line of text: name, mana cost, type (M6-T4). The end
// of the draft screens do not need the images. `showType: false` leaves
// only name and cost (the compact list of D-049).
import type { PoolCard } from "../api";
import { ManaCost } from "./ManaCost";

export function CardSummary({
  card,
  showType = true,
}: {
  card: PoolCard;
  showType?: boolean;
}) {
  return (
    <span className="card-summary">
      <span className="card-summary-head">
        <span className="card-summary-name" data-testid="card-name">
          {card.name}
        </span>
        {card.manaCost !== null && card.manaCost !== "" && (
          <span className="card-summary-cost">
            <ManaCost cost={card.manaCost} />
          </span>
        )}
      </span>
      {showType && card.typeLine !== null && (
        <span className="card-summary-type muted">{card.typeLine}</span>
      )}
    </span>
  );
}
