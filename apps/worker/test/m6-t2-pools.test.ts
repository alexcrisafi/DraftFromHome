import type { DraftConfig, DraftState } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callApi, type TestUser } from "./helpers/auth";
import {
  BIG,
  TRI,
  at,
  call,
  dbState,
  draftPath,
  expectJsonError,
  expectedPoolCards,
  okJson,
  setupPoolDraft,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M6-T2: the lists for the admin (design: Permessi e
// sicurezza > Chi vede cosa; A-020, D-042).
//
// - GET /api/drafts/:id/pools (draft admin): 200 {players: [{userId,
//   username, displayName, seatNo, cards: CardView[]}]}, sorted by seat,
//   cards in pick order = engine pool(state, seat) mapped to cube_cards.
// - Checks in order: 401; 404 {error: "not_found"} (non-member, missing
//   draft); 409 {error: "draft_not_started"} (setup, lobby); 403 {error:
//   "forbidden"} when the caller is not the draft admin; 403 forbidden when
//   the admin plays (has a seat) and the draft is not done.
//
// The seeded drafts set admin_plays from the seats (seedDraft), so «plays»
// and admin_plays always agree. D1 is isolated per file (D-019).

type PoolsPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  seatNo: number;
  cards: CardView[];
};

type PoolsBody = { players: PoolsPlayer[] };

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m6t2", tag, config, options);
}

function getPools(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/pools"));
}

type UserRow = { username: string; display_name: string | null };

async function userRow(userId: string): Promise<UserRow> {
  const row = await env.DB.prepare(
    "SELECT username, display_name FROM users WHERE id = ?",
  )
    .bind(userId)
    .first<UserRow>();
  if (row === null) {
    throw new Error(`user ${userId} missing`);
  }
  return row;
}

// What /pools must answer: every seat, by seat number, with its engine pool.
async function expectedPools(
  f: PoolFixture,
  state: DraftState,
): Promise<PoolsBody> {
  const players: PoolsPlayer[] = [];
  for (const [seatNo, player] of f.players.entries()) {
    const user = await userRow(player.userId);
    players.push({
      userId: player.userId,
      username: user.username,
      displayName: user.display_name,
      seatNo,
      cards: expectedPoolCards(f, state, seatNo),
    });
  }
  return { players };
}

