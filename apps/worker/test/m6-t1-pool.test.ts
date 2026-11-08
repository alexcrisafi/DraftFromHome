import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callApi, type TestUser } from "./helpers/auth";
import { readPickRows } from "./helpers/draft-seed";
import {
  BIG,
  DUO2,
  TRI,
  at,
  call,
  cardByIdx,
  cardView,
  dbState,
  draftPath,
  enginePool,
  expectJsonError,
  expectedPoolCards,
  expectedPoolText,
  head,
  okJson,
  setupPoolDraft,
  totalDecisions,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M6-T1: pool and export (design: API dell'app, /pool;
// Permessi e sicurezza > Chi vede cosa; A-006, A-024, D-042).
//
// - GET /api/drafts/:id/pool (player): 200 {cards: CardView[]}, the caller's
//   pool in pick order = engine pool(state, seat) mapped to cube_cards. While
//   the draft runs it is the partial pool.
// - GET /api/drafts/:id/pool.txt (player): 200 text/plain; charset=utf-8, one
//   line "1 <name>\n" per card in pick order; duplicate names stay separate
//   lines; an empty pool is "".
// - Errors (JSON for both): 401; 404 {error: "not_found"} for a non-member or
//   a missing draft; 409 {error: "draft_not_started"} in setup and lobby;
//   403 {error: "not_a_player"} without a seat (also the non-playing admin).
//
// Expected values come from the engine (replay + pool) on the same found
// card indices. D1 is isolated per file (D-019): every test has its own tag.

type PoolBody = { cards: CardView[] };

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m6t1", tag, config, options);
}

function getPool(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/pool"));
}

function getPoolText(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/pool.txt"));
}

async function okText(res: Response, label?: string): Promise<string> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(200);
  expect(res.headers.get("content-type")?.toLowerCase(), label).toBe(
    "text/plain; charset=utf-8",
  );
  return text;
}

