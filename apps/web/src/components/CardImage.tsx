// A card image as the catalog gives it (design: Import del cubo > Immagini;
// D-024, D-041). The image is never cropped, covered, distorted or
// filtered: it fills a box with the 488×680 proportions with
// `object-fit: contain`. Only images of CARD_IMAGE_HOST are loaded. Without
// a usable image (no URL, another host, a load error) the same box shows
// the card as text: name, mana cost, type (A-021). While the image loads,
// the text card shows under it.
import { useState } from "react";
import type { PackCard } from "../api";
import { ManaCost } from "./ManaCost";

// The only host the app loads card images from (design: Immagini).
export const CARD_IMAGE_HOST = "cards.scryfall.io";

export function isCardImageUrl(url: string | null): url is string {
  if (url === null) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === CARD_IMAGE_HOST;
  } catch {
    return false;
  }
}

// The card as text: name, mana cost, type (A-021). As a placeholder it sits
// under the image while the image loads, hidden from screen readers (the
// image alt already gives the name).
function CardText({
  card,
  placeholder = false,
}: {
  card: PackCard;
  placeholder?: boolean;
}) {
  return (
    <div className="card-text" aria-hidden={placeholder ? true : undefined}>
      <span className="card-text-name">{card.name}</span>
      {card.manaCost !== null && card.manaCost !== "" && (
        <ManaCost cost={card.manaCost} />
      )}
      {card.typeLine !== null && card.typeLine !== "" && (
        <span className="muted">{card.typeLine}</span>
      )}
    </div>
  );
}

// `lazy`: the image loads only near the viewport (long lists of cards).
export function CardImage({
  card,
  lazy = false,
}: {
  card: PackCard;
  lazy?: boolean;
}) {
  // The URL that failed to load, so a new card gets its own try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // The URL that finished loading: from then on nothing is under the image.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const url = card.imageUrl;

  if (!isCardImageUrl(url) || failedUrl === url) {
    return <CardText card={card} />;
  }
  return (
    <div className="card-image-box">
      {loadedUrl !== url && <CardText card={card} placeholder />}
      <img
        className="card-image"
        src={url}
        alt={card.name}
        loading={lazy ? "lazy" : undefined}
        draggable={false}
        onLoad={() => setLoadedUrl(url)}
        onError={() => setFailedUrl(url)}
      />
    </div>
  );
}
