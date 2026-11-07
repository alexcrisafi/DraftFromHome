// Reads a Scryfall `POST /cards/collection` answer into a CatalogLookup
// (design: Import del cubo > Scryfall, Immagini; D-024, D-037). Pure: no
// fetch, no Worker APIs, so it can be measured in Node (M3-T3-AC7).
import { CARD_COLORS } from "@mtg-draft/shared";
import { z } from "zod";
import { SCRYFALL_IMAGE_ORIGIN } from "../config";
import { CatalogError, type CatalogCard, type CatalogLookup } from "./catalog";

// Strip mode: only the keys below are read from each card.
const imageUrisSchema = z.object({ normal: z.string().optional() });
const colorsSchema = z.array(z.enum(CARD_COLORS));

const faceSchema = z.object({
  mana_cost: z.string().optional(),
  colors: colorsSchema.optional(),
  image_uris: imageUrisSchema.optional(),
});

const cardSchema = z.object({
  id: z.string(),
  oracle_id: z.string().optional(),
  name: z.string().min(1),
  mana_cost: z.string().optional(),
  type_line: z.string().optional(),
  cmc: z.number().optional(),
  colors: colorsSchema.optional(),
  image_uris: imageUrisSchema.optional(),
  card_faces: z.array(faceSchema).optional(),
});

// Cards are checked one by one: a card with an unexpected shape is reported
// as not found instead of failing the whole batch.
const collectionSchema = z.object({
  object: z.literal("list"),
  data: z.array(z.unknown()),
  not_found: z.array(z.unknown()),
});

type ScryfallCard = z.infer<typeof cardSchema>;

function imageOnOrigin(url: string | undefined): string | undefined {
  return url?.startsWith(SCRYFALL_IMAGE_ORIGIN) ? url : undefined;
}

// Single-image cards (also split and adventure) have a top-level image;
// double-faced cards have one image per face (design: Immagini). Undefined
// when there is no `normal` front image on the Scryfall image origin.
function toCatalogCard(card: ScryfallCard): CatalogCard | undefined {
  const [front, back] = card.card_faces ?? [];
  const topImage = card.image_uris?.normal;
  const imageUrl = imageOnOrigin(topImage ?? front?.image_uris?.normal);
  if (imageUrl === undefined) {
    return undefined;
  }
  const backImage =
    topImage === undefined ? back?.image_uris?.normal : undefined;
  return {
    id: card.id,
    oracleId: card.oracle_id ?? null,
    name: card.name,
    manaCost: card.mana_cost ?? front?.mana_cost ?? null,
    typeLine: card.type_line ?? null,
    cmc: card.cmc ?? null,
    colors: card.colors ?? front?.colors ?? [],
    imageUrl,
    backImageUrl: imageOnOrigin(backImage) ?? null,
  };
}

// Every requested id ends up in `found` or `notFound`. Throws CatalogError
// when the body is not a collection.
export function parseScryfallCollection(
  body: unknown,
  requestedIds: readonly string[],
): CatalogLookup {
  const collection = collectionSchema.safeParse(body);
  if (!collection.success) {
    throw new CatalogError("Scryfall answer is not a card collection");
  }
  const requested = new Set(requestedIds);
  const byId = new Map<string, CatalogCard>();
  for (const item of collection.data.data) {
    const parsed = cardSchema.safeParse(item);
    if (!parsed.success || !requested.has(parsed.data.id)) {
      continue;
    }
    const card = toCatalogCard(parsed.data);
    if (card !== undefined) {
      byId.set(card.id, card);
    }
  }
  return {
    found: [...byId.values()],
    notFound: [...requested].filter((id) => !byId.has(id)),
  };
}
