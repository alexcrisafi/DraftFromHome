import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CUSTOM_IMAGE_SCRYFALL_ID,
  DFC_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
  NOT_FOUND_SCRYFALL_ID,
} from "../src/fixtures/cards.ts";
import { buildCubeJson } from "../src/fixtures/cubecobra.ts";

// Acceptance tests for M0-T5-AC2: the CubeCobra fixture is a `cubeJSON` with
// at least 540 mainboard cards, at least 1 duplicate, 1 double-faced card and
// 1 card with `imgUrl` (design: Import del cubo > CubeCobra; D-020).
//
// The fixture is read as plain JSON (a round trip through JSON.stringify), the
// way the browser receives it from GET /cube/api/cubeJSON/:id, and checked
// with a schema of the fields the importer reads.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLORS = ["W", "U", "B", "R", "G"] as const;

const detailsSchema = z.object({
  scryfall_id: z.string().regex(UUID),
  name: z.string().min(1),
  type: z.string().min(1),
  cmc: z.number().nonnegative(),
  colors: z.array(z.enum(COLORS)),
  parsed_cost: z.array(z.string()),
  layout: z.string().min(1),
  image_normal: z.string().optional(),
});

const cardSchema = z.object({
  imgUrl: z.string().optional(),
  imgBackUrl: z.string().optional(),
  details: detailsSchema,
});

const cubeSchema = z.object({
  id: z.string(),
  shortId: z.string(),
  cards: z.object({
    mainboard: z.array(cardSchema),
    maybeboard: z.array(z.unknown()),
  }),
});

type FixtureCard = z.infer<typeof cardSchema>;

function readCube() {
  const json: unknown = JSON.parse(JSON.stringify(buildCubeJson()));
  return cubeSchema.parse(json);
}

function cardsWithId(cards: FixtureCard[], scryfallId: string): FixtureCard[] {
  return cards.filter((card) => card.details.scryfall_id === scryfallId);
}

function countById(cards: FixtureCard[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const id = card.details.scryfall_id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

describe("M0-T5 CubeCobra fixture", () => {
  it("M0-T5-AC2: cubeJSON has at least 540 mainboard cards, a duplicate, a double-faced card and an imgUrl", () => {
    const cube = readCube();
    const mainboard = cube.cards.mainboard;

    expect(cube.id).toBe(FIXTURE_CUBE_ID);
    expect(cube.shortId).toBe(FIXTURE_CUBE_SHORT_ID);
    expect(mainboard.length).toBeGreaterThanOrEqual(540);

    // Duplicate: the same scryfall_id twice, with the same card details.
    const counts = countById(mainboard);
    const duplicated = [...counts].filter(([, count]) => count > 1);
    expect(duplicated.length).toBeGreaterThanOrEqual(1);
    expect(counts.get(DUPLICATE_SCRYFALL_ID) ?? 0).toBeGreaterThanOrEqual(2);
    const duplicateNames = new Set(
      cardsWithId(mainboard, DUPLICATE_SCRYFALL_ID).map(
        (card) => card.details.name,
      ),
    );
    expect(duplicateNames.size).toBe(1);

    // Double-faced card: layout "transform", like a real DFC on CubeCobra.
    const transform = mainboard.filter(
      (card) => card.details.layout === "transform",
    );
    expect(transform.length).toBeGreaterThanOrEqual(1);
    const dfc = cardsWithId(mainboard, DFC_SCRYFALL_ID);
    expect(dfc.length).toBeGreaterThanOrEqual(1);
    for (const card of dfc) {
      expect(card.details.layout).toBe("transform");
    }

    // Custom image of the cube owner.
    const withImgUrl = mainboard.filter(
      (card) => card.imgUrl !== undefined && card.imgUrl !== "",
    );
    expect(withImgUrl.length).toBeGreaterThanOrEqual(1);
    for (const card of withImgUrl) {
      expect(isHttpUrl(card.imgUrl ?? ""), card.imgUrl).toBe(true);
    }
    const custom = cardsWithId(mainboard, CUSTOM_IMAGE_SCRYFALL_ID);
    expect(custom.length).toBeGreaterThanOrEqual(1);
    for (const card of custom) {
      expect(isHttpUrl(card.imgUrl ?? ""), card.imgUrl).toBe(true);
    }

    // The card that the Scryfall fixture puts in not_found (M0-T5-AC3).
    expect(cardsWithId(mainboard, NOT_FOUND_SCRYFALL_ID).length).toBe(1);

    // The special cards are distinct cards.
    const special = [
      DUPLICATE_SCRYFALL_ID,
      DFC_SCRYFALL_ID,
      CUSTOM_IMAGE_SCRYFALL_ID,
      NOT_FOUND_SCRYFALL_ID,
    ];
    expect(new Set(special).size).toBe(special.length);
  });

  it("M0-T5-AC2: every mainboard card has the fields the importer reads", () => {
    // Raw shape first, with a readable error: the schema reports the path.
    const json: unknown = JSON.parse(JSON.stringify(buildCubeJson()));
    const parsed = cubeSchema.safeParse(json);
    expect(parsed.error?.issues ?? []).toEqual([]);

    const cube = readCube();
    expect(Array.isArray(cube.cards.mainboard)).toBe(true);
    // Other boards exist and the importer ignores them.
    expect(cube.cards.maybeboard.length).toBeGreaterThanOrEqual(1);

    for (const card of cube.cards.mainboard) {
      const { details } = card;
      expect(details.scryfall_id).toMatch(UUID);
      expect(details.name.trim()).not.toBe("");
      // The design says: do not use details.image_normal, images come from
      // Scryfall. The fixture makes that mistake visible: image_normal never
      // points to the Scryfall CDN.
      if (details.image_normal !== undefined) {
        expect(details.image_normal, details.name).not.toMatch(
          /^https:\/\/cards\.scryfall\.io\//,
        );
      }
    }

    // Different scryfall_ids are different cards: one name per id.
    const nameById = new Map<string, Set<string>>();
    for (const { details } of cube.cards.mainboard) {
      const names = nameById.get(details.scryfall_id) ?? new Set<string>();
      names.add(details.name);
      nameById.set(details.scryfall_id, names);
    }
    for (const [id, names] of nameById) {
      expect(names.size, id).toBe(1);
    }
  });

  it("M0-T5-AC2: the fixture is deterministic", () => {
    expect(buildCubeJson()).toEqual(buildCubeJson());
  });
});
