import type { DraftConfig, DraftState } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { apiRequest, callApi, callApp, type TestUser } from "./helpers/auth";
import { spyD1 } from "./helpers/d1-spy";
import {
  BIG,
  TRI,
  at,
  call,
  dbState,
  draftPath,
  enginePool,
  expectJsonError,
  head,
  okJson,
  setupPoolDraft,
  totalDecisions,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M6-T3: decks (design: Mazzi, partite e classifica >
// Mazzi; Modello dati: deck_cards, decks; A-004, A-022, D-042, DEV-008).
//
// - PUT /api/drafts/:id/deck (player), strict body {main: number[] (ints
//   >= 0, unique, at most 100), basics: {W?, U?, B?, R?, G?} (ints 0-60,
//   default 0, unknown keys 400)}. In ONE batch: replaces the deck_cards rows
//   of (draft, caller) with the main cards (zone 'main') and the rest of the
//   caller's pool (zone 'side'), and upserts decks (basics JSON with all five
//   keys, updated_at). 200 {deck: {main, side, basics: {W, U, B, R, G},
//   updatedAt}}.
// - Errors in order: 401; 404 {error: "not_found"}; 409 {error:
//   "draft_not_started"} (setup, lobby); 403 {error: "not_a_player"}; 409
//   {error: "draft_not_done"} (running); 400 {error: "invalid_request"} (bad
//   body, duplicates); 400 {error: "invalid_request", code:
//   "CARD_NOT_IN_POOL"}.
// - GET /api/drafts/:id/deck (DEV-008): same guards without the done check;
//   200 {deck: {...} | null}.
//
// The order of the main and side arrays is not part of the contract: they
// are compared sorted. D1 is isolated per file (D-019).

// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;

type Basics = { W: number; U: number; B: number; R: number; G: number };

type Deck = {
  main: number[];
  side: number[];
  basics: Basics;
  updatedAt: number;
};

type DeckBody = { deck: Deck };

const NO_BASICS: Basics = { W: 0, U: 0, B: 0, R: 0, G: 0 };

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m6t3", tag, config, options);
}

function putDeck(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return call(user, draftPath(draftId, "/deck"), { method: "PUT", json: body });
}

function getDeck(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/deck"));
}

function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

function without(all: readonly number[], removed: readonly number[]): number[] {
  const drop = new Set(removed);
  return all.filter((value) => !drop.has(value));
}

function expectRecent(value: number, before: number, after: number): void {
  expect(value).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

// ---- D1 ---------------------------------------------------------------------

type DeckCardRow = { card_idx: number; zone: string };
type DeckRow = { basics: string; updated_at: number };

async function deckCardRows(
  draftId: string,
  userId: string,
): Promise<DeckCardRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT card_idx, zone FROM deck_cards WHERE draft_id = ? AND user_id = ? ORDER BY card_idx",
  )
    .bind(draftId, userId)
    .all<DeckCardRow>();
  return results;
}

async function deckRow(
  draftId: string,
  userId: string,
): Promise<DeckRow | null> {
  return env.DB.prepare(
    "SELECT basics, updated_at FROM decks WHERE draft_id = ? AND user_id = ?",
  )
    .bind(draftId, userId)
    .first<DeckRow>();
}

// Rows of deck_cards and decks of the whole draft.
async function draftDeckCounts(
  draftId: string,
): Promise<{ cards: number; decks: number }> {
  const cards = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM deck_cards WHERE draft_id = ?",
  )
    .bind(draftId)
    .first<{ n: number }>();
  const decks = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM decks WHERE draft_id = ?",
  )
    .bind(draftId)
    .first<{ n: number }>();
  return { cards: cards?.n ?? -1, decks: decks?.n ?? -1 };
}

// Everything stored for the caller's deck, to compare before and after.
async function storedDeck(
  draftId: string,
  userId: string,
): Promise<{ cards: DeckCardRow[]; deck: DeckRow | null }> {
  return {
    cards: await deckCardRows(draftId, userId),
    deck: await deckRow(draftId, userId),
  };
}

