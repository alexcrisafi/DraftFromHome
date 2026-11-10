import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cardTypes, typeCounts } from "../src/card-types.ts";
import { sortByCost, sortByName } from "../src/pool-sort.ts";

// Acceptance tests for M10-T18 (AC1, plus the pure parts of AC2 and AC4),
// unit part: the type filter and the sort of «Le mie carte» (D-072, A-068;
// D-049, A-023).
//
// - cardTypes(typeLine: string | null): the card types of the front face
//   (the text before the first " // "), read as whole words from Scryfall's
//   English type line. Keys: "creature", "instant", "sorcery", "artifact",
//   "enchantment", "planeswalker", "land", "battle", returned in that
//   canonical order, without duplicates. null, "" and anything else give [].
// - typeCounts(cards: {typeLine}[]): { all: <number of cards>, <type>: n }
//   with only the types present; a card with several types counts in each.
// - sortByName(cards): a new array, name order of
//   Intl.Collator("it", { sensitivity: "accent" }) (case ignored), ties by
//   cardIdx. sortByCost(cards): a new array, cmc ascending (null = 0), then
//   the same name order, then cardIdx. Neither mutates its input.

const CANONICAL = [
  "creature",
  "instant",
  "sorcery",
  "artifact",
  "enchantment",
  "planeswalker",
  "land",
  "battle",
] as const;
type Key = (typeof CANONICAL)[number];

const ENGLISH: Readonly<Record<Key, string>> = {
  creature: "Creature",
  instant: "Instant",
  sorcery: "Sorcery",
  artifact: "Artifact",
  enchantment: "Enchantment",
  planeswalker: "Planeswalker",
  land: "Land",
  battle: "Battle",
};

const SUPERTYPES = ["Legendary", "Basic", "Snow", "World", "Kindred", "Tribal"];
const SUBTYPES = ["Golem", "Elf", "Aura", "Siege", "Forest", "Jace", "Human"];

describe("M10-T18-AC1 cardTypes", () => {
  const cases: [string | null, Key[]][] = [
    ["Artifact Creature — Golem", ["creature", "artifact"]],
    ["Creature — Human Werewolf // Creature — Werewolf", ["creature"]],
    ["Instant // Sorcery", ["instant"]],
    ["Creature — Giant Knight // Sorcery — Adventure", ["creature"]],
    ["Legendary Planeswalker — Jace", ["planeswalker"]],
    ["Battle — Siege", ["battle"]],
    ["Land Creature — Forest Dryad", ["creature", "land"]],
    ["Kindred Instant — Elf", ["instant"]],
    ["Basic Land — Forest", ["land"]],
    ["Enchantment — Aura", ["enchantment"]],
    ["Sorcery", ["sorcery"]],
    ["Artifact", ["artifact"]],
    ["Legendary Enchantment Artifact", ["artifact", "enchantment"]],
  ];

  it.each(cases)(
    "M10-T18-AC1: %j gives the front face types %j",
    (typeLine, expected) => {
      expect(cardTypes(typeLine)).toEqual(expected);
    },
  );

  it("M10-T18-AC1: «Artifact Creature — Golem» gives Artifact and Creature (the AC example)", () => {
    const types = cardTypes("Artifact Creature — Golem");
    expect([...types].sort()).toEqual(["artifact", "creature"]);
  });

  it("M10-T18-AC1: null, the empty line and an Italian type line give no types", () => {
    expect(cardTypes(null)).toEqual([]);
    expect(cardTypes("")).toEqual([]);
    expect(cardTypes("Creatura — Elfo")).toEqual([]);
  });

  it("M10-T18-AC1: only whole words count («Landfall Token», «Creatures»)", () => {
    expect(cardTypes("Landfall Token")).toEqual([]);
    expect(cardTypes("Creatures")).toEqual([]);
    expect(cardTypes("Artifacts Instantly")).toEqual([]);
  });

  it("M10-T18-AC1: a type that appears only on the back face is not read", () => {
    expect(cardTypes("Enchantment // Creature — Spirit")).toEqual([
      "enchantment",
    ]);
    expect(cardTypes("Sorcery // Land")).toEqual(["sorcery"]);
  });

  // A front face built from random supertypes, card types and subtypes, in
  // random order: the result is the card types used, in canonical order.
  const frontFace = fc
    .record({
      supertypes: fc.subarray(SUPERTYPES),
      types: fc.subarray([...CANONICAL]),
      order: fc.array(fc.nat(), { minLength: 16, maxLength: 16 }),
      subtypes: fc.subarray(SUBTYPES),
      repeat: fc.boolean(),
    })
    .map(({ supertypes, types, order, subtypes, repeat }) => {
      const words = [...supertypes, ...types.map((key) => ENGLISH[key])];
      if (repeat && types[0] !== undefined) {
        words.push(ENGLISH[types[0]]);
      }
      const shuffled = words
        .map((word, i) => ({ word, rank: order[i] ?? 0 }))
        .sort((a, b) => a.rank - b.rank)
        .map((entry) => entry.word);
      const head = shuffled.join(" ");
      const line =
        subtypes.length === 0 ? head : `${head} — ${subtypes.join(" ")}`;
      return { line, types };
    });

  it("M10-T18-AC1: property: the front face types, in canonical order, without duplicates, whatever the back face", () => {
    fc.assert(
      fc.property(frontFace, fc.string(), ({ line, types }, back) => {
        const expected = CANONICAL.filter((key) => types.includes(key));
        expect(cardTypes(line)).toEqual(expected);
        expect(cardTypes(`${line} // ${back}`)).toEqual(expected);
      }),
    );
  });

  it("M10-T18-AC1: property: any line gives a subset of the 8 types, in canonical order", () => {
    const word = fc.constantFrom(
      ...Object.values(ENGLISH),
      ...SUPERTYPES,
      ...SUBTYPES,
      "—",
      "//",
      "Token",
    );
    const line = fc.oneof(
      fc.string(),
      fc.array(word, { maxLength: 10 }).map((words) => words.join(" ")),
    );
    fc.assert(
      fc.property(line, (typeLine) => {
        const types: readonly string[] = cardTypes(typeLine);
        const ranks: number[] = types.map((key) =>
          (CANONICAL as readonly string[]).indexOf(key),
        );
        expect(ranks.every((rank) => rank >= 0)).toBe(true);
        expect(ranks).toEqual([...new Set(ranks)].sort((a, b) => a - b));
      }),
    );
  });
});