describe("M6-T2 GET /api/drafts/:id/pools", () => {
  it("M6-T2-AC1: an admin with a seat gets 403 forbidden while the draft runs", async () => {
    for (const decisions of [0, 7]) {
      const f = await setup(`ac1_${String(decisions)}`, TRI, { decisions });
      expect(f.adminPlays).toBe(true);
      expect(f.players.map((p) => p.userId)).toContain(f.admin.userId);
      expect((await dbState(f)).status).toBe("running");
      await expectJsonError(
        await getPools(f.admin, f.draftId),
        403,
        { error: "forbidden" },
        `${String(decisions)} decisions`,
      );
    }
  });

  it("M6-T2-AC2: an admin with a seat gets 200 with every player's pool once the draft is done", async () => {
    const f = await setup("ac2_done", TRI, { status: "done" });
    expect(f.adminPlays).toBe(true);
    const state = await dbState(f);
    expect(state.status).toBe("done");

    const body = await okJson<PoolsBody>(await getPools(f.admin, f.draftId));
    expect(body).toStrictEqual(await expectedPools(f, state));

    // Spot checks independent of the helper: sorted by seat, full pools,
    // every drafted card exactly once.
    expect(body.players.map((p) => p.seatNo)).toEqual([0, 1, 2]);
    expect(body.players.map((p) => p.userId)).toEqual(
      f.players.map((p) => p.userId),
    );
    for (const player of body.players) {
      expect(player.cards).toHaveLength(TRI.packsPerPlayer * TRI.packSize);
    }
    const all = body.players.flatMap((p) => p.cards.map((c) => c.cardIdx));
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(TRI.players * TRI.packsPerPlayer * TRI.packSize);
  });

  it("M6-T2-AC3: an admin without a seat gets 200 with the partial pools while the draft runs", async () => {
    const decisions = 8;
    const f = await setup("ac3_running", TRI, {
      adminPlays: false,
      decisions,
    });
    expect(f.adminPlays).toBe(false);
    expect(f.players.map((p) => p.userId)).not.toContain(f.admin.userId);
    const state = await dbState(f);
    expect(state.status).toBe("running");

    const body = await okJson<PoolsBody>(await getPools(f.admin, f.draftId));
    expect(body).toStrictEqual(await expectedPools(f, state));
    // Partial: one card per decision of pick 1.
    expect(body.players.flatMap((p) => p.cards)).toHaveLength(decisions);
    // Only seated players are listed, never the admin.
    expect(body.players.map((p) => p.userId)).not.toContain(f.admin.userId);
  });

  it("M6-T2-AC3: an admin without a seat gets 200 before the first pick and after the end", async () => {
    const start = await setup("ac3_start", TRI, {
      adminPlays: false,
      decisions: 0,
    });
    const startBody = await okJson<PoolsBody>(
      await getPools(start.admin, start.draftId),
    );
    expect(startBody).toStrictEqual(
      await expectedPools(start, await dbState(start)),
    );
    for (const player of startBody.players) {
      expect(player.cards).toEqual([]);
    }

    const done = await setup("ac3_done", TRI, {
      adminPlays: false,
      status: "done",
    });
    const doneBody = await okJson<PoolsBody>(
      await getPools(done.admin, done.draftId),
    );
    expect(doneBody).toStrictEqual(
      await expectedPools(done, await dbState(done)),
    );
  });

  it("M6-T2-AC4: a player who is not the admin gets 403 forbidden while the draft runs and when it is done", async () => {
    for (const status of ["running", "done"] as const) {
      // Admin without a seat, so /pools would be open to the admin: the 403
      // comes from the caller not being the admin.
      const f = await setup(`ac4_${status}`, TRI, {
        status,
        adminPlays: false,
        decisions: status === "running" ? 5 : undefined,
      });
      for (const [seatNo, player] of f.players.entries()) {
        await expectJsonError(
          await getPools(player, f.draftId),
          403,
          { error: "forbidden" },
          `${status} seat ${String(seatNo)}`,
        );
      }
      // A member without a seat is not the admin either.
      await expectJsonError(
        await getPools(f.member, f.draftId),
        403,
        { error: "forbidden" },
        `${status} member`,
      );
      // The admin of the same draft is let through.
      expect((await getPools(f.admin, f.draftId)).status).toBe(200);
    }
  });

  it("M6-T2-AC4: with a playing admin, the other players get 403 forbidden in a done draft", async () => {
    const f = await setup("ac4_playing_done", TRI, { status: "done" });
    for (const player of f.players) {
      if (player.userId === f.admin.userId) {
        continue;
      }
      await expectJsonError(
        await getPools(player, f.draftId),
        403,
        { error: "forbidden" },
        player.username,
      );
    }
  });

  it("/pools answers 409 draft_not_started in setup and lobby, before the admin check", async () => {
    for (const status of ["setup", "lobby"] as const) {
      for (const adminPlays of [true, false]) {
        const f = await setup(`lobby_${status}_${String(adminPlays)}`, TRI, {
          status,
          adminPlays,
        });
        for (const user of [f.admin, f.member]) {
          await expectJsonError(
            await getPools(user, f.draftId),
            409,
            { error: "draft_not_started" },
            `${status} admin plays ${String(adminPlays)} ${user.username}`,
          );
        }
      }
    }
  });

  it("/pools answers 404 not_found to a non-member and for a missing draft, 401 without a session", async () => {
    const f = await setup("guards", TRI, { adminPlays: false, decisions: 3 });
    await expectJsonError(await getPools(f.outsider, f.draftId), 404, {
      error: "not_found",
    });
    await expectJsonError(await getPools(f.admin, crypto.randomUUID()), 404, {
      error: "not_found",
    });
    await expectJsonError(await callApi(draftPath(f.draftId, "/pools")), 401, {
      error: "unauthorized",
    });
  });

  it("/pools returns two whole 100-card pools (D1 parameter limit, D-042)", async () => {
    const f = await setup("big", BIG, {
      status: "done",
      cubeRows: BIG.players * BIG.packsPerPlayer * BIG.packSize,
      notFound: [],
    });
    const state = await dbState(f);
    const body = await okJson<PoolsBody>(await getPools(f.admin, f.draftId));
    expect(body.players.map((p) => p.cards.length)).toEqual([100, 100]);
    expect(body).toStrictEqual(await expectedPools(f, state));
    expect(at(body.players, 0).seatNo).toBe(0);
  });
});