describe("M6-T1 GET /api/drafts/:id/pool and /pool.txt", () => {
  it("M6-T1-AC1: in a done draft /pool gives each player exactly their own cards, in pick order, with the cube card data", async () => {
    const f = await setup("ac1_done", TRI, { status: "done" });
    const state = await dbState(f);
    expect(state.status).toBe("done");

    const pools = f.players.map((_, seatNo) => enginePool(state, seatNo));
    for (const [seatNo, player] of f.players.entries()) {
      const label = `seat ${String(seatNo)}`;
      const body = await okJson<PoolBody>(
        await getPool(player, f.draftId),
        label,
      );
      expect(body, label).toStrictEqual({
        cards: expectedPoolCards(f, state, seatNo),
      });
      // A full pool: packs × size cards.
      expect(body.cards, label).toHaveLength(TRI.packsPerPlayer * TRI.packSize);
      // No card of another seat.
      const mine = new Set(body.cards.map((card) => card.cardIdx));
      pools.forEach((other, otherSeat) => {
        if (otherSeat !== seatNo) {
          expect(
            other.filter((cardIdx) => mine.has(cardIdx)),
            `${label} vs seat ${String(otherSeat)}`,
          ).toEqual([]);
        }
      });
    }

    // Pick order is the order of the caller's rows in picks (id order).
    const rows = await readPickRows(env.DB, f.draftId);
    const seat0 = await okJson<PoolBody>(
      await getPool(at(f.players, 0), f.draftId),
    );
    expect(seat0.cards.map((card) => card.cardIdx)).toEqual(
      rows.filter((row) => row.seat_no === 0).map((row) => row.card_idx),
    );
  });

  it("M6-T1-AC1: the pool of a pick-2 draft keeps the pick order of each decision", async () => {
    const f = await setup("ac1_duo2", DUO2, { status: "done" });
    const state = await dbState(f);
    for (const [seatNo, player] of f.players.entries()) {
      const body = await okJson<PoolBody>(await getPool(player, f.draftId));
      expect(body).toStrictEqual({
        cards: expectedPoolCards(f, state, seatNo),
      });
      expect(body.cards).toHaveLength(DUO2.packsPerPlayer * DUO2.packSize);
    }
  });

  it("M6-T1-AC1: pool.txt is text/plain with one line '1 <name>' per card, in pick order", async () => {
    const f = await setup("ac1_txt", TRI, { status: "done" });
    const state = await dbState(f);
    for (const [seatNo, player] of f.players.entries()) {
      const label = `seat ${String(seatNo)}`;
      const text = await okText(await getPoolText(player, f.draftId), label);
      expect(text, label).toBe(expectedPoolText(f, state, seatNo));

      const lines = text.split("\n");
      // Every line ends with "\n": the last split item is empty.
      expect(lines.pop(), label).toBe("");
      expect(lines, label).toEqual(
        enginePool(state, seatNo).map(
          (cardIdx) => `1 ${cardByIdx(f, cardIdx).name}`,
        ),
      );
      expect(lines, label).toHaveLength(TRI.packsPerPlayer * TRI.packSize);
    }
  });

  it("M6-T1-AC1: pool.txt writes names as they are and keeps duplicate names on separate lines", async () => {
    // Three names only, with comma, apostrophe and split-card slashes: a
    // pool of 10 cards must repeat some of them.
    const names = [
      "Jace, the Quorvex Sculptor",
      "Zanthil's Pact",
      "Murk // Wyrm",
    ];
    const f = await setup("ac1_dups", TRI, {
      status: "done",
      rename: (_card, i) => at(names, i % names.length),
    });
    const state = await dbState(f);
    for (const [seatNo, player] of f.players.entries()) {
      const label = `seat ${String(seatNo)}`;
      const poolNames = enginePool(state, seatNo).map(
        (cardIdx) => cardByIdx(f, cardIdx).name,
      );
      // Precondition: the pool has duplicate names.
      expect(new Set(poolNames).size, label).toBeLessThan(poolNames.length);

      const text = await okText(await getPoolText(player, f.draftId), label);
      expect(text, label).toBe(poolNames.map((n) => `1 ${n}\n`).join(""));

      // The JSON pool keeps the duplicates too, one entry per card.
      const body = await okJson<PoolBody>(await getPool(player, f.draftId));
      expect(
        body.cards.map((card) => card.name),
        label,
      ).toEqual(poolNames);
    }
  });

  it("M6-T1-AC1: /pool and /pool.txt answer 409 draft_not_started in setup and lobby", async () => {
    for (const status of ["setup", "lobby"] as const) {
      const f = await setup(`ac1_${status}`, TRI, { status });
      const users =
        status === "lobby" ? [at(f.players, 0), f.member] : [f.admin];
      for (const user of users) {
        const label = `${status} ${user.username}`;
        await expectJsonError(
          await getPool(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${label} pool`,
        );
        await expectJsonError(
          await getPoolText(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${label} pool.txt`,
        );
      }
    }
  });

  it("M6-T1-AC1: without a seat (member, non-playing admin) /pool and /pool.txt answer 403 not_a_player", async () => {
    for (const status of ["running", "done"] as const) {
      const f = await setup(`ac1_403_${status}`, TRI, {
        status,
        adminPlays: false,
        decisions: status === "running" ? 4 : undefined,
      });
      for (const user of [f.member, f.admin]) {
        const label = `${status} ${user.username}`;
        await expectJsonError(
          await getPool(user, f.draftId),
          403,
          { error: "not_a_player" },
          `${label} pool`,
        );
        await expectJsonError(
          await getPoolText(user, f.draftId),
          403,
          { error: "not_a_player" },
          `${label} pool.txt`,
        );
      }
    }
  });

  it("M6-T1-AC1: a non-member or a missing draft gets 404 not_found; no session gets 401", async () => {
    const f = await setup("ac1_404", TRI, { status: "done" });
    for (const suffix of ["/pool", "/pool.txt"]) {
      await expectJsonError(
        await call(f.outsider, draftPath(f.draftId, suffix)),
        404,
        { error: "not_found" },
        `outsider ${suffix}`,
      );
      await expectJsonError(
        await call(at(f.players, 0), draftPath(crypto.randomUUID(), suffix)),
        404,
        { error: "not_found" },
        `missing ${suffix}`,
      );
      await expectJsonError(
        await callApi(draftPath(f.draftId, suffix)),
        401,
        { error: "unauthorized" },
        `anonymous ${suffix}`,
      );
    }
  });

  it("M6-T1-AC2: while the draft runs /pool and /pool.txt give the partial pool of the caller", async () => {
    const decisions = 7;
    const f = await setup("ac2_partial", TRI, { decisions });
    const state = await dbState(f);
    expect(state.status).toBe("running");

    let total = 0;
    for (const [seatNo, player] of f.players.entries()) {
      const label = `seat ${String(seatNo)}`;
      const expected = expectedPoolCards(f, state, seatNo);
      // k decisions of pick 1 = k cards.
      expect(expected, label).toHaveLength(
        at(state.seats, seatNo).decisions * TRI.picksPerPass,
      );
      total += expected.length;

      const body = await okJson<PoolBody>(
        await getPool(player, f.draftId),
        label,
      );
      expect(body, label).toStrictEqual({ cards: expected });

      const text = await okText(await getPoolText(player, f.draftId), label);
      expect(text, label).toBe(expectedPoolText(f, state, seatNo));
    }
    expect(total).toBe(decisions);
  });

  it("M6-T1-AC2: after POST /picks the pool grows by the picked card, at the end", async () => {
    const f = await setup("ac2_grow", TRI, { decisions: 4 });
    const before = await dbState(f);
    // A seat that holds a pack.
    const seatNo = before.seats.findIndex((seat) => seat.queue.length > 0);
    expect(seatNo).toBeGreaterThanOrEqual(0);
    const player = at(f.players, seatNo);

    const first = await okJson<PoolBody>(await getPool(player, f.draftId));
    expect(first.cards).toStrictEqual(expectedPoolCards(f, before, seatNo));

    const cardIdx = at(head(before, seatNo), 0);
    const pick = await call(player, draftPath(f.draftId, "/picks"), {
      method: "POST",
      json: {
        seatPickNo: at(before.seats, seatNo).decisions + 1,
        cardIdxs: [cardIdx],
      },
    });
    expect(pick.status, await pick.clone().text()).toBe(200);

    const after = await dbState(f);
    const second = await okJson<PoolBody>(await getPool(player, f.draftId));
    expect(second.cards).toHaveLength(first.cards.length + 1);
    expect(second.cards).toStrictEqual([
      ...first.cards,
      cardView(cardByIdx(f, cardIdx)),
    ]);
    expect(second.cards).toStrictEqual(expectedPoolCards(f, after, seatNo));

    const text = await okText(await getPoolText(player, f.draftId));
    expect(text.endsWith(`1 ${cardByIdx(f, cardIdx).name}\n`)).toBe(true);
    expect(text).toBe(expectedPoolText(f, after, seatNo));
  });

  it("M6-T1-AC2: before the first pick the pool is empty: {cards: []} and an empty pool.txt", async () => {
    const f = await setup("ac2_empty", TRI, { decisions: 0 });
    for (const player of f.players) {
      const res = await getPool(player, f.draftId);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ cards: [] });
      expect(await okText(await getPoolText(player, f.draftId))).toBe("");
    }
  });

  it("M6-T1-AC3: while the draft runs /pool gives only the caller's seat cards, also to the playing admin; never a card of another seat", async () => {
    for (const [tag, config, decisions] of [
      ["ac3_tri", TRI, 7],
      ["ac3_duo2", DUO2, 5],
    ] as const) {
      const f = await setup(tag, config, { decisions, adminPlays: true });
      const state = await dbState(f);
      expect(state.status, tag).toBe("running");
      // The admin plays, at seat 1 (setupPoolDraft).
      expect(f.adminPlays, tag).toBe(true);
      expect(at(f.players, 1).userId, tag).toBe(f.admin.userId);

      const rows = await readPickRows(env.DB, f.draftId);
      expect(rows.length, tag).toBe(decisions * config.picksPerPass);

      const seen = new Map<number, number>();
      for (const [seatNo, player] of f.players.entries()) {
        const label = `${tag} seat ${String(seatNo)}${
          player.userId === f.admin.userId ? " (admin)" : ""
        }`;
        const body = await okJson<PoolBody>(
          await getPool(player, f.draftId),
          label,
        );
        const mine = rows
          .filter((row) => row.seat_no === seatNo)
          .map((row) => row.card_idx);
        // Exactly the caller's pick rows, in pick order, with the card data.
        expect(
          body.cards.map((card) => card.cardIdx),
          label,
        ).toEqual(mine);
        expect(body.cards, label).toStrictEqual(
          mine.map((cardIdx) => cardView(cardByIdx(f, cardIdx))),
        );
        // No card picked by another seat.
        const others = new Set(
          rows
            .filter((row) => row.seat_no !== seatNo)
            .map((row) => row.card_idx),
        );
        expect(
          body.cards.filter((card) => others.has(card.cardIdx)),
          label,
        ).toEqual([]);
        for (const card of body.cards) {
          expect(
            seen.has(card.cardIdx),
            `${label} ${String(card.cardIdx)}`,
          ).toBe(false);
          seen.set(card.cardIdx, seatNo);
        }
      }
      // The pools together are every picked card, each in one pool only.
      expect(
        [...seen.keys()].sort((a, b) => a - b),
        tag,
      ).toEqual(rows.map((row) => row.card_idx).sort((a, b) => a - b));
      for (const row of rows) {
        expect(
          seen.get(row.card_idx),
          `${tag} card ${String(row.card_idx)}`,
        ).toBe(row.seat_no);
      }
    }
  });

  it("a 100-card pool (2 players × 5 packs × 20 cards) is returned whole by /pool and /pool.txt (D1 parameter limit, D-042)", async () => {
    const f = await setup("big", BIG, {
      status: "done",
      cubeRows: BIG.players * BIG.packsPerPlayer * BIG.packSize,
      notFound: [],
    });
    const state = await dbState(f);
    expect(state.status).toBe("done");
    expect(f.idxs).toHaveLength(totalDecisions(BIG));

    for (const [seatNo, player] of f.players.entries()) {
      const label = `seat ${String(seatNo)}`;
      const body = await okJson<PoolBody>(
        await getPool(player, f.draftId),
        label,
      );
      expect(body.cards, label).toHaveLength(100);
      expect(body, label).toStrictEqual({
        cards: expectedPoolCards(f, state, seatNo),
      });

      const text = await okText(await getPoolText(player, f.draftId), label);
      expect(text, label).toBe(expectedPoolText(f, state, seatNo));
      expect(text.split("\n"), label).toHaveLength(101);
    }
  });
});