describe("M10-T18-AC2 typeCounts", () => {
  it("M10-T18-AC2: a card with several types counts in each; absent types are missing; all is the card count", () => {
    const cards = [
      { typeLine: "Artifact Creature — Golem" },
      { typeLine: "Creature — Elf" },
      { typeLine: "Land Creature — Forest Dryad" },
      { typeLine: "Instant // Sorcery" },
      { typeLine: null },
      { typeLine: "Basic Land — Forest" },
    ];
    expect(typeCounts(cards)).toEqual({
      all: 6,
      creature: 3,
      instant: 1,
      artifact: 1,
      land: 2,
    });
  });

  it("M10-T18-AC2: an empty pool gives only all = 0", () => {
    expect(typeCounts([])).toEqual({ all: 0 });
  });

  it("M10-T18-AC2: property: all is the card count and each type counts the cards that have it", () => {
    const typeLine = fc.oneof(
      fc.constant(null),
      fc
        .subarray([...CANONICAL], { minLength: 0 })
        .map((keys) => keys.map((key) => ENGLISH[key]).join(" ")),
    );
    fc.assert(
      fc.property(fc.array(fc.record({ typeLine })), (cards) => {
        const counts = typeCounts(cards) as Record<string, number>;
        expect(counts.all).toBe(cards.length);
        for (const key of CANONICAL) {
          const n = cards.filter((card) =>
            cardTypes(card.typeLine).includes(key),
          ).length;
          if (n === 0) {
            expect(key in counts, `${key} is absent`).toBe(false);
          } else {
            expect(counts[key], key).toBe(n);
          }
        }
      }),
    );
  });
});

// ---- Sort helpers (M10-T18-AC4) --------------------------------------------

type Card = { cardIdx: number; name: string; cmc: number | null };

const collator = new Intl.Collator("it", { sensitivity: "accent" });

function referenceByName(a: Card, b: Card): number {
  return collator.compare(a.name, b.name) || a.cardIdx - b.cardIdx;
}

function referenceByCost(a: Card, b: Card): number {
  return (a.cmc ?? 0) - (b.cmc ?? 0) || referenceByName(a, b);
}

