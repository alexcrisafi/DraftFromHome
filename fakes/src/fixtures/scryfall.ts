// Scryfall card objects and `POST /cards/collection` responses for the
// fixture cards (design: Import del cubo > Scryfall, Immagini; D-020).
// Every fixture card is known except NOT_FOUND_SCRYFALL_ID.
import {
  FIXTURE_SET,
  LazyMap,
  cardManaCost,
  fixtureCards,
  NOT_FOUND_SCRYFALL_ID,
  type Color,
  type FixtureCard,
} from "./cards.ts";

const IMAGE_ORIGIN = "https://cards.scryfall.io";
const IMAGE_VERSION = "1761955200";
const IMAGE_SIZES = ["small", "normal", "large", "art_crop"] as const;

export type ImageUris = Record<(typeof IMAGE_SIZES)[number], string>;

export type ScryfallFace = {
  object: "card_face";
  name: string;
  mana_cost: string;
  type_line: string;
  colors: Color[];
  artist: string;
  // Only on double-faced cards: split and adventure cards have one image.
  image_uris?: ImageUris;
};

export type ScryfallCard = {
  object: "card";
  id: string;
  oracle_id: string;
  name: string;
  lang: "en";
  layout: string;
  image_status: "highres_scan";
  image_uris?: ImageUris;
  mana_cost?: string;
  cmc: number;
  type_line: string;
  colors?: Color[];
  color_identity: Color[];
  card_faces?: ScryfallFace[];
  set: string;
  set_name: string;
  collector_number: string;
  rarity: string;
  artist: string;
};

export type CollectionIdentifier = Record<string, unknown>;

export type CollectionResponse = {
  object: "list";
  not_found: CollectionIdentifier[];
  data: ScryfallCard[];
};

function imageUris(id: string, side: "front" | "back"): ImageUris {
  const path = `${side}/${id.slice(0, 1)}/${id.slice(1, 2)}/${id}`;
  const uris = IMAGE_SIZES.map((size) => [
    size,
    `${IMAGE_ORIGIN}/${size}/${path}.jpg?${IMAGE_VERSION}`,
  ]);
  return Object.fromEntries(uris) as ImageUris;
}

function scryfallCard(card: FixtureCard): ScryfallCard {
  const [front, back] = card.faces;
  const common = {
    object: "card" as const,
    id: card.id,
    oracle_id: card.oracleId,
    lang: "en" as const,
    layout: card.layout,
    image_status: "highres_scan" as const,
    cmc: card.cmc,
    color_identity: card.colors,
    set: FIXTURE_SET,
    set_name: "Fixture Set",
    collector_number: card.collectorNumber,
    rarity: card.rarity,
    artist: card.artist,
  };
  if (back === undefined) {
    return {
      ...common,
      name: front.name,
      image_uris: imageUris(card.id, "front"),
      mana_cost: front.manaCost,
      type_line: front.typeLine,
      colors: front.colors,
    };
  }
  const faces = [front, back].map((face) => ({
    object: "card_face" as const,
    name: face.name,
    mana_cost: face.manaCost,
    type_line: face.typeLine,
    colors: face.colors,
    artist: card.artist,
  }));
  const twoHalves = {
    ...common,
    name: `${front.name} // ${back.name}`,
    type_line: `${front.typeLine} // ${back.typeLine}`,
  };
  if (card.layout !== "transform") {
    // Split and adventure: one image for the whole card, at the top level,
    // and both mana costs in the top-level mana_cost.
    return {
      ...twoHalves,
      image_uris: imageUris(card.id, "front"),
      mana_cost: cardManaCost(card),
      colors: card.colors,
      card_faces: faces,
    };
  }
  // Double-faced card: images per face, no top-level image_uris.
  return {
    ...twoHalves,
    card_faces: faces.map((face, i) => ({
      ...face,
      image_uris: imageUris(card.id, i === 0 ? "front" : "back"),
    })),
  };
}

// Built on first use, like the fixture cards.
export const scryfallCardById: ReadonlyMap<string, ScryfallCard> = new LazyMap(
  () =>
    new Map(
      fixtureCards()
        .filter((card) => card.id !== NOT_FOUND_SCRYFALL_ID)
        .map((card) => [card.id, scryfallCard(card)]),
    ),
);

// Like Scryfall: cards in identifier order, unknown identifiers echoed back
// in not_found. Only `{ id }` identifiers can match.
export function collectionResponse(
  identifiers: readonly CollectionIdentifier[],
): CollectionResponse {
  const data: ScryfallCard[] = [];
  const notFound: CollectionIdentifier[] = [];
  for (const identifier of identifiers) {
    const { id } = identifier;
    const card = typeof id === "string" ? scryfallCardById.get(id) : undefined;
    if (card === undefined) {
      notFound.push(identifier);
    } else {
      data.push(card);
    }
  }
  return { object: "list", not_found: notFound, data };
}
