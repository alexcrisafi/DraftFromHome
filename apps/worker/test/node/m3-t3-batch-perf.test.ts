import {
  ADVENTURE_SCRYFALL_ID,
  DFC_SCRYFALL_ID,
  NOT_FOUND_SCRYFALL_ID,
  PHYREXIAN_SCRYFALL_ID,
  SPLIT_SCRYFALL_ID,
  X_COST_SCRYFALL_ID,
  collectionResponse,
} from "@mtg-draft/fakes";
import { fixtureCards } from "@mtg-draft/fakes/fixtures";
import { describe, expect, it } from "vitest";
import { parseScryfallCollection } from "../../src/catalog/scryfall-collection";
import { IMPORT_BATCH_SIZE, planBatch } from "../../src/import/batch";

// Acceptance test for M3-T3-AC7, in Node (design: Import del cubo; D-016,
// D-037). The pure work of one import call on a 75-card batch: JSON.parse of
// the Scryfall answer, parseScryfallCollection and planBatch. Its mean over
// 50 runs must stay under 5 ms, an indicator of the 10 ms CPU limit of the
// Workers free plan.
//
// The answer comes from the fixture, with every card inflated to the size of
// a real Scryfall card (about 4 KB: legalities, prices, URIs, oracle text),
// so JSON.parse costs what it costs in production.

const WARM_UP_RUNS = 5;
const TIMED_RUNS = 50;
const MEAN_LIMIT_MS = 5;
const MIN_CARD_BYTES = 4_000;

const LEGALITY_FORMATS = [
  "standard",
  "future",
  "historic",
  "timeless",
  "gladiator",
  "pioneer",
  "explorer",
  "modern",
  "legacy",
  "pauper",
  "vintage",
  "penny",
  "commander",
  "oathbreaker",
  "standardbrawl",
  "brawl",
  "alchemy",
  "paupercommander",
  "duel",
  "oldschool",
  "premodern",
  "predh",
] as const;

const ORACLE_SENTENCES = [
  "When this creature enters, look at the top three cards of your library.",
  "Put one of them into your hand and the rest on the bottom in any order.",
  "Whenever you cast your second spell each turn, create a 1/1 Spirit token.",
  "At the beginning of your end step, if you gained life this turn, draw a card.",
  "Sacrifice another creature: target creature gets -1/-1 until end of turn.",
] as const;

// Fields of a real Scryfall card that the importer does not read.
function realisticExtras(card: Record<string, unknown>, n: number) {
  const id = String(card.id);
  const set = String(card.set);
  const number = String(card.collector_number);
  const api = "https://api.scryfall.com";
  const web = "https://scryfall.com";
  return {
    multiverse_ids: [600_000 + n],
    mtgo_id: 110_000 + n,
    arena_id: 90_000 + n,
    tcgplayer_id: 500_000 + n,
    cardmarket_id: 700_000 + n,
    uri: `${api}/cards/${id}`,
    scryfall_uri: `${web}/card/${set}/${number}/fixture-card-${String(n)}?utm_source=api`,
    highres_image: true,
    oracle_text: ORACLE_SENTENCES.join("\n"),
    flavor_text:
      "The archivists kept every page, even the ones that burned themselves.",
    power: "2",
    toughness: "3",
    keywords: ["Flying", "Ward", "Scry"],
    games: ["paper", "arena", "mtgo"],
    legalities: Object.fromEntries(
      LEGALITY_FORMATS.map((format, i) => [
        format,
        i % 3 === 0 ? "not_legal" : "legal",
      ]),
    ),
    reserved: false,
    game_changer: false,
    foil: true,
    nonfoil: true,
    finishes: ["nonfoil", "foil"],
    oversized: false,
    promo: false,
    reprint: false,
    variation: false,
    set_id: "f1c7ae00-0000-4000-8000-0000000005e7",
    set_type: "expansion",
    set_uri: `${api}/sets/f1c7ae00-0000-4000-8000-0000000005e7`,
    set_search_uri: `${api}/cards/search?order=set&q=e%3A${set}&unique=prints`,
    scryfall_set_uri: `${web}/sets/${set}?utm_source=api`,
    rulings_uri: `${api}/cards/${id}/rulings`,
    prints_search_uri: `${api}/cards/search?order=released&q=oracleid%3A${String(card.oracle_id)}&unique=prints`,
    digital: false,
    card_back_id: "0aeebaf5-8c7d-4636-9e82-8c27447861f7",
    artist_ids: ["f1c7ae00-0000-4000-8000-00000000a271"],
    illustration_id: `f1c7ae00-0000-4000-8000-${String(n).padStart(12, "0")}`,
    border_color: "black",
    frame: "2015",
    frame_effects: ["legendary"],
    security_stamp: "oval",
    full_art: false,
    textless: false,
    booster: true,
    story_spotlight: false,
    edhrec_rank: 1_000 + n,
    penny_rank: 2_000 + n,
    preview: {
      source: "Fixture Previews",
      source_uri: "https://previews.example.invalid/fixture",
      previewed_at: "2026-10-01",
    },
    prices: {
      usd: "0.25",
      usd_foil: "1.10",
      usd_etched: null,
      eur: "0.20",
      eur_foil: "0.95",
      tix: "0.03",
    },
    related_uris: {
      gatherer: `https://gatherer.wizards.com/Pages/Card/Details.aspx?multiverseid=${String(600_000 + n)}`,
      tcgplayer_infinite_articles: `https://partner.tcgplayer.com/c/4931599/1830156/21018?subId1=api&trafcat=infinite&u=https%3A%2F%2Finfinite.tcgplayer.com%2Fsearch%3FcontentMode%3Darticle%26game%3Dmagic%26q%3Dfixture-${String(n)}`,
      tcgplayer_infinite_decks: `https://partner.tcgplayer.com/c/4931599/1830156/21018?subId1=api&trafcat=infinite&u=https%3A%2F%2Finfinite.tcgplayer.com%2Fsearch%3FcontentMode%3Ddeck%26game%3Dmagic%26q%3Dfixture-${String(n)}`,
      edhrec: `https://edhrec.com/route/?cc=fixture-card-${String(n)}`,
    },
    purchase_uris: {
      tcgplayer: `https://partner.tcgplayer.com/c/4931599/1830156/21018?subId1=api&u=https%3A%2F%2Fwww.tcgplayer.com%2Fproduct%2F${String(500_000 + n)}%3Fpage%3D1`,
      cardmarket: `https://www.cardmarket.com/en/Magic/Products/Search?referrer=scryfall&searchString=fixture-card-${String(n)}&utm_campaign=card_prices&utm_medium=text&utm_source=scryfall`,
      cardhoarder: `https://www.cardhoarder.com/cards/${String(110_000 + n)}?affiliate_id=scryfall&ref=card-profile&utm_campaign=affiliate&utm_medium=card&utm_source=scryfall`,
    },
  };
}

