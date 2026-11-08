// A card image as the catalog gives it (design: Import del cubo > Immagini;
// D-024, D-041). The image is never cropped, covered, distorted or
// filtered: it fills a box with the 488×680 proportions with
// `object-fit: contain`. Only images of CARD_IMAGE_HOST are loaded. Without
// a usable image (no URL, another host, a load error) the same box shows
// the card as text: name, mana cost, type (A-021).
import { useState } from "react";
import type { PackCard } from "../api";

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

export function CardImage({ card }: { card: PackCard }) {
  // The URL that failed to load, so a new card gets its own try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = card.imageUrl;

  if (!isCardImageUrl(url) || failedUrl === url) {
    return (
      <div className="card-text">
        <span className="card-text-name">{card.name}</span>
        {card.manaCost !== null && card.manaCost !== "" && (
          <span>{card.manaCost}</span>
        )}
        {card.typeLine !== null && card.typeLine !== "" && (
          <span className="muted">{card.typeLine}</span>
        )}
      </div>
    );
  }
  return (
    <img
      className="card-image"
      src={url}
      alt={card.name}
      draggable={false}
      onError={() => setFailedUrl(url)}
    />
  );
}
