// CubeCobra `GET /cube/api/cubeJSON/:id` fixture (design: Import del cubo >
// CubeCobra; D-020). Only the fields the importer reads plus a few real ones
// around them. 540 mainboard cards: the 539 fixture cards and one duplicate.
import {
  CUSTOM_IMAGE_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
  FIXTURE_SET,
  fixtureCards,
  parsedCost,
  type Color,
  type FixtureCard,
} from "./cards.ts";

// Not the Scryfall CDN: the importer must not use details.image_normal.
const CUBECOBRA_CONTENT = "https://cubecobra.com/content/fixture";
// Reserved, never-resolving host (RFC 6761): nothing can load it by mistake.
const CUSTOM_IMAGE_BASE = "https://cube-owner.invalid/images";
const ADDED_AT = 1_761_955_200_000;

export type CubeCobraCard = {
  cardID: string;
  board: "mainboard" | "maybeboard";
  index: number;
  status: string;
  finish: string;
  tags: string[];
  notes: string;
  addedTmsp: number;
  imgUrl?: string;
  imgBackUrl?: string;
  details: {
    scryfall_id: string;
    oracle_id: string;
    name: string;
    name_lower: string;
    full_name: string;
    set: string;
    collector_number: string;
    rarity: string;
    artist: string;
    cmc: number;
    colors: Color[];
    color_identity: Color[];
    type: string;
    layout: string;
    parsed_cost: string[];
    image_small: string;
    image_normal: string;
    image_flip?: string;
  };
};

export type CubeJson = {
  id: string;
  shortId: string;
  name: string;
  owner: { id: string; username: string };
  visibility: string;
  date: number;
  cardCount: number;
  cards: { mainboard: CubeCobraCard[]; maybeboard: CubeCobraCard[] };
};

function cubeCard(
  card: FixtureCard,
  board: CubeCobraCard["board"],
  index: number,
): CubeCobraCard {
  const [front, back] = card.faces;
  const content = `${CUBECOBRA_CONTENT}/${card.id}`;
  return {
    cardID: card.id,
    board,
    index,
    status: "Owned",
    finish: "Non-foil",
    tags: [],
    notes: "",
    addedTmsp: ADDED_AT,
    ...(card.id === CUSTOM_IMAGE_SCRYFALL_ID && {
      imgUrl: `${CUSTOM_IMAGE_BASE}/${card.id}.jpg`,
    }),
    details: {
      scryfall_id: card.id,
      oracle_id: card.oracleId,
      // Double-faced card: CubeCobra keeps the front face name and type.
      name: front.name,
      name_lower: front.name.toLowerCase(),
      full_name: `${front.name} [${FIXTURE_SET}-${card.collectorNumber}]`,
      set: FIXTURE_SET,
      collector_number: card.collectorNumber,
      rarity: card.rarity,
      artist: card.artist,
      cmc: card.cmc,
      colors: front.colors,
      color_identity: card.colors,
      type: front.typeLine,
      layout: card.layout,
      parsed_cost: parsedCost(front.manaCost),
      image_small: `${content}/small.jpg`,
      image_normal: `${content}/normal.jpg`,
      ...(back !== undefined && { image_flip: `${content}/back.jpg` }),
    },
  };
}

export function buildCubeJson(): CubeJson {
  const cards = fixtureCards();
  const mainCards = [...cards];
  const duplicate = cards.find((c) => c.id === DUPLICATE_SCRYFALL_ID);
  if (duplicate !== undefined) {
    mainCards.splice(270, 0, duplicate);
  }
  const mainboard = mainCards.map((card, i) => cubeCard(card, "mainboard", i));
  // A few maybeboard cards: the importer ignores this board.
  const maybeboard = cards
    .slice(0, 3)
    .map((card, i) => cubeCard(card, "maybeboard", i));
  return {
    id: FIXTURE_CUBE_ID,
    shortId: FIXTURE_CUBE_SHORT_ID,
    name: "Fixture Cube",
    owner: { id: "f1c7ae00-0000-4000-8000-0000000000a1", username: "fixture" },
    visibility: "pu",
    date: ADDED_AT,
    cardCount: mainboard.length,
    cards: { mainboard, maybeboard },
  };
}