// The fixture card with the extra fields, padded with oracle text up to
// MIN_CARD_BYTES of JSON.
function inflate(card: Record<string, unknown>, n: number) {
  const big: Record<string, unknown> = { ...card, ...realisticExtras(card, n) };
  let sentence = 0;
  while (JSON.stringify(big).length < MIN_CARD_BYTES) {
    big.oracle_text = `${String(big.oracle_text)}\n${ORACLE_SENTENCES[sentence % ORACLE_SENTENCES.length] ?? ""}`;
    sentence += 1;
  }
  return big;
}

// 75 distinct fixture ids: the first 71 cards (with the duplicate source,
// the double-faced card, the custom-image card, the not-found card and the
// owner color change) plus phyrexian, X cost, split and adventure cards.
function batchIds(): string[] {
  const special = [
    PHYREXIAN_SCRYFALL_ID,
    X_COST_SCRYFALL_ID,
    SPLIT_SCRYFALL_ID,
    ADVENTURE_SCRYFALL_ID,
  ];
  const first = fixtureCards()
    .map((card) => card.id)
    .filter((id) => !special.includes(id))
    .slice(0, IMPORT_BATCH_SIZE - special.length);
  return [...first, ...special];
}

describe("M3-T3 batch transformation cost", () => {
  it("M3-T3-AC7: transforming a 75-card batch averages under 5 ms over 50 runs", () => {
    const ids = batchIds();
    expect(IMPORT_BATCH_SIZE).toBe(75);
    expect(ids).toHaveLength(75);
    expect(new Set(ids).size).toBe(75);
    for (const id of [
      DFC_SCRYFALL_ID,
      SPLIT_SCRYFALL_ID,
      ADVENTURE_SCRYFALL_ID,
      NOT_FOUND_SCRYFALL_ID,
    ]) {
      expect(ids).toContain(id);
    }

    const answer = collectionResponse(ids.map((id) => ({ id })));
    const text = JSON.stringify({
      ...answer,
      data: answer.data.map((card, i) =>
        inflate(card as unknown as Record<string, unknown>, i),
      ),
    });
    // Realistic size: 74 cards of at least 4 KB each.
    expect(text.length).toBeGreaterThan(74 * MIN_CARD_BYTES);

    const rows = ids.map((scryfallId, cardIdx) => ({
      cardIdx,
      scryfallId,
      name: `Card ${String(cardIdx)}`,
    }));
    const notFoundIdx = ids.indexOf(NOT_FOUND_SCRYFALL_ID);

    // The whole work of one call, from the answer text to the row changes.
    const run = () => {
      const body: unknown = JSON.parse(text);
      const lookup = parseScryfallCollection(body, ids);
      return planBatch(rows, lookup);
    };

    // The measured work does what the import needs.
    const plan = run();
    expect(plan.updates).toHaveLength(74);
    expect(plan.notFound).toEqual([
      {
        cardIdx: notFoundIdx,
        scryfallId: NOT_FOUND_SCRYFALL_ID,
        name: `Card ${String(notFoundIdx)}`,
      },
    ]);

    for (let i = 0; i < WARM_UP_RUNS; i += 1) {
      run();
    }
    let totalMs = 0;
    let updates = 0;
    for (let i = 0; i < TIMED_RUNS; i += 1) {
      const start = performance.now();
      const result = run();
      totalMs += performance.now() - start;
      updates += result.updates.length;
    }
    // Keeps the results alive, so the runs cannot be optimized away.
    expect(updates).toBe(74 * TIMED_RUNS);

    const meanMs = totalMs / TIMED_RUNS;
    expect(meanMs, `mean ${meanMs.toFixed(3)} ms`).toBeLessThan(MEAN_LIMIT_MS);
  });
});
