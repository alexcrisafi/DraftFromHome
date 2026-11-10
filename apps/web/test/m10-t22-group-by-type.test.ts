import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  OTHER_GROUP_LABEL,
  TYPE_GROUPS,
  groupByType,
  typeGroupOf,
} from "../src/card-types.ts";

// Acceptance tests for M10-T22 (pure parts of AC3), unit part: «Raggruppa:
// Tipo» in «Le mie carte» (D-079; A-068, A-023).
//
// - TYPE_GROUPS: the type sections in screen order, each {type, label}:
//   creature «Creature», planeswalker «Planeswalker», instant «Istantanei»,
//   sorcery «Stregonerie», artifact «Artefatti», enchantment «Incantesimi»,
//   battle «Battaglie», land «Terre».
// - OTHER_GROUP_LABEL: «Altro», the last section, for cards without a
//   recognised type.
// - typeGroupOf(typeLine): the first TYPE_GROUPS entry among
//   cardTypes(typeLine) (front face, whole words), else "other".
// - groupByType(cards): [{group, label, cards}] with only the non-empty
//   sections, in TYPE_GROUPS order, "other" last. Stable: inside a section
//   the cards keep their input order. Each card once. Input not mutated.

const ORDER = [
  ["creature", "Creature"],
  ["planeswalker", "Planeswalker"],
  ["instant", "Istantanei"],
  ["sorcery", "Stregonerie"],
  ["artifact", "Artefatti"],
  ["enchantment", "Incantesimi"],
  ["battle", "Battaglie"],
  ["land", "Terre"],
] as const;
type Group = (typeof ORDER)[number][0] | "other";

type Card = { id: number; typeLine: string | null };

// Independent mirror of the rule: front face, text before "—", whole words.
const ENGLISH: Readonly<Record<Exclude<Group, "other">, string>> = {
  creature: "Creature",
  planeswalker: "Planeswalker",
  instant: "Instant",
  sorcery: "Sorcery",
  artifact: "Artifact",
  enchantment: "Enchantment",
  battle: "Battle",
  land: "Land",
};

function expectedGroup(typeLine: string | null): Group {
  const front = (typeLine ?? "").split(" // ")[0] ?? "";
  const words = new Set((front.split("—")[0] ?? "").split(/\s+/));
  return ORDER.find(([type]) => words.has(ENGLISH[type]))?.[0] ?? "other";
}

function card(id: number, typeLine: string | null): Card {
  return { id, typeLine };
}

describe("M10-T22-AC3 TYPE_GROUPS and OTHER_GROUP_LABEL", () => {
  it("M10-T22-AC3: the type sections are Creature, Planeswalker, Istantanei, Stregonerie, Artefatti, Incantesimi, Battaglie, Terre, in this order", () => {
    expect(TYPE_GROUPS.map((entry) => [entry.type, entry.label])).toEqual(
      ORDER.map(([type, label]) => [type, label]),
    );
  });

  it("M10-T22-AC3: the section for cards without a recognised type is «Altro»", () => {
    expect(OTHER_GROUP_LABEL).toBe("Altro");
  });
});

describe("M10-T22-AC3 typeGroupOf", () => {
  const cases: [string | null, Group][] = [
    ["Creature — Elf", "creature"],
    ["Artifact Creature — Golem", "creature"],
    ["Land Creature — Forest Dryad", "creature"],
    ["Enchantment Creature — Nymph", "creature"],
    ["Legendary Enchantment Artifact Creature — God", "creature"],
    ["Legendary Planeswalker — Jace", "planeswalker"],
    ["Kindred Instant — Elf", "instant"],
    ["Instant // Sorcery", "instant"],
    ["Sorcery // Instant", "sorcery"],
    ["Creature — Giant Knight // Sorcery — Adventure", "creature"],
    ["Sorcery", "sorcery"],
    ["Artifact Land", "artifact"],
    ["Artifact", "artifact"],
    ["Legendary Artifact — Equipment", "artifact"],
    ["Artifact Enchantment", "artifact"],
    ["Enchantment — Aura", "enchantment"],
    ["Enchantment Land — Urza's", "enchantment"],
    ["Battle — Siege", "battle"],
    ["Basic Land — Forest", "land"],
    ["Land", "land"],
    ["Land // Land", "land"],
    [null, "other"],
    ["", "other"],
    ["Conspiracy", "other"],
    ["Scheme", "other"],
    ["creature", "other"],
    ["Creatures", "other"],
    ["Plane — Dominaria", "other"],
  ];

  for (const [typeLine, expected] of cases) {
    it(`M10-T22-AC3: ${JSON.stringify(typeLine)} goes to ${expected}`, () => {
      expect(typeGroupOf(typeLine)).toBe(expected);
    });
  }
});

