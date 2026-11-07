import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DFC_SCRYFALL_ID,
  NOT_FOUND_SCRYFALL_ID,
} from "../src/fixtures/cards.ts";
import { buildCubeJson } from "../src/fixtures/cubecobra.ts";
import {
  collectionResponse,
  scryfallCardById,
} from "../src/fixtures/scryfall.ts";

// Acceptance tests for M0-T5-AC3: the Scryfall fixture has the
// POST /cards/collection responses for every card of the CubeCobra fixture,
// with exactly 1 card in `not_found` (design: Import del cubo > Scryfall and
// Immagini; D-020).
//
// The importer sends the unique mainboard scryfall_ids in batches of at most
// 75. Responses are read as plain JSON and checked with a schema of the
// fields the importer reads.
//
// Cards with two faces or halves follow the real shapes (D-026, D-032):
// - Scryfall: top-level `name` is "A // B" and `type_line` is
//   "Type A // Type B". Double-faced cards (transform, modal_dfc) have images
//   in `card_faces[].image_uris` and no top-level `image_uris`; split and
//   adventure cards have one top-level `image_uris`.
// - CubeCobra: `details.cmc` is the same cmc as Scryfall. `details.name` and
//   `details.type` depend on the layout: front face name and type for
//   transform, modal_dfc and adventure; full "A // B" name and type of the
//   first half for split; the Scryfall name and type line otherwise.

const BATCH_SIZE = 75;
const SCRYFALL_IMAGE_ORIGIN = "https://cards.scryfall.io/";

const imageUrisSchema = z.object({ normal: z.string() });

const faceSchema = z.object({
  name: z.string().min(1),
  type_line: z.string().min(1),
  image_uris: imageUrisSchema.optional(),
});

const scryfallCardSchema = z.object({
  object: z.literal("card"),
  id: z.string(),
  name: z.string().min(1),
  layout: z.string().min(1),
  cmc: z.number(),
  type_line: z.string().min(1),
  colors: z.array(z.string()).optional(),
  artist: z.string().min(1),
  image_uris: imageUrisSchema.optional(),
  card_faces: z.array(faceSchema).optional(),
});

const collectionSchema = z.object({
  object: z.literal("list"),
  not_found: z.array(z.object({ id: z.string() })),
  data: z.array(scryfallCardSchema),
});

type ScryfallCard = z.infer<typeof scryfallCardSchema>;

type CubeDetails = {
  scryfall_id: string;
  name: string;
  type: string;
  cmc: number;
  layout: string;
};

function mainboardDetails(): CubeDetails[] {
  return buildCubeJson().cards.mainboard.map((card) => card.details);
}

// Unique scryfall_ids in mainboard order: what the importer sends.
function uniqueIds(details: CubeDetails[]): string[] {
  return [...new Set(details.map((detail) => detail.scryfall_id))];
}

function batches<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

function readCollection(ids: string[]) {
  const json: unknown = JSON.parse(
    JSON.stringify(collectionResponse(ids.map((id) => ({ id })))),
  );
  return collectionSchema.parse(json);
}

// CubeCobra name and type for a Scryfall card, by layout (D-032).
function expectedCubeCobraNameAndType(card: ScryfallCard): {
  name: string | undefined;
  type: string | undefined;
} {
  const front = card.card_faces?.[0];
  switch (card.layout) {
    case "transform":
    case "modal_dfc":
    case "adventure":
      return { name: front?.name, type: front?.type_line };
    case "split":
      return { name: card.name, type: card.type_line.split(" // ")[0] };
    default:
      return { name: card.name, type: card.type_line };
  }
}

// Normal image URLs of a card: top-level, or one per face for a DFC.
function normalImages(card: ScryfallCard): string[] {
  if (card.image_uris !== undefined) {
    return [card.image_uris.normal];
  }
  return (card.card_faces ?? []).map((face) => face.image_uris?.normal ?? "");
}