// Checks the stored deck: main rows = main, side rows = pool − main, nothing
// else; decks.basics is JSON with exactly the five keys.
async function expectStored(
  f: PoolFixture,
  user: TestUser,
  pool: readonly number[],
  main: readonly number[],
  basics: Basics,
  updatedAt: number,
): Promise<void> {
  const rows = await deckCardRows(f.draftId, user.userId);
  expect(rows).toHaveLength(pool.length);
  expect(
    sorted(rows.filter((r) => r.zone === "main").map((r) => r.card_idx)),
  ).toEqual(sorted(main));
  expect(
    sorted(rows.filter((r) => r.zone === "side").map((r) => r.card_idx)),
  ).toEqual(sorted(without(pool, main)));
  expect(rows.every((r) => r.zone === "main" || r.zone === "side")).toBe(true);

  const deck = await deckRow(f.draftId, user.userId);
  if (deck === null) {
    throw new Error("no decks row");
  }
  expect(JSON.parse(deck.basics)).toStrictEqual(basics);
  expect(Object.keys(JSON.parse(deck.basics) as object).sort()).toEqual([
    "B",
    "G",
    "R",
    "U",
    "W",
  ]);
  expect(deck.updated_at).toBe(updatedAt);
}

// The deck in a response, with main and side sorted.
function normalized(deck: Deck): Deck {
  return { ...deck, main: sorted(deck.main), side: sorted(deck.side) };
}

function expectedDeck(
  pool: readonly number[],
  main: readonly number[],
  basics: Basics,
  updatedAt: number,
): Deck {
  return {
    main: sorted(main),
    side: sorted(without(pool, main)),
    basics,
    updatedAt,
  };
}

// Found cube cards outside every pool, and cube rows not found (not in the
// engine card list at all).
function outsideCards(f: PoolFixture, state: DraftState): number[] {
  const drafted = new Set(
    f.players.flatMap((_, seatNo) => enginePool(state, seatNo)),
  );
  return f.cards
    .map((card) => card.cardIdx)
    .filter((cardIdx) => !drafted.has(cardIdx));
}

