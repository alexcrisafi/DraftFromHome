import {
  applyPick,
  type DraftConfig,
  type DraftState,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { apiRequest, callApp, type TestUser } from "./helpers/auth";
import { isMatchesInsert, isPicksInsert, spyD1 } from "./helpers/d1-spy";
import { insertPickRows } from "./helpers/draft-seed";
import {
  ensureFixtureMatches,
  expectedPairings,
  matchCount,
  readMatchRows,
  type MatchRow,
} from "./helpers/match-fixture";
import {
  TRI,
  at,
  call,
  dbLog,
  dbState,
  draftPath,
  expectOk,
  head,
  okJson,
  replayInput,
  setupPoolDraft,
  stateOf,
  totalDecisions,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance test for M7-T1-AC4: the server creates the matches once at the
// end of the draft (design: Mazzi, partite e classifica > Partite; Modello
// dati: matches; D-040, D-043).
//
// - The matches are written in the same batch as the last decision of a seat,
//   the one that makes the draft done (INSERT ... ON CONFLICT DO NOTHING
//   conditioned on the draft being done). Migration 0003 adds UNIQUE
//   (draft_id, home_user_id, away_user_id).
// - Pairings: engine roundRobin over the user ids ordered by seat; home and
//   away as given. Rows start pending, with games, reported_by, reported_at
//   and edited_by_admin_at NULL.
// - ensureMatches(db, draft, players) in src/matches/schedule.ts creates the
//   missing matches of a done draft (drafts finished before M7) and is
//   idempotent. The tests pass the Draft of findDraftForMember and the
//   DraftPlayer list of listDraftPlayers, as the API reads them.

/** 4 players, 1 pack of 5 cards, pick 1: 20 decisions, 6 matches. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

/** 5 players, 1 pack of 5 cards, pick 1: 25 decisions, 10 matches. */
const PENTA: DraftConfig = {
  players: 5,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m7t1", tag, config, options);
}

function matchesOf(n: number): number {
  return (n * (n - 1)) / 2;
}

// Seats that hold a pack.
function litSeats(state: DraftState): number[] {
  return state.seats.flatMap((seat, seatNo) =>
    seat.queue.length > 0 ? [seatNo] : [],
  );
}

// A valid pick body for the seat: the first cards of its head pack.
function pickBody(
  f: PoolFixture,
  state: DraftState,
  seatNo: number,
): { seatPickNo: number; cardIdxs: number[] } {
  return {
    seatPickNo: at(state.seats, seatNo).decisions + 1,
    cardIdxs: head(state, seatNo).slice(0, f.config.picksPerPass),
  };
}

function postPick(
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return call(user, draftPath(draftId, "/picks"), {
    method: "POST",
    json: body,
  });
}

function postPickVia(
  db: D1Database,
  user: TestUser,
  draftId: string,
  body: unknown,
): Promise<Response> {
  return callApp(
    apiRequest(draftPath(draftId, "/picks"), {
      method: "POST",
      cookie: user.cookie,
      json: body,
    }),
    {},
    { ...env, DB: db },
  );
}

async function draftStatus(draftId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status ?? "missing";
}

// The stored matches are exactly the fixture's pairings, all pending.
async function expectFreshMatches(f: PoolFixture): Promise<MatchRow[]> {
  const rows = await readMatchRows(f.draftId);
  const n = f.players.length;
  expect(rows).toHaveLength(matchesOf(n));
  const stored = rows
    .map((row) => `${row.home_user_id} > ${row.away_user_id}`)
    .sort();
  const expected = expectedPairings(f)
    .map((p) => `${p.home} > ${p.away}`)
    .sort();
  expect(stored).toEqual(expected);
  for (const row of rows) {
    expect(row).toMatchObject({
      draft_id: f.draftId,
      status: "pending",
      games_home: null,
      games_away: null,
      games_draw: null,
      reported_by: null,
      reported_at: null,
      edited_by_admin_at: null,
    });
    expect(typeof row.id).toBe("string");
    expect(row.id).not.toBe("");
  }
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  return rows;
}

describe("M7-T1 matches at the end of the draft", () => {
  it("M7-T1-AC4: the last pick creates the n(n−1)/2 round-robin matches in its batch; earlier picks create none", async () => {
    // M10-T26-AC2 (A-078): the last card of every pack is picked by the
    // server, so the last manual pick is the second to last of a pack and
    // the forced picks that follow it end the draft. 14 decisions played:
    // seats 2 and 3 still have one manual pick each.
    const total = totalDecisions(QUAD);
    const f = await setup("ac4_last", QUAD, {
      decisions: total - QUAD.players - 2,
    });
    const manualSeats = (state: DraftState): number[] =>
      litSeats(state).filter(
        (seatNo) =>
          (at(state.seats, seatNo).queue[0]?.cards.length ?? 0) >
          QUAD.picksPerPass,
      );

    // A pick that does not end the draft.
    const before = await dbState(f);
    expect(manualSeats(before), "two manual picks left").toHaveLength(2);
    const first = at(manualSeats(before), 0);
    await okJson(
      await postPick(
        at(f.players, first),
        f.draftId,
        pickBody(f, before, first),
      ),
      "second to last manual pick",
    );
    expect(await matchCount(f.draftId)).toBe(0);
    expect(await draftStatus(f.draftId)).toBe("running");

    // The last manual pick, through a D1 spy.
    const state = await dbState(f);
    const manual = manualSeats(state);
    expect(manual, "one seat holds the last manual pick").toHaveLength(1);
    const last = at(manual, 0);
    const spy = spyD1(env.DB);
    const res = await postPickVia(
      spy.db,
      at(f.players, last),
      f.draftId,
      pickBody(f, state, last),
    );
    // D-059/DEV-015 (M10-T9-AC11): the pick answer is the PickedBody; its
    // exact shape is tested in m10-t9-timer-api.test.ts.
    expect(await okJson(res, "last pick")).toMatchObject({
      pack: null,
      queued: 0,
    });
    expect(await draftStatus(f.draftId)).toBe("done");

    await expectFreshMatches(f);
    // One batch for the manual pick, then one per forced pick. Every last
    // decision of a seat carries the matches insert, which only writes when
    // its batch ends the draft (D-043): the batch of the last pick has it,
    // and expectFreshMatches checked they were written exactly once.
    const pickBatches = spy.batches.filter((sqls) => sqls.some(isPicksInsert));
    expect(
      pickBatches.length,
      "the manual pick and the forced ones",
    ).toBeGreaterThan(1);
    expect(
      at(pickBatches, pickBatches.length - 1).some(isMatchesInsert),
      "the matches are written in the batch of the last pick",
    ).toBe(true);
  });

  it("M7-T1-AC4: a repeated last pick (409) and two ensureMatches calls change nothing", async () => {
    const total = totalDecisions(QUAD);
    const f = await setup("ac4_repeat", QUAD, { decisions: total - 1 });
    const state = await dbState(f);
    const last = at(litSeats(state), 0);
    const body = pickBody(f, state, last);
    await okJson(await postPick(at(f.players, last), f.draftId, body));
    const rows = await expectFreshMatches(f);

    const again = await postPick(at(f.players, last), f.draftId, body);
    expect(again.status).toBe(409);
    expect(await readMatchRows(f.draftId)).toEqual(rows);

    await ensureFixtureMatches(f);
    await ensureFixtureMatches(f);
    expect(await readMatchRows(f.draftId)).toEqual(rows);
  });

  it("M7-T1-AC4: two parallel last picks create the matches once", async () => {
    const total = totalDecisions(TRI);
    const f = await setup("ac4_parallel", TRI, { decisions: total - 2 });
    const state = await dbState(f);
    const lit = litSeats(state);
    expect(lit, "two seats hold the two last cards").toHaveLength(2);

    const responses = await Promise.all(
      lit.map((seatNo) =>
        postPick(at(f.players, seatNo), f.draftId, pickBody(f, state, seatNo)),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(await draftStatus(f.draftId)).toBe("done");
    await expectFreshMatches(f);
  });

  it("M7-T1-AC4: when the other last pick lands right before the batch, the batch still creates the matches, once", async () => {
    const total = totalDecisions(TRI);
    const f = await setup("ac4_race", TRI, { decisions: total - 2 });
    const log = await dbLog(f);
    const state = stateOf(f, log);
    const lit = litSeats(state);
    expect(lit).toHaveLength(2);
    const [x, y] = [at(lit, 0), at(lit, 1)];

    // Y's last pick is written right before X's batch: X's handler read the
    // log without it, so only the batch can see that the draft is done.
    const yRows = expectOk(
      applyPick(
        replayInput(f, log),
        { seatNo: y, ...pickBody(f, state, y) },
        Date.now(),
      ),
    ).rows;
    let injected = false;
    const spy = spyD1(env.DB, {
      beforeBatch: async (sqls, real) => {
        if (!injected && sqls.some(isPicksInsert)) {
          injected = true;
          await insertPickRows(real, f.draftId, yRows);
        }
      },
    });
    const res = await postPickVia(
      spy.db,
      at(f.players, x),
      f.draftId,
      pickBody(f, state, x),
    );
    // D-059/DEV-015 (M10-T9-AC11): the PickedBody (see above).
    expect(await okJson(res)).toMatchObject({ pack: null, queued: 0 });
    expect(injected).toBe(true);
    expect(await draftStatus(f.draftId)).toBe("done");
    await expectFreshMatches(f);

    await ensureFixtureMatches(f);
    expect(await matchCount(f.draftId)).toBe(matchesOf(TRI.players));
  });

  it("M7-T1-AC4: a done draft without matches (finished before M7): ensureMatches creates them once, also called twice", async () => {
    const f = await setup("ac4_old", PENTA, { status: "done" });
    expect(await matchCount(f.draftId)).toBe(0);

    await ensureFixtureMatches(f);
    const rows = await expectFreshMatches(f);
    expect(rows).toHaveLength(10);

    await ensureFixtureMatches(f);
    expect(await readMatchRows(f.draftId)).toEqual(rows);
  });

  it("M7-T1-AC4: two parallel ensureMatches calls create the matches once", async () => {
    const f = await setup("ac4_old_parallel", QUAD, { status: "done" });
    expect(await matchCount(f.draftId)).toBe(0);
    await Promise.all([ensureFixtureMatches(f), ensureFixtureMatches(f)]);
    await expectFreshMatches(f);
  });

  it("M7-T1-AC4: matches has UNIQUE (draft_id, home_user_id, away_user_id)", async () => {
    const f = await setup("ac4_unique", QUAD, { status: "done" });
    await ensureFixtureMatches(f);
    const [row] = await readMatchRows(f.draftId);
    if (row === undefined) {
      throw new Error("no match");
    }
    await expect(
      env.DB.prepare(
        "INSERT INTO matches (id, draft_id, home_user_id, away_user_id) VALUES (?, ?, ?, ?)",
      )
        .bind(
          crypto.randomUUID(),
          row.draft_id,
          row.home_user_id,
          row.away_user_id,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed/);
    expect(await matchCount(f.draftId)).toBe(matchesOf(QUAD.players));
  });
});