describe("M0-T5 Scryfall fixture", () => {
  it("M0-T5-AC3: collection responses cover every fixture card with exactly one not_found", () => {
    const details = mainboardDetails();
    const ids = uniqueIds(details);
    expect(ids).toContain(NOT_FOUND_SCRYFALL_ID);

    const found: ScryfallCard[] = [];
    const notFound: string[] = [];
    for (const batch of batches(ids, BATCH_SIZE)) {
      expect(batch.length).toBeLessThanOrEqual(BATCH_SIZE);
      const response = readCollection(batch);
      const answered = [
        ...response.data.map((card) => card.id),
        ...response.not_found.map((entry) => entry.id),
      ];
      // Every identifier of the batch is answered once, nothing else.
      expect([...answered].sort()).toEqual([...batch].sort());
      found.push(...response.data);
      notFound.push(...response.not_found.map((entry) => entry.id));
    }

    expect(notFound).toEqual([NOT_FOUND_SCRYFALL_ID]);
    expect(found).toHaveLength(ids.length - 1);
    expect([...found.map((card) => card.id), ...notFound].sort()).toEqual(
      [...ids].sort(),
    );

    // The lookup table agrees with the responses.
    expect(scryfallCardById.has(NOT_FOUND_SCRYFALL_ID)).toBe(false);
    for (const card of found) {
      expect(scryfallCardById.get(card.id)?.name, card.id).toBe(card.name);
    }

    // Every found card has a normal image on the Scryfall CDN.
    for (const card of found) {
      const images = normalImages(card);
      expect(images.length, card.name).toBeGreaterThanOrEqual(1);
      for (const url of images) {
        expect(url, card.name).toMatch(/^https:\/\/cards\.scryfall\.io\/.+/);
        expect(url.startsWith(SCRYFALL_IMAGE_ORIGIN), card.name).toBe(true);
      }
    }
  });

  it("M0-T5-AC3: the double-faced card has two faces with images and no top-level image_uris", () => {
    const [card] = readCollection([DFC_SCRYFALL_ID]).data;
    if (card === undefined) {
      throw new Error(`DFC ${DFC_SCRYFALL_ID} is not in the fixture`);
    }

    expect(card.layout).toBe("transform");
    expect(card.image_uris).toBeUndefined();
    const faces = card.card_faces ?? [];
    expect(faces).toHaveLength(2);
    const [front, back] = faces;
    expect(card.name).toBe(`${front?.name} // ${back?.name}`);
    expect(card.type_line).toBe(`${front?.type_line} // ${back?.type_line}`);
    for (const face of faces) {
      expect(face.image_uris?.normal, face.name).toMatch(
        /^https:\/\/cards\.scryfall\.io\/.+/,
      );
    }
    expect(front?.image_uris?.normal).not.toBe(back?.image_uris?.normal);
  });

  it("M0-T5-AC3: Scryfall name, type_line, cmc and layout agree with the CubeCobra details", () => {
    const details = mainboardDetails();
    const byId = new Map(details.map((detail) => [detail.scryfall_id, detail]));
    const ids = [...byId.keys()].filter((id) => id !== NOT_FOUND_SCRYFALL_ID);

    let checked = 0;
    const layouts = new Set<string>();
    for (const batch of batches(ids, BATCH_SIZE)) {
      for (const card of readCollection(batch).data) {
        const detail = byId.get(card.id);
        if (detail === undefined) {
          throw new Error(`card ${card.id} is not in the CubeCobra fixture`);
        }
        const expected = expectedCubeCobraNameAndType(card);

        expect(detail.name, card.id).toBe(expected.name);
        expect(detail.type, card.id).toBe(expected.type);
        expect(detail.cmc, card.id).toBe(card.cmc);
        expect(detail.layout, card.id).toBe(card.layout);
        layouts.add(card.layout);
        checked += 1;
      }
    }
    expect(checked).toBe(ids.length);
    // Every layout rule above is exercised by the fixture.
    for (const layout of ["normal", "transform", "split", "adventure"]) {
      expect(layouts.has(layout), layout).toBe(true);
    }
  });

  it("M0-T5-AC3: the fixture is deterministic", () => {
    const ids = uniqueIds(mainboardDetails()).slice(0, BATCH_SIZE);
    const identifiers = ids.map((id) => ({ id }));
    expect(collectionResponse(identifiers)).toEqual(
      collectionResponse(identifiers),
    );
  });
});