describe("M6-T3 PUT and GET /api/drafts/:id/deck", () => {
  it("M6-T3-AC1: PUT saves main, side (rest of the pool) and basics; GET /deck returns the saved deck", async () => {
    const f = await setup("ac1_save", TRI, { status: "done" });
    const state = await dbState(f);
    const seatNo = 0;
    const player = at(f.players, seatNo);
    const pool = enginePool(state, seatNo);
    expect(pool).toHaveLength(TRI.packsPerPlayer * TRI.packSize);

    // DEV-008: no deck yet.
    const empty = await getDeck(player, f.draftId);
    expect(empty.status, await empty.clone().text()).toBe(200);
    expect(await empty.json()).toStrictEqual({ deck: null });

    // Main not in pick order; B and R left out (default 0); 0 and 60 are
    // the bounds (A-022).
    const main = [at(pool, 5), at(pool, 0), at(pool, 8), at(pool, 2)];
    const before = Date.now();
    const body = await okJson<DeckBody>(
      await putDeck(player, f.draftId, {
        main,
        basics: { W: 7, U: 0, G: 60 },
      }),
    );
    const after = Date.now();
    const basics: Basics = { W: 7, U: 0, B: 0, R: 0, G: 60 };

    expect(Object.keys(body)).toEqual(["deck"]);
    expect(Object.keys(body.deck).sort()).toEqual([
      "basics",
      "main",
      "side",
      "updatedAt",
    ]);
    expectRecent(body.deck.updatedAt, before, after);
    expect(normalized(body.deck)).toStrictEqual(
      expectedDeck(pool, main, basics, body.deck.updatedAt),
    );
    expect(body.deck.side).toHaveLength(pool.length - main.length);

    await expectStored(f, player, pool, main, basics, body.deck.updatedAt);

    // GET /deck gives the same deck.
    const saved = await okJson<DeckBody>(await getDeck(player, f.draftId));
    expect(normalized(saved.deck)).toStrictEqual(normalized(body.deck));

    // Nothing written for the other players.
    for (const other of f.players) {
      if (other.userId === player.userId) {
        continue;
      }
      expect(await storedDeck(f.draftId, other.userId)).toStrictEqual({
        cards: [],
        deck: null,
      });
      expect(await okJson<unknown>(await getDeck(other, f.draftId))).toEqual({
        deck: null,
      });
    }
  });

  it("M6-T3-AC1: an empty main is valid: the whole pool goes to the side and basics default to 0 (A-004)", async () => {
    const f = await setup("ac1_empty", TRI, { status: "done" });
    const state = await dbState(f);
    const player = at(f.players, 2);
    const pool = enginePool(state, 2);

    const body = await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main: [], basics: {} }),
    );
    expect(normalized(body.deck)).toStrictEqual(
      expectedDeck(pool, [], NO_BASICS, body.deck.updatedAt),
    );
    expect(body.deck.main).toEqual([]);
    await expectStored(f, player, pool, [], NO_BASICS, body.deck.updatedAt);
  });

  it("M6-T3-AC1: the deck rows and the decks row are written in one batch", async () => {
    const f = await setup("ac1_batch", TRI, { status: "done" });
    const state = await dbState(f);
    const player = at(f.players, 1);
    const pool = enginePool(state, 1);
    const main = pool.slice(0, 6);

    const spy = spyD1(env.DB);
    const res = await callApp(
      apiRequest(draftPath(f.draftId, "/deck"), {
        method: "PUT",
        cookie: player.cookie,
        json: { main, basics: { R: 9 } },
      }),
      {},
      { ...env, DB: spy.db },
    );
    const body = await okJson<DeckBody>(res);

    const isWrite = (sql: string) =>
      /^\s*(insert|delete|update|replace)\b/i.test(sql);
    const onDeckCards = (sql: string) =>
      /["`[]?deck_cards["`\]]?(?=[\s(]|$)/i.test(sql);
    const onDecks = (sql: string) =>
      /["`[]?\bdecks["`\]]?(?=[\s(]|$)/i.test(sql);
    const writes = spy.calls.filter(
      (c) => isWrite(c.sql) && (onDeckCards(c.sql) || onDecks(c.sql)),
    );
    expect(writes.some((c) => onDeckCards(c.sql))).toBe(true);
    expect(writes.some((c) => onDecks(c.sql))).toBe(true);
    expect(
      writes.filter((c) => c.batch === null).map((c) => c.sql),
      "deck writes outside a batch",
    ).toEqual([]);
    expect(new Set(writes.map((c) => c.batch)).size).toBe(1);

    await expectStored(
      f,
      player,
      pool,
      main,
      { ...NO_BASICS, R: 9 },
      body.deck.updatedAt,
    );
  });

  it("M6-T3-AC1: a card outside the caller's pool answers 400 CARD_NOT_IN_POOL and changes nothing", async () => {
    const f = await setup("ac1_outside", TRI, { status: "done" });
    const state = await dbState(f);
    const player = at(f.players, 0);
    const pool = enginePool(state, 0);
    const otherSeat = enginePool(state, 1);
    const outside = outsideCards(f, state);
    // Precondition: found cards left out of the packs and not-found rows.
    const notFound = f.cards
      .filter((c) => c.imageUrl === null)
      .map((c) => c.cardIdx);
    expect(notFound.length).toBeGreaterThan(0);
    expect(without(outside, notFound).length).toBeGreaterThan(0);

    const intruders = [
      at(otherSeat, 0),
      at(enginePool(state, 2), 3),
      at(notFound, 0),
      at(without(outside, notFound), 0),
      0,
      999_999,
    ];

    const tryAll = async (label: string) => {
      for (const intruder of intruders) {
        await expectJsonError(
          await putDeck(player, f.draftId, {
            main: [at(pool, 0), intruder, at(pool, 1)],
            basics: { W: 1 },
          }),
          400,
          { error: "invalid_request", code: "CARD_NOT_IN_POOL" },
          `${label} card ${String(intruder)}`,
        );
      }
    };

    // No deck yet: nothing is written.
    await tryAll("first");
    expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });

    // A saved deck stays as it was.
    await okJson<DeckBody>(
      await putDeck(player, f.draftId, {
        main: pool.slice(0, 3),
        basics: { U: 4 },
      }),
    );
    const saved = await storedDeck(f.draftId, player.userId);
    await tryAll("after save");
    expect(await storedDeck(f.draftId, player.userId)).toStrictEqual(saved);
    expect(await storedDeck(f.draftId, at(f.players, 1).userId)).toEqual({
      cards: [],
      deck: null,
    });
  });

  it("M6-T3-AC1: bad bodies (duplicates, unknown keys, basics below 0 or above 60, non-integers) answer 400 invalid_request and change nothing", async () => {
    const f = await setup("ac1_bad", TRI, { status: "done" });
    const state = await dbState(f);
    const player = at(f.players, 1);
    const pool = enginePool(state, 1);
    const a = at(pool, 0);
    const b = at(pool, 1);
    const tooMany = Array.from({ length: 101 }, (_, i) => 1_000_000 + i);

    const bodies: [string, unknown][] = [
      ["duplicate card", { main: [a, b, a], basics: {} }],
      ["unknown top key", { main: [a], basics: {}, side: [b] }],
      ["unknown top key userId", { main: [a], basics: {}, userId: "x" }],
      ["unknown basics key C", { main: [a], basics: { C: 1 } }],
      ["unknown basics key Wastes", { main: [a], basics: { Wastes: 1 } }],
      ["lowercase basics key", { main: [a], basics: { w: 1 } }],
      ["basics below 0", { main: [a], basics: { W: -1 } }],
      ["basics above 60", { main: [a], basics: { G: 61 } }],
      ["basics not integer", { main: [a], basics: { U: 1.5 } }],
      ["basics as string", { main: [a], basics: { B: "2" } }],
      ["basics not an object", { main: [a], basics: [1, 2] }],
      ["negative card", { main: [-1], basics: {} }],
      ["non-integer card", { main: [1.5], basics: {} }],
      ["card as string", { main: [String(a)], basics: {} }],
      ["main not an array", { main: a, basics: {} }],
      ["main missing", { basics: { W: 1 } }],
      ["more than 100 cards", { main: tooMany, basics: {} }],
      ["body is an array", [a, b]],
      ["body is null", null],
    ];

    const tryAll = async (label: string) => {
      for (const [name, body] of bodies) {
        await expectJsonError(
          await putDeck(player, f.draftId, body),
          400,
          { error: "invalid_request" },
          `${label}: ${name}`,
        );
      }
      await expectJsonError(
        await call(player, draftPath(f.draftId, "/deck"), {
          method: "PUT",
          rawBody: '{"main": [',
        }),
        400,
        { error: "invalid_request" },
        `${label}: malformed JSON`,
      );
    };

    await tryAll("first");
    expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });

    await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main: [a, b], basics: { W: 3 } }),
    );
    const saved = await storedDeck(f.draftId, player.userId);
    await tryAll("after save");
    expect(await storedDeck(f.draftId, player.userId)).toStrictEqual(saved);
  });

  it("M6-T3-AC2: a second PUT replaces the deck: no old rows, new basics, new updated_at", async () => {
    const f = await setup("ac2_replace", TRI, { status: "done" });
    const state = await dbState(f);
    const player = at(f.players, 0);
    const pool = enginePool(state, 0);
    const neighbour = at(f.players, 1);
    const neighbourPool = enginePool(state, 1);

    // Another player's deck, which the caller's PUTs must not touch.
    await okJson<DeckBody>(
      await putDeck(neighbour, f.draftId, {
        main: neighbourPool.slice(0, 5),
        basics: { B: 8 },
      }),
    );
    const neighbourSaved = await storedDeck(f.draftId, neighbour.userId);

    const firstMain = [at(pool, 0), at(pool, 1), at(pool, 2), at(pool, 3)];
    const first = await okJson<DeckBody>(
      await putDeck(player, f.draftId, {
        main: firstMain,
        basics: { W: 5, R: 2 },
      }),
    );
    await expectStored(
      f,
      player,
      pool,
      firstMain,
      { ...NO_BASICS, W: 5, R: 2 },
      first.deck.updatedAt,
    );

    // Age the saved deck, so a fresh updated_at is visible without waiting.
    const old = 1_000;
    await env.DB.prepare(
      "UPDATE decks SET updated_at = ? WHERE draft_id = ? AND user_id = ?",
    )
      .bind(old, f.draftId, player.userId)
      .run();

    // Two cards stay in main, two go back to the side, three are new.
    const secondMain = [
      at(pool, 2),
      at(pool, 3),
      at(pool, 6),
      at(pool, 7),
      at(pool, 9),
    ];
    const before = Date.now();
    const second = await okJson<DeckBody>(
      await putDeck(player, f.draftId, {
        main: secondMain,
        basics: { U: 3, G: 12 },
      }),
    );
    const after = Date.now();
    const secondBasics: Basics = { ...NO_BASICS, U: 3, G: 12 };
    expect(second.deck.updatedAt).toBeGreaterThan(old);
    expectRecent(second.deck.updatedAt, before, after);
    expect(normalized(second.deck)).toStrictEqual(
      expectedDeck(pool, secondMain, secondBasics, second.deck.updatedAt),
    );
    await expectStored(
      f,
      player,
      pool,
      secondMain,
      secondBasics,
      second.deck.updatedAt,
    );
    // Still one decks row for the caller.
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM decks WHERE draft_id = ? AND user_id = ?",
    )
      .bind(f.draftId, player.userId)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);

    const saved = await okJson<DeckBody>(await getDeck(player, f.draftId));
    expect(normalized(saved.deck)).toStrictEqual(normalized(second.deck));

    // A third PUT with an empty main moves everything to the side.
    const third = await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main: [], basics: {} }),
    );
    await expectStored(f, player, pool, [], NO_BASICS, third.deck.updatedAt);

    expect(await storedDeck(f.draftId, neighbour.userId)).toStrictEqual(
      neighbourSaved,
    );
  });

  it("M6-T3-AC3: while the draft runs PUT /deck answers 409 draft_not_done and writes nothing", async () => {
    const f = await setup("ac3_running", TRI, { decisions: 9 });
    const state = await dbState(f);
    expect(state.status).toBe("running");

    for (const [seatNo, player] of f.players.entries()) {
      const pool = enginePool(state, seatNo);
      const label = `seat ${String(seatNo)}`;
      await expectJsonError(
        await putDeck(player, f.draftId, {
          main: pool.slice(0, 1),
          basics: { W: 1 },
        }),
        409,
        { error: "draft_not_done" },
        `${label} valid body`,
      );
      // The done check comes before the body checks.
      await expectJsonError(
        await putDeck(player, f.draftId, { main: [-1], basics: { X: 1 } }),
        409,
        { error: "draft_not_done" },
        `${label} bad body`,
      );
      // GET /deck has no done check (DEV-008).
      expect(await okJson<unknown>(await getDeck(player, f.draftId))).toEqual({
        deck: null,
      });
    }
    // A seatless caller gets 403 before the done check.
    await expectJsonError(
      await putDeck(f.member, f.draftId, { main: [], basics: {} }),
      403,
      { error: "not_a_player" },
    );
    expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });
  });

  it("M6-T3-AC3: in setup and lobby PUT /deck answers 409 draft_not_started and writes nothing", async () => {
    for (const status of ["setup", "lobby"] as const) {
      const f = await setup(`ac3_${status}`, TRI, { status });
      const users =
        status === "lobby" ? [at(f.players, 0), f.member] : [f.admin];
      for (const user of users) {
        const label = `${status} ${user.username}`;
        for (const body of [
          { main: [], basics: {} },
          { main: [-1], basics: { X: 1 } },
        ]) {
          await expectJsonError(
            await putDeck(user, f.draftId, body),
            409,
            { error: "draft_not_started" },
            `${label} PUT ${JSON.stringify(body)}`,
          );
        }
        await expectJsonError(
          await getDeck(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${label} GET`,
        );
      }
      expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });
    }
  });

  it("M6-T3-AC3: the same player who got 409 can save once the last pick ends the draft", async () => {
    const f = await setup("ac3_finish", TRI, {
      decisions: totalDecisions(TRI) - 1,
    });
    const before = await dbState(f);
    expect(before.status).toBe("running");
    const seatNo = before.seats.findIndex((seat) => seat.queue.length > 0);
    const player = at(f.players, seatNo);

    await expectJsonError(
      await putDeck(player, f.draftId, { main: [], basics: {} }),
      409,
      { error: "draft_not_done" },
    );
    expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });

    const pick = await call(player, draftPath(f.draftId, "/picks"), {
      method: "POST",
      json: {
        seatPickNo: at(before.seats, seatNo).decisions + 1,
        cardIdxs: [at(head(before, seatNo), 0)],
      },
    });
    expect(pick.status, await pick.clone().text()).toBe(200);
    const after = await dbState(f);
    expect(after.status).toBe("done");

    const pool = enginePool(after, seatNo);
    const main = pool.slice(0, 2);
    const body = await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main, basics: { W: 2 } }),
    );
    await expectStored(
      f,
      player,
      pool,
      main,
      { ...NO_BASICS, W: 2 },
      body.deck.updatedAt,
    );
  });

  it("PUT and GET /deck: 403 not_a_player without a seat, 404 not_found for a non-member or a missing draft, 401 without a session", async () => {
    const f = await setup("guards", TRI, {
      status: "done",
      adminPlays: false,
    });
    const state = await dbState(f);
    const someCard = at(enginePool(state, 0), 0);
    for (const user of [f.member, f.admin]) {
      await expectJsonError(
        await putDeck(user, f.draftId, { main: [someCard], basics: {} }),
        403,
        { error: "not_a_player" },
        `${user.username} PUT`,
      );
      await expectJsonError(
        await getDeck(user, f.draftId),
        403,
        { error: "not_a_player" },
        `${user.username} GET`,
      );
    }
    await expectJsonError(
      await putDeck(f.outsider, f.draftId, { main: [], basics: {} }),
      404,
      { error: "not_found" },
    );
    await expectJsonError(await getDeck(f.outsider, f.draftId), 404, {
      error: "not_found",
    });
    await expectJsonError(
      await putDeck(at(f.players, 0), crypto.randomUUID(), {
        main: [],
        basics: {},
      }),
      404,
      { error: "not_found" },
    );
    await expectJsonError(
      await getDeck(at(f.players, 0), crypto.randomUUID()),
      404,
      { error: "not_found" },
    );
    await expectJsonError(
      await callApi(draftPath(f.draftId, "/deck"), {
        method: "PUT",
        json: { main: [], basics: {} },
      }),
      401,
      { error: "unauthorized" },
    );
    await expectJsonError(await callApi(draftPath(f.draftId, "/deck")), 401, {
      error: "unauthorized",
    });
    expect(await draftDeckCounts(f.draftId)).toEqual({ cards: 0, decks: 0 });
  });

  it("a full 100-card main is saved (largest pool, D1 parameter limit)", async () => {
    const f = await setup("big", BIG, {
      status: "done",
      cubeRows: BIG.players * BIG.packsPerPlayer * BIG.packSize,
      notFound: [],
    });
    const state = await dbState(f);
    const player = at(f.players, 1);
    const pool = enginePool(state, 1);
    expect(pool).toHaveLength(100);

    const all = await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main: pool, basics: {} }),
    );
    expect(all.deck.main).toHaveLength(100);
    expect(all.deck.side).toEqual([]);
    await expectStored(f, player, pool, pool, NO_BASICS, all.deck.updatedAt);

    const half = pool.filter((_, i) => i % 2 === 0);
    const split = await okJson<DeckBody>(
      await putDeck(player, f.draftId, { main: half, basics: { G: 17 } }),
    );
    expect(split.deck.side).toHaveLength(50);
    await expectStored(
      f,
      player,
      pool,
      half,
      { ...NO_BASICS, G: 17 },
      split.deck.updatedAt,
    );
  });
});
