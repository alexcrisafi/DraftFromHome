import type { DraftConfig } from "@mtg-draft/engine";
import { describe, expect, it } from "vitest";
import { callApi, type TestUser } from "./helpers/auth";
import { ensureFixtureMatches, matchRow } from "./helpers/match-fixture";
import {
  at,
  call,
  draftPath,
  expectJsonError,
  okJson,
  setupPoolDraft,
  type PoolFixture,
} from "./helpers/pool-fixture";

// Acceptance test for M7-T3-AC3, server part: GET /api/drafts/:id/standings
// (design: Mazzi, partite e classifica > Classifica del draft; API dell'app;
// A-003, A-025, D-043).
//
// - Member only, same checks as GET /matches: 404 {error: "not_found"}; 409
//   {error: "draft_not_started"} (setup, lobby); 409 {error:
//   "draft_not_done"} (running).
// - 200 {standings: StandingRow[]}, StandingRow = {rank, userId, seatNo,
//   points, matchesWon, matchesDrawn, matchesLost, gamesWon, gamesLost,
//   gamesDrawn, gamesPlayed, gameWinRate (number | null)}: only reported
//   matches count; 3/1/0 points; order points, rate, seat; every seated
//   player listed.
//
// Results are entered through the API of M7-T2. Fixture: 4 players by seat
// p0..p3, the admin is p1; pairings R1 (p0, p3) (p1, p2), R2 (p0, p2) (p3,
// p1), R3 (p0, p1) (p2, p3). D1 is isolated per file (D-019).

/** 4 players, 1 pack of 5 cards, pick 1. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

type StandingRow = {
  rank: number;
  userId: string;
  seatNo: number;
  points: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  gamesPlayed: number;
  gameWinRate: number | null;
};

type StandingsBody = { standings: StandingRow[] };

function p(f: PoolFixture, seatNo: number): TestUser {
  return at(f.players, seatNo);
}

function getStandings(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/standings"));
}

async function matchId(
  f: PoolFixture,
  home: number,
  away: number,
): Promise<string> {
  return (await matchRow(f.draftId, p(f, home).userId, p(f, away).userId)).id;
}

async function report(
  f: PoolFixture,
  user: TestUser,
  home: number,
  away: number,
  gamesHome: number,
  gamesAway: number,
  gamesDraw: number,
): Promise<void> {
  const id = await matchId(f, home, away);
  await okJson(
    await call(user, `/api/matches/${encodeURIComponent(id)}/result`, {
      method: "POST",
      json: { gamesHome, gamesAway, gamesDraw },
    }),
    `result ${String(home)} vs ${String(away)}`,
  );
}

async function notPlayed(
  f: PoolFixture,
  user: TestUser,
  home: number,
  away: number,
): Promise<void> {
  const id = await matchId(f, home, away);
  await okJson(
    await call(user, `/api/matches/${encodeURIComponent(id)}/not-played`, {
      method: "POST",
    }),
    `not-played ${String(home)} vs ${String(away)}`,
  );
}

function emptyRow(f: PoolFixture, seatNo: number): StandingRow {
  return {
    rank: 1,
    userId: p(f, seatNo).userId,
    seatNo,
    points: 0,
    matchesWon: 0,
    matchesDrawn: 0,
    matchesLost: 0,
    gamesWon: 0,
    gamesLost: 0,
    gamesDrawn: 0,
    gamesPlayed: 0,
    gameWinRate: null,
  };
}

describe("M7-T3 standings API", () => {
  it("M7-T3-AC3: only reported matches count; pending and not_played (also after a result) do not", async () => {
    const f = await setupPoolDraft("m7t3", "ac3_mix", QUAD, {
      status: "done",
    });
    await ensureFixtureMatches(f);
    expect(f.admin.userId).toBe(p(f, 1).userId);

    // Before any result: everyone listed, all tied at rank 1, seat order.
    expect(
      await okJson<StandingsBody>(await getStandings(f.member, f.draftId)),
    ).toStrictEqual({ standings: [0, 1, 2, 3].map((s) => emptyRow(f, s)) });

    await report(f, p(f, 3), 0, 3, 2, 0, 0); // p0 wins, reported by away
    await report(f, p(f, 1), 1, 2, 0, 2, 1); // p2 wins
    await notPlayed(f, p(f, 0), 0, 2); // not played
    await report(f, p(f, 3), 3, 1, 1, 1, 1); // draw
    // (p0, p1) stays pending.
    await report(f, p(f, 2), 2, 3, 2, 0, 0); // p2 would win...
    await notPlayed(f, f.admin, 2, 3); // ...but the admin marks it not played

    const expected: StandingRow[] = [
      {
        rank: 1,
        userId: p(f, 0).userId,
        seatNo: 0,
        points: 3,
        matchesWon: 1,
        matchesDrawn: 0,
        matchesLost: 0,
        gamesWon: 2,
        gamesLost: 0,
        gamesDrawn: 0,
        gamesPlayed: 2,
        gameWinRate: 1,
      },
      {
        rank: 2,
        userId: p(f, 2).userId,
        seatNo: 2,
        points: 3,
        matchesWon: 1,
        matchesDrawn: 0,
        matchesLost: 0,
        gamesWon: 2,
        gamesLost: 0,
        gamesDrawn: 1,
        gamesPlayed: 3,
        gameWinRate: 2 / 3,
      },
      {
        rank: 3,
        userId: p(f, 3).userId,
        seatNo: 3,
        points: 1,
        matchesWon: 0,
        matchesDrawn: 1,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 3,
        gamesDrawn: 1,
        gamesPlayed: 5,
        gameWinRate: 1 / 5,
      },
      {
        rank: 4,
        userId: p(f, 1).userId,
        seatNo: 1,
        points: 1,
        matchesWon: 0,
        matchesDrawn: 1,
        matchesLost: 1,
        gamesWon: 1,
        gamesLost: 3,
        gamesDrawn: 2,
        gamesPlayed: 6,
        gameWinRate: 1 / 6,
      },
    ];
    for (const user of [f.member, p(f, 0), f.admin, p(f, 3)]) {
      expect(
        await okJson<StandingsBody>(
          await getStandings(user, f.draftId),
          user.username,
        ),
      ).toStrictEqual({ standings: expected });
    }
  });

  it("M7-T3-AC3: GET /standings answers 404 to outsiders and unknown drafts, 409 before the end of the draft", async () => {
    const done = await setupPoolDraft("m7t3", "ac3_guards_done", QUAD, {
      status: "done",
    });
    await ensureFixtureMatches(done);
    await expectJsonError(
      await getStandings(done.outsider, done.draftId),
      404,
      { error: "not_found" },
      "outsider",
    );
    await expectJsonError(
      await getStandings(done.member, crypto.randomUUID()),
      404,
      { error: "not_found" },
      "unknown draft",
    );
    const anonymous = await callApi(draftPath(done.draftId, "/standings"));
    expect(anonymous.status).toBe(401);

    const running = await setupPoolDraft("m7t3", "ac3_guards_running", QUAD, {
      status: "running",
      decisions: 3,
    });
    for (const user of [running.member, p(running, 0)]) {
      await expectJsonError(
        await getStandings(user, running.draftId),
        409,
        { error: "draft_not_done" },
        `running ${user.username}`,
      );
    }
    for (const status of ["setup", "lobby"] as const) {
      const early = await setupPoolDraft("m7t3", `ac3_guards_${status}`, QUAD, {
        status,
      });
      await expectJsonError(
        await getStandings(early.member, early.draftId),
        409,
        { error: "draft_not_started" },
        status,
      );
    }
  });
});
