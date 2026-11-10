import {
  ADVENTURE_SCRYFALL_ID,
  CUSTOM_IMAGE_SCRYFALL_ID,
  DFC_SCRYFALL_ID,
  DUPLICATE_SCRYFALL_ID,
  HYBRID_SCRYFALL_ID,
  OVERRIDE_COLORS_SCRYFALL_ID,
  PHYREXIAN_SCRYFALL_ID,
  SPLIT_SCRYFALL_ID,
  X_COST_SCRYFALL_ID,
  buildCubeJson,
} from "@mtg-draft/fakes/fixtures";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CARD_COLORS,
  compactCardSchema,
  parseCubeJson,
  type CompactCard,
  type CubeResult,
} from "../src/index";

// Acceptance tests for M3-T1-AC2…AC5: `parseCubeJson` turns the CubeCobra
// `cubeJSON` into the compact list that the browser sends to the Worker
// (design: Import del cubo > CubeCobra; D-024, D-026, D-032).
//
// - It reads only `cards.mainboard[].details`: scryfall_id, name, type, cmc,
//   colors, parsed_cost, layout. Values are kept as they are.
// - It never reads `imgUrl`, `imgBackUrl` or `details.image_normal`, nor the
//   card-level changes of the cube owner (D-024).
// - A card with an unexpected shape fails the whole cube with
//   INVALID_CUBE_JSON and the path of the problem. It never throws.
//
// The fixture is read as plain JSON (a round trip through JSON.stringify), as
// the browser receives it from GET /cube/api/cubeJSON/:id.

type Json = Record<string, unknown>;
type Parsed = { name: string; cards: CompactCard[] };

// M10-T9 (D-059, DEV-015): the compact card also has `elo`, from
// `details.elo` or null (M10-T9-AC1).
const COMPACT_KEYS = [
  "cmc",
  "colors",
  "elo",
  "layout",
  "name",
  "parsedCost",
  "scryfallId",
  "type",
].sort();
// The image fields that the parser must never read (D-024).
const CARD_IMAGE_KEYS = ["imgUrl", "imgBackUrl"] as const;
const DETAILS_IMAGE_KEYS = ["image_normal", "image_small", "image_flip"];
// A card of the fixture with ordinary fields, to break in the AC5 cases.
const BROKEN_INDEX = 3;

function fixtureJson(): Json {
  return JSON.parse(JSON.stringify(buildCubeJson())) as Json;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, what: string): Json {
  if (!isRecord(value)) {
    throw new Error(`fixture: ${what} is not an object`);
  }
  return value;
}

function mainboardOf(cube: Json): Json[] {
  const mainboard = record(cube.cards, "cards").mainboard;
  if (!Array.isArray(mainboard)) {
    throw new Error("fixture: cards.mainboard is not an array");
  }
  return mainboard.map((card, i) => record(card, `mainboard[${i}]`));
}

function detailsOf(card: Json): Json {
  return record(card.details, "details");
}

function mainboardCard(cube: Json, scryfallId: string): Json {
  const card = mainboardOf(cube).find(
    (c) => detailsOf(c).scryfall_id === scryfallId,
  );
  if (card === undefined) {
    throw new Error(`fixture: no mainboard card ${scryfallId}`);
  }
  return card;
}

// Calls `fn`; a throw fails the test with the label, so "never throws" is
// checked explicitly.
function withoutThrow<T>(label: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new Error(`${label}: the parser threw ${String(error)}`, {
      cause: error,
    });
  }
}

function expectOk(result: CubeResult<Parsed>): Parsed {
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function compactById(parsed: Parsed, scryfallId: string): CompactCard {
  const card = parsed.cards.find((c) => c.scryfallId === scryfallId);
  if (card === undefined) {
    throw new Error(`no parsed card ${scryfallId}`);
  }
  return card;
}

// Every string in the parsed output, also inside arrays.
function outputStrings(parsed: Parsed): string[] {
  return parsed.cards.flatMap((card) =>
    Object.values(card).flatMap((value): string[] => {
      if (typeof value === "string") {
        return [value];
      }
      if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === "string");
      }
      return [];
    }),
  );
}