function idxs(cards: readonly Card[]): number[] {
  return cards.map((card) => card.cardIdx);
}

const NAMES = [
  "Zeta",
  "zeta",
  "Èco",
  "eco",
  "Eco",
  "Alba",
  "alba",
  "Ála",
  "beta",
  "Beta",
  "Ölmo",
  "omega",
];

const cardsArb = fc
  .array(
    fc.record({
      name: fc.oneof(fc.constantFrom(...NAMES), fc.string({ maxLength: 6 })),
      cmc: fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 8 })),
    }),
    { maxLength: 25 },
  )
  .chain((rows) =>
    fc
      .shuffledSubarray(
        Array.from({ length: 100 }, (_, i) => i),
        { minLength: rows.length, maxLength: rows.length },
      )
      .map((indexes) =>
        rows.map((row, i): Card => ({ ...row, cardIdx: indexes[i] ?? i })),
      ),
  );

describe("M10-T18-AC4 sortByName", () => {
  it("M10-T18-AC4: «A–Z» uses the Italian order, ignores case, keeps accents apart and breaks ties on cardIdx", () => {
    const cards: Card[] = [
      { cardIdx: 1, name: "Zeta", cmc: 1 },
      { cardIdx: 2, name: "éclair", cmc: 2 },
      { cardIdx: 3, name: "Eclair", cmc: 3 },
      { cardIdx: 9, name: "apple", cmc: 4 },
      { cardIdx: 4, name: "Apple", cmc: 5 },
      { cardIdx: 5, name: "banana", cmc: 0 },
    ];
    // Code-unit order would be Apple, Eclair, Zeta, apple, banana, éclair.
    expect(idxs(sortByName(cards))).toEqual([4, 9, 5, 3, 2, 1]);
  });

  it("M10-T18-AC4: sortByName returns a new array and leaves the input as it was", () => {
    const cards: Card[] = [
      { cardIdx: 2, name: "b", cmc: 1 },
      { cardIdx: 1, name: "a", cmc: 2 },
    ];
    const before = structuredClone(cards);
    const sorted = sortByName(cards);
    expect(sorted).not.toBe(cards);
    expect(cards).toEqual(before);
    expect(idxs(sorted)).toEqual([1, 2]);
  });

  it("M10-T18-AC4: property: sortByName is the collator order with cardIdx ties", () => {
    fc.assert(
      fc.property(cardsArb, (cards) => {
        const before = structuredClone(cards);
        const sorted = sortByName(cards);
        expect(cards).toEqual(before);
        expect(idxs(sorted)).toEqual(idxs([...cards].sort(referenceByName)));
      }),
    );
  });
});

describe("M10-T18-AC4 sortByCost", () => {
  it("M10-T18-AC4: «Costo» sorts by mana value ascending, null as 0, then by name, then by cardIdx", () => {
    const cards: Card[] = [
      { cardIdx: 1, name: "Zeta", cmc: 2 },
      { cardIdx: 2, name: "alba", cmc: 2 },
      { cardIdx: 3, name: "Forest", cmc: 0 },
      { cardIdx: 4, name: "Bosco", cmc: null },
      { cardIdx: 5, name: "Drago", cmc: 5 },
      { cardIdx: 6, name: "Alba", cmc: 2 },
      { cardIdx: 7, name: "Ago", cmc: 1 },
    ];
    expect(idxs(sortByCost(cards))).toEqual([4, 3, 7, 2, 6, 1, 5]);
  });

  it("M10-T18-AC4: sortByCost returns a new array and leaves the input as it was", () => {
    const cards: Card[] = [
      { cardIdx: 2, name: "b", cmc: 3 },
      { cardIdx: 1, name: "a", cmc: 1 },
    ];
    const before = structuredClone(cards);
    const sorted = sortByCost(cards);
    expect(sorted).not.toBe(cards);
    expect(cards).toEqual(before);
    expect(idxs(sorted)).toEqual([1, 2]);
  });

  it("M10-T18-AC4: property: sortByCost is cmc (null = 0), then the name order, then cardIdx", () => {
    fc.assert(
      fc.property(cardsArb, (cards) => {
        const before = structuredClone(cards);
        const sorted = sortByCost(cards);
        expect(cards).toEqual(before);
        expect(idxs(sorted)).toEqual(idxs([...cards].sort(referenceByCost)));
      }),
    );
  });
});
