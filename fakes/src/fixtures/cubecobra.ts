// CubeCobra `GET /cube/api/cubeJSON/:id` fixture (design: Import del cubo >
// CubeCobra; D-020, D-026). Only the fields the importer reads plus a few real
// ones around them. 540 mainboard cards: the 539 fixture cards and one
// duplicate. Shapes from the M0-T6-AC3 spike: `cards.id` and `cards.basics`,
// `addedTmsp` as a string, card-level `colors` and `cmc` set by the cube owner.
import {
  CUSTOM_IMAGE_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
  FIXTURE_SET,
  OVERRIDE_COLORS_SCRYFALL_ID,
  cardManaCost,
  fixtureCards,
  fixtureUuid,
  parsedCost,
  type Color,
  type FixtureCard,
} from "./cards.ts";

// Not the Scryfall CDN: the importer must not use details.image_normal.
const CUBECOBRA_CONTENT = "https://cubecobra.com/content/fixture";
// Reserved, never-resolving host (RFC 6761): nothing can load it by mistake.
const CUSTOM_IMAGE_BASE = "https://cube-owner.invalid/images";
const ADDED_AT = 1_761_955_200_000;
// Card-level changes of the cube owner on OVERRIDE_COLORS_SCRYFALL_ID: they
// differ from `details` on purpose.
const OVERRIDE_COLORS: Color[] = ["U", "R"];
const OVERRIDE_CMC = "7";
const BASIC_COLORS = ["W", "U", "B", "R", "G", ""] as const;

export type CubeCobraCard = {
  cardID: string;
  board: "mainboard" | "maybeboard";
  index: number;
  status: string;
  finish: string;
  tags: string[];
  notes: string;
  // Milliseconds, as a string like the real API.
  addedTmsp: string;
  imgUrl?: string;
  imgBackUrl?: string;
  // Changes of the cube owner, outside `details`. CubeCobra sends `cmc` as a
  // string or a number.
  colors?: Color[];
  cmc?: string | number;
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
    // CubeCobra rating of the card (M10-T9, D-059, A-057). A float, absent on
    // some cards, like the real API.
    elo?: number;
  };
};

// Basic lands that CubeCobra offers for deck building, in `cards.basics`.
export type CubeCobraBasic = {
  cardID: string;
  status: string;
  finish: string;
  index: number;
  board: "basics";
  details: {
    scryfall_id: string;
    name: string;
    type: string;
    cmc: number;
    colors: Color[];
    parsed_cost: string[];
    layout: string;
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
  // Scryfall ids of the basic lands.
  basics: string[];
  cards: {
    id: string;
    mainboard: CubeCobraCard[];
    maybeboard: CubeCobraCard[];
    basics: CubeCobraBasic[];
  };
};

// M10-T9 (D-059, A-057): `details.elo` on two cards out of three, as a float
// between 800 and 1800; the others have no elo. Derived from the collector
// number, so a duplicate has the same elo.
export function fixtureElo(card: FixtureCard): number | undefined {
  const n = Number(card.collectorNumber);
  if (n % 3 === 0) {
    return undefined;
  }
  return 800 + ((n * 7919) % 1000) + (n % 4) * 0.25;
}

function cubeCard(
  card: FixtureCard,
  board: CubeCobraCard["board"],
  index: number,
): CubeCobraCard {
  const [front, back] = card.faces;
  const content = `${CUBECOBRA_CONTENT}/${card.id}`;
  const elo = fixtureElo(card);
  const isDoubleFaced = back !== undefined && card.layout === "transform";
  // Transform and adventure: the front face name. Split: "A // B".
  const name =
    back !== undefined && card.layout === "split"
      ? `${front.name} // ${back.name}`
      : front.name;
  return {
    cardID: card.id,
    board,
    index,
    status: "Owned",
    finish: "Non-foil",
    tags: [],
    notes: "",
    addedTmsp: String(ADDED_AT),
    ...(card.id === CUSTOM_IMAGE_SCRYFALL_ID && {
      imgUrl: `${CUSTOM_IMAGE_BASE}/${card.id}.jpg`,
    }),
    ...(card.id === OVERRIDE_COLORS_SCRYFALL_ID && {
      colors: OVERRIDE_COLORS,
      cmc: OVERRIDE_CMC,
    }),
    details: {
      scryfall_id: card.id,
      oracle_id: card.oracleId,
      name,
      name_lower: name.toLowerCase(),
      full_name: `${name} [${FIXTURE_SET}-${card.collectorNumber}]`,
      set: FIXTURE_SET,
      collector_number: card.collectorNumber,
      rarity: card.rarity,
      artist: card.artist,
      cmc: card.cmc,
      colors: isDoubleFaced ? front.colors : card.colors,
      color_identity: card.colors,
      // Transform, split, adventure: the type line of the front face or of
      // the first half only.
      type: front.typeLine,
      layout: card.layout,
      parsed_cost: parsedCost(cardManaCost(card)),
      image_small: `${content}/small.jpg`,
      image_normal: `${content}/normal.jpg`,
      ...(isDoubleFaced && { image_flip: `${content}/back.jpg` }),
      ...(elo !== undefined && { elo }),
    },
  };
}

function basicCard(color: Color | "", index: number): CubeCobraBasic {
  const name = `Fixture Basic ${color === "" ? "Colorless" : color}`;
  const id = fixtureUuid(`fixture-basic-${index}`);
  return {
    cardID: id,
    status: "Not Owned",
    finish: "Non-foil",
    index,
    board: "basics",
    details: {
      scryfall_id: id,
      name,
      type: "Basic Land",
      cmc: 0,
      colors: [],
      parsed_cost: [],
      layout: "normal",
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
  const basics = BASIC_COLORS.map((color, i) => basicCard(color, i));
  return {
    id: FIXTURE_CUBE_ID,
    shortId: FIXTURE_CUBE_SHORT_ID,
    name: "Fixture Cube",
    owner: { id: "f1c7ae00-0000-4000-8000-0000000000a1", username: "fixture" },
    visibility: "pu",
    date: ADDED_AT,
    cardCount: mainboard.length,
    basics: basics.map((card) => card.cardID),
    cards: { id: FIXTURE_CUBE_ID, mainboard, maybeboard, basics },
  };
}