// Fixture copy with `change` applied to every mainboard card and its details.
function withEveryCard(change: (card: Json, details: Json) => void): Json {
  const cube = fixtureJson();
  for (const card of mainboardOf(cube)) {
    change(card, detailsOf(card));
  }
  return cube;
}

// Fixture copy with `change` applied to the mainboard card at BROKEN_INDEX.
function withBrokenCard(change: (card: Json, mainboard: unknown[]) => void) {
  const cube = fixtureJson();
  const mainboard = record(cube.cards, "cards").mainboard as unknown[];
  change(record(mainboard[BROKEN_INDEX], "card"), mainboard);
  return cube;
}

describe("M3-T1 parseCubeJson", () => {
  it("M3-T1-AC2: reads only cards.mainboard, with the design fields of details", () => {
    const cube = fixtureJson();
    const mainboard = mainboardOf(cube);
    const parsed = expectOk(parseCubeJson(cube));

    expect(parsed.name).toBe(cube.name);
    expect(parsed.cards).toHaveLength(mainboard.length);
    expect(parsed.cards.length).toBeGreaterThanOrEqual(540);

    mainboard.forEach((card, i) => {
      const details = detailsOf(card);
      const compact = parsed.cards[i];
      expect(Object.keys(compact ?? {}).sort(), `card ${i}`).toEqual(
        COMPACT_KEYS,
      );
      expect(compact, `card ${i}`).toEqual({
        scryfallId: details.scryfall_id,
        name: details.name,
        type: details.type,
        cmc: details.cmc,
        colors: details.colors,
        parsedCost: details.parsed_cost,
        layout: details.layout,
        // M10-T9 (D-059, DEV-015): elo from details.elo, null when absent.
        elo: typeof details.elo === "number" ? details.elo : null,
      });
      // The shared schema of a compact card agrees, with no extra keys.
      expect(compactCardSchema.safeParse(compact).success, `card ${i}`).toBe(
        true,
      );
    });
    expect(CARD_COLORS).toEqual(["W", "U", "B", "R", "G"]);

    // Other boards and keys are ignored, even with a broken shape.
    const noisy = fixtureJson();
    const cards = record(noisy.cards, "cards");
    expect(Array.isArray(cards.maybeboard)).toBe(true);
    expect(Array.isArray(cards.basics)).toBe(true);
    expect(Array.isArray(noisy.basics)).toBe(true);
    cards.maybeboard = [null, 42, { details: { scryfall_id: "not-a-uuid" } }];
    cards.basics = "not a board";
    cards.id = { unexpected: true };
    cards.sideboard = [{ details: null }];
    noisy.basics = { unexpected: true };
    noisy.owner = null;
    noisy.cardCount = "many";
    expect(parseCubeJson(noisy)).toEqual(parseCubeJson(fixtureJson()));
  });

  it("M3-T1-AC2: keeps parsed_cost symbols and layouts as they are", () => {
    const cube = fixtureJson();
    const parsed = expectOk(parseCubeJson(cube));

    const symbols: [string, string][] = [
      [HYBRID_SCRYFALL_ID, "r-w"],
      [PHYREXIAN_SCRYFALL_ID, "b-p"],
      [X_COST_SCRYFALL_ID, "x"],
      [SPLIT_SCRYFALL_ID, "split"],
      [ADVENTURE_SCRYFALL_ID, "split"],
    ];
    for (const [id, symbol] of symbols) {
      const details = detailsOf(mainboardCard(cube, id));
      // Precondition on the fixture (D-026).
      expect(details.parsed_cost, id).toContain(symbol);
      const compact = compactById(parsed, id);
      expect(compact.parsedCost, id).toContain(symbol);
      expect(compact.parsedCost, id).toEqual(details.parsed_cost);
    }

    const split = compactById(parsed, SPLIT_SCRYFALL_ID);
    expect(split.layout).toBe("split");
    expect(split.name).toContain(" // ");
    expect(split.parsedCost).toEqual(["u", "u", "4", "split", "u", "3"]);
    expect(compactById(parsed, ADVENTURE_SCRYFALL_ID).layout).toBe("adventure");
    expect(compactById(parsed, DFC_SCRYFALL_ID).layout).toBe("transform");

    // Lands have no cost: an empty list, like CubeCobra.
    const lands = parsed.cards.filter((card) => card.type === "Land");
    expect(lands.length).toBeGreaterThanOrEqual(1);
    for (const land of lands) {
      expect(land.parsedCost, land.name).toEqual([]);
    }

    // Other layouts of real cubes pass through unchanged.
    const layouts = ["leveler", "saga", "modal_dfc", "a_future_layout"];
    const withLayouts = fixtureJson();
    const board = mainboardOf(withLayouts);
    layouts.forEach((layout, i) => {
      detailsOf(board[i] ?? {}).layout = layout;
    });
    const parsedLayouts = expectOk(parseCubeJson(withLayouts));
    expect(
      parsedLayouts.cards.slice(0, layouts.length).map((c) => c.layout),
    ).toEqual(layouts);
  });

  it("M3-T1-AC2: ignores the card-level changes of the cube owner", () => {
    const cube = fixtureJson();
    const card = mainboardCard(cube, OVERRIDE_COLORS_SCRYFALL_ID);
    const details = detailsOf(card);
    // Precondition on the fixture: the owner changed the colors (and cmc) on
    // the card, outside details (D-026).
    expect(card.colors).toBeDefined();
    expect(card.colors).not.toEqual(details.colors);
    expect(card.cmc).toBeDefined();
    expect(card.cmc).not.toEqual(details.cmc);

    const compact = compactById(
      expectOk(parseCubeJson(cube)),
      OVERRIDE_COLORS_SCRYFALL_ID,
    );
    expect(compact.colors).toEqual(details.colors);
    expect(compact.cmc).toBe(details.cmc);

    // Other owner changes seen on CubeCobra: also ignored (D-024).
    const changed = withEveryCard((c) => {
      c.colors = ["G"];
      c.cmc = "9";
      c.type_line = "Owner Type";
      c.rarity = "special";
      c.custom_name = "Owner Name";
      c.name = "Owner Name";
    });
    expect(parseCubeJson(changed)).toEqual(parseCubeJson(fixtureJson()));
  });

  it("M3-T1-AC3: never reads imgUrl, imgBackUrl or details.image_normal", () => {
    const cube = fixtureJson();
    // Precondition: the fixture has a custom image and CubeCobra images.
    const custom = mainboardCard(cube, CUSTOM_IMAGE_SCRYFALL_ID);
    expect(String(custom.imgUrl)).toMatch(/^https:\/\//);
    expect(String(detailsOf(custom).image_normal)).toMatch(/^https:\/\//);

    const parsed = expectOk(parseCubeJson(cube));
    // No URL ends up in the output: images come only from the catalog.
    for (const value of outputStrings(parsed)) {
      expect(value).not.toContain("://");
    }
    const expected = parseCubeJson(fixtureJson());

    // Absent, numbers or garbage: the output does not change.
    const variants: [string, unknown][] = [
      ["number", 42],
      ["garbage object", { url: "javascript:alert(1)" }],
      ["not a url", "not a url"],
      ["null", null],
    ];
    const absent = withEveryCard((card, details) => {
      for (const key of CARD_IMAGE_KEYS) delete card[key];
      for (const key of DETAILS_IMAGE_KEYS) delete details[key];
    });
    expect(parseCubeJson(absent), "absent").toEqual(expected);
    for (const [label, value] of variants) {
      const changed = withEveryCard((card, details) => {
        for (const key of CARD_IMAGE_KEYS) card[key] = value;
        for (const key of DETAILS_IMAGE_KEYS) details[key] = value;
      });
      expect(parseCubeJson(changed), label).toEqual(expected);
    }

    // Reading any of these fields throws: the parser still succeeds.
    const trap = (key: string) => ({
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error(`the parser read ${key}`);
      },
    });
    const trapped = withEveryCard((card, details) => {
      for (const key of CARD_IMAGE_KEYS) {
        Object.defineProperty(card, key, trap(key));
      }
      for (const key of DETAILS_IMAGE_KEYS) {
        Object.defineProperty(details, key, trap(`details.${key}`));
      }
    });
    const result = withoutThrow("trapped", () => parseCubeJson(trapped));
    expect(result).toEqual(expected);
  });

  it("M3-T1-AC4: a duplicate gives two rows", () => {
    const cube = fixtureJson();
    const mainboard = mainboardOf(cube);
    const parsed = expectOk(parseCubeJson(cube));

    const positions = (ids: unknown[]) =>
      ids.flatMap((id, i) => (id === DUPLICATE_SCRYFALL_ID ? [i] : []));
    const fixturePositions = positions(
      mainboard.map((card) => detailsOf(card).scryfall_id),
    );
    // Precondition: the fixture has the duplicate twice.
    expect(fixturePositions).toHaveLength(2);

    const rows = parsed.cards.filter(
      (card) => card.scryfallId === DUPLICATE_SCRYFALL_ID,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1]);
    // Same positions, same order as the mainboard.
    expect(positions(parsed.cards.map((card) => card.scryfallId))).toEqual(
      fixturePositions,
    );
    expect(parsed.cards.map((card) => card.scryfallId)).toEqual(
      mainboard.map((card) => detailsOf(card).scryfall_id),
    );
  });

  it("M3-T1-AC5: an unexpected shape gives a readable INVALID_CUBE_JSON error", () => {
    const at = `cards.mainboard[${BROKEN_INDEX}]`;
    // [label, input, expected path; a RegExp where the order of the checks
    // may pick one of several right paths]
    const cases: [string, unknown, string | RegExp][] = [
      ["null", null, ""],
      ["number", 42, ""],
      ["string", "Cube not found.", ""],
      ["array", [], ""],
      ["empty object", {}, /^(name|cards)$/],
      ["cards empty", { name: "Fixture Cube", cards: {} }, "cards.mainboard"],
      [
        "mainboard not an array",
        { name: "Fixture Cube", cards: { mainboard: {} } },
        "cards.mainboard",
      ],
      [
        "card null",
        withBrokenCard((_, mainboard) => {
          mainboard[BROKEN_INDEX] = null;
        }),
        at,
      ],
      [
        "details missing",
        withBrokenCard((card) => {
          delete card.details;
        }),
        `${at}.details`,
      ],
      [
        "scryfall_id not a UUID",
        withBrokenCard((card) => {
          detailsOf(card).scryfall_id = "not-a-uuid";
        }),
        `${at}.details.scryfall_id`,
      ],
      [
        "cmc as a string",
        withBrokenCard((card) => {
          detailsOf(card).cmc = "3";
        }),
        `${at}.details.cmc`,
      ],
      [
        "unknown color",
        withBrokenCard((card) => {
          detailsOf(card).colors = ["X"];
        }),
        `${at}.details.colors[0]`,
      ],
    ];

    for (const [label, input, path] of cases) {
      const result = withoutThrow(label, () => parseCubeJson(input));
      if (result.ok) {
        throw new Error(`${label}: expected an error, got ok`);
      }
      const { error } = result;
      expect(error.code, label).toBe("INVALID_CUBE_JSON");
      if (error.code !== "INVALID_CUBE_JSON") {
        continue;
      }
      if (typeof path === "string") {
        expect(error.path, label).toBe(path);
      } else {
        expect(error.path, label).toMatch(path);
      }
      expect(typeof error.message, label).toBe("string");
      expect(error.message.trim(), label).not.toBe("");
    }
  });

  it("M3-T1-AC5: never throws on arbitrary JSON", () => {
    const check = (input: unknown) => {
      const result = withoutThrow(JSON.stringify(input), () =>
        parseCubeJson(input),
      );
      if (!result.ok) {
        expect(result.error.code).toBe("INVALID_CUBE_JSON");
        if (result.error.code === "INVALID_CUBE_JSON") {
          expect(typeof result.error.path).toBe("string");
          expect(result.error.message.trim()).not.toBe("");
        }
      }
    };

    fc.assert(fc.property(fc.jsonValue(), check), { numRuns: 500 });
    // Close to the real shape, so the parser goes deeper.
    const cardLike = fc.record(
      { details: fc.dictionary(fc.string(), fc.jsonValue()) },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(
        fc.record({
          name: fc.jsonValue(),
          cards: fc.record({
            mainboard: fc.array(fc.oneof(cardLike, fc.jsonValue())),
          }),
        }),
        check,
      ),
      { numRuns: 300 },
    );
  });
});