describe("M10-T22-AC3 groupByType", () => {
  it("M10-T22-AC3: sections in order, only the non-empty ones, «Altro» last; a multi-type card is in its first section only", () => {
    const cards = [
      card(0, null),
      card(1, "Basic Land — Forest"),
      card(2, "Artifact Creature — Golem"),
      card(3, "Battle — Siege"),
      card(4, "Artifact Land"),
      card(5, "Instant // Sorcery"),
      card(6, "Kindred Instant — Elf"),
      card(7, "Legendary Planeswalker — Jace"),
      card(8, "Land Creature — Forest Dryad"),
      card(9, ""),
      card(10, "Enchantment Creature — Nymph"),
      card(11, "Conspiracy"),
    ];
    const sections = groupByType(cards);
    expect(
      sections.map((s) => ({
        group: s.group,
        label: s.label,
        ids: s.cards.map((c) => c.id),
      })),
    ).toEqual([
      { group: "creature", label: "Creature", ids: [2, 8, 10] },
      { group: "planeswalker", label: "Planeswalker", ids: [7] },
      { group: "instant", label: "Istantanei", ids: [5, 6] },
      { group: "artifact", label: "Artefatti", ids: [4] },
      { group: "battle", label: "Battaglie", ids: [3] },
      { group: "land", label: "Terre", ids: [1] },
      { group: "other", label: "Altro", ids: [0, 9, 11] },
    ]);
  });

  it("M10-T22-AC3: the cards keep their objects (same references)", () => {
    const cards = [card(0, "Sorcery"), card(1, "Sorcery")];
    const [section] = groupByType(cards);
    expect(section?.cards[0]).toBe(cards[0]);
    expect(section?.cards[1]).toBe(cards[1]);
  });

  it("M10-T22-AC3: no cards give no sections; only unknown types give only «Altro»", () => {
    expect(groupByType([])).toEqual([]);
    const only = groupByType([card(0, null), card(1, "Scheme")]);
    expect(only.map((s) => [s.group, s.label])).toEqual([["other", "Altro"]]);
  });

  it("M10-T22-AC3: one section per present type, in order, with no «Altro» when every card has a type", () => {
    const cards = [card(0, "Land"), card(1, "Creature — Elf")];
    expect(groupByType(cards).map((s) => s.label)).toEqual([
      "Creature",
      "Terre",
    ]);
  });

  const WORDS = [
    "Creature",
    "Planeswalker",
    "Instant",
    "Sorcery",
    "Artifact",
    "Enchantment",
    "Battle",
    "Land",
    "Legendary",
    "Kindred",
    "Basic",
    "Conspiracy",
  ];
  const typeLineArb: fc.Arbitrary<string | null> = fc.oneof(
    fc.constant(null),
    fc.constant(""),
    fc
      .tuple(
        fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 4 }),
        fc.option(fc.constantFrom("Elf", "Golem", "Aura"), { nil: undefined }),
        fc.option(
          fc.array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 3 }),
          { nil: undefined },
        ),
      )
      .map(([words, sub, back]) => {
        const front = words.join(" ") + (sub === undefined ? "" : ` — ${sub}`);
        return back === undefined ? front : `${front} // ${back.join(" ")}`;
      }),
  );
  const cardsArb = fc
    .array(typeLineArb, { maxLength: 30 })
    .map((lines) => lines.map((line, id) => card(id, line)));

  it("M10-T22-AC3: property: a permutation with each card once, in its first-type section, order kept inside a section, sections in order, input not mutated", () => {
    const groupOrder: Group[] = [...ORDER.map(([type]) => type), "other"];
    fc.assert(
      fc.property(cardsArb, (cards) => {
        const before = structuredClone(cards);
        const refs = [...cards];
        const sections = groupByType(cards);

        for (const c of cards) {
          expect(typeGroupOf(c.typeLine)).toBe(expectedGroup(c.typeLine));
        }

        // Input untouched: same items, same order, same content.
        expect(cards).toEqual(before);
        expect(cards.every((c, i) => c === refs[i])).toBe(true);

        // Non-empty sections, strictly in the canonical order, "other" last.
        const groups = sections.map((s) => s.group as Group);
        for (const section of sections) {
          expect(section.cards.length).toBeGreaterThan(0);
        }
        const positions = groups.map((g) => groupOrder.indexOf(g));
        expect(positions.every((p) => p >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
        expect(new Set(groups).size).toBe(groups.length);
        for (const section of sections) {
          const expectedLabel =
            section.group === "other"
              ? "Altro"
              : ORDER.find(([type]) => type === section.group)?.[1];
          expect(section.label).toBe(expectedLabel);
        }

        // A permutation: each card exactly once.
        const out = sections.flatMap((s) => s.cards);
        expect(out).toHaveLength(cards.length);
        expect(new Set(out).size).toBe(cards.length);
        for (const c of cards) {
          expect(out).toContain(c);
        }

        // Each card in its first-type section, input order inside it.
        for (const section of sections) {
          const expected = cards.filter(
            (c) => expectedGroup(c.typeLine) === section.group,
          );
          expect(section.cards).toEqual(expected);
          expect(section.cards.every((c, i) => c === expected[i])).toBe(true);
        }
        // Every present group has a section.
        expect(new Set(groups)).toEqual(
          new Set(cards.map((c) => expectedGroup(c.typeLine))),
        );
      }),
    );
  });
});
