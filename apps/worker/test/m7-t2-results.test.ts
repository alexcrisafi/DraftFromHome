import type { DraftConfig } from "@mtg-draft/engine";
import { describe, expect, it } from "vitest";
import { callApi, type TestUser } from "./helpers/auth";
import {
  ensureFixtureMatches,
  expectedMatchList,
  matchRow,
  matchRowById,
  viewOf,
  type MatchRow,
  type MatchView,
} from "./helpers/match-fixture";
import {
  at,
  call,
  draftPath,
  expectJsonError,
  okJson,
  setupPoolDraft,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M7-T2: match results (design: Mazzi, partite e
// classifica > Risultati; API dell'app; Permessi e sicurezza; A-002, A-003,
// A-025, D-043).
//
// - GET /api/drafts/:id/matches (member): 404 {error: "not_found"}; 409
//   {error: "draft_not_started"} (setup, lobby); 409 {error:
//   "draft_not_done"} (running); 200 {matches: MatchView[]} in round, then
//   pair order. MatchView = {id, round, homeUserId, awayUserId, status,
//   gamesHome, gamesAway, gamesDraw, reportedBy, reportedAt,
//   editedByAdminAt}.
// - POST /api/matches/:id/result, strict body {gamesHome, gamesAway,
//   gamesDraw}. Checks in order: 404 {error: "not_found"} (missing match, or
//   caller not a member of the draft's group: same answer); 403 {error:
//   "forbidden"} (neither a player of the match nor the draft admin); 400
//   {error: "invalid_request"} (bad body or invalid result). A player: the
//   first time 200 {match} (status reported, reported_by, reported_at);
//   afterwards 409 {error: "already_reported", match} with the saved result.
//   The admin (not in the match, or in it once it is no longer pending): 200
//   always, sets edited_by_admin_at, keeps reported_by and reported_at.
// - POST /api/matches/:id/not-played: same checks; a player once (status
//   not_played, games NULL), else 409 already_reported; the admin always,
//   with edited_by_admin_at.
//
// Fixture: 4 players by seat p0..p3, so the pairings are R1 (p0, p3) (p1,
// p2), R2 (p0, p2) (p3, p1), R3 (p0, p1) (p2, p3). The matches are created
// with ensureMatches (M7-T1). D1 is isolated per file (D-019).

// Slack for timestamps taken around a request.
const CLOCK_SLACK_MS = 5_000;

/** 4 players, 1 pack of 5 cards, pick 1. */
const QUAD: DraftConfig = {
  players: 4,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

type Games = { gamesHome: number; gamesAway: number; gamesDraw: number };
type MatchBody = { match: MatchView };
type ConflictBody = { error: "already_reported"; match: MatchView };
type ListBody = { matches: MatchView[] };

function games(gamesHome: number, gamesAway: number, gamesDraw: number): Games {
  return { gamesHome, gamesAway, gamesDraw };
}

// A done draft with its matches. adminPlays true: the admin is p1.
async function setupDone(
  tag: string,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  const f = await setupPoolDraft("m7t2", tag, QUAD, {
    status: "done",
    ...options,
  });
  await ensureFixtureMatches(f);
  return f;
}

function p(f: PoolFixture, seatNo: number): TestUser {
  return at(f.players, seatNo);
}

function matchPath(matchId: string, suffix: string): string {
  return `/api/matches/${encodeURIComponent(matchId)}${suffix}`;
}

function postResult(
  user: TestUser,
  matchId: string,
  body: unknown,
): Promise<Response> {
  return call(user, matchPath(matchId, "/result"), {
    method: "POST",
    json: body,
  });
}

function postNotPlayed(user: TestUser, matchId: string): Promise<Response> {
  return call(user, matchPath(matchId, "/not-played"), { method: "POST" });
}

function getMatches(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/matches"));
}

function expectRecent(
  value: number | null,
  before: number,
  after: number,
): void {
  expect(value).not.toBeNull();
  expect(value ?? 0).toBeGreaterThanOrEqual(before - CLOCK_SLACK_MS);
  expect(value ?? 0).toBeLessThanOrEqual(after + CLOCK_SLACK_MS);
}

// The match between the players at seats `home` and `away`.
function rowOf(f: PoolFixture, home: number, away: number): Promise<MatchRow> {
  return matchRow(f.draftId, p(f, home).userId, p(f, away).userId);
}

async function expectConflict(
  res: Response,
  f: PoolFixture,
  matchId: string,
  label?: string,
): Promise<void> {
  const text = await res.text();
  expect(res.status, `${label ?? ""} ${text}`).toBe(409);
  const saved = viewOf(f, await matchRowById(matchId));
  expect(JSON.parse(text) as ConflictBody, label).toStrictEqual({
    error: "already_reported",
    match: saved,
  });
}

// ---- AC1 ------------------------------------------------------------------------

describe("M7-T2 report a result", () => {
  it("M7-T2-AC1: the home player reports: 200 {match} reported, with reported_by and reported_at", async () => {
    const f = await setupDone("ac1_home", { adminPlays: false });
    const row = await rowOf(f, 0, 3);
    const before = Date.now();
    const body = await okJson<MatchBody>(
      await postResult(p(f, 0), row.id, games(2, 1, 0)),
    );
    const after = Date.now();

    expectRecent(body.match.reportedAt, before, after);
    expect(body).toStrictEqual({
      match: {
        ...viewOf(f, row),
        status: "reported",
        gamesHome: 2,
        gamesAway: 1,
        gamesDraw: 0,
        reportedBy: p(f, 0).userId,
        reportedAt: body.match.reportedAt,
        editedByAdminAt: null,
      },
    });
    expect(viewOf(f, await matchRowById(row.id))).toStrictEqual(body.match);
  });

  it("M7-T2-AC1: the away player reports: 200 {match} reported", async () => {
    const f = await setupDone("ac1_away", { adminPlays: false });
    const row = await rowOf(f, 1, 2);
    const before = Date.now();
    const body = await okJson<MatchBody>(
      await postResult(p(f, 2), row.id, games(0, 2, 1)),
    );
    const after = Date.now();

    expectRecent(body.match.reportedAt, before, after);
    expect(body).toStrictEqual({
      match: {
        ...viewOf(f, row),
        status: "reported",
        gamesHome: 0,
        gamesAway: 2,
        gamesDraw: 1,
        reportedBy: p(f, 2).userId,
        reportedAt: body.match.reportedAt,
        editedByAdminAt: null,
      },
    });
    expect(viewOf(f, await matchRowById(row.id))).toStrictEqual(body.match);
    // The other matches are untouched.
    const others = (await expectedMatchList(f)).filter((m) => m.id !== row.id);
    expect(others.every((m) => m.status === "pending")).toBe(true);
  });

  it("M7-T2-AC1: GET /matches lists every match in round, then pair order, with its result, for members, players and the admin", async () => {
    const f = await setupDone("ac1_list", { adminPlays: false });
    const pendingList = await expectedMatchList(f);
    expect(pendingList.map((m) => m.round)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(pendingList.map((m) => [m.homeUserId, m.awayUserId])).toStrictEqual([
      [p(f, 0).userId, p(f, 3).userId],
      [p(f, 1).userId, p(f, 2).userId],
      [p(f, 0).userId, p(f, 2).userId],
      [p(f, 3).userId, p(f, 1).userId],
      [p(f, 0).userId, p(f, 1).userId],
      [p(f, 2).userId, p(f, 3).userId],
    ]);
    expect(
      await okJson<ListBody>(await getMatches(f.member, f.draftId)),
    ).toStrictEqual({ matches: pendingList });

    const row = await rowOf(f, 3, 1);
    await okJson(await postResult(p(f, 1), row.id, games(1, 1, 1)));
    const list = await expectedMatchList(f);
    expect(list.find((m) => m.id === row.id)).toMatchObject({
      status: "reported",
      gamesHome: 1,
      gamesAway: 1,
      gamesDraw: 1,
      reportedBy: p(f, 1).userId,
    });
    for (const user of [f.member, p(f, 0), p(f, 1), f.admin]) {
      expect(
        await okJson<ListBody>(
          await getMatches(user, f.draftId),
          user.username,
        ),
      ).toStrictEqual({ matches: list });
    }
  });

  it("M7-T2-AC1: GET /matches answers 404 to outsiders and unknown drafts, 409 before the end of the draft", async () => {
    const done = await setupDone("ac1_guards_done");
    await expectJsonError(
      await getMatches(done.outsider, done.draftId),
      404,
      { error: "not_found" },
      "outsider",
    );
    await expectJsonError(
      await getMatches(done.member, crypto.randomUUID()),
      404,
      { error: "not_found" },
      "unknown draft",
    );
    const anonymous = await callApi(draftPath(done.draftId, "/matches"));
    expect(anonymous.status).toBe(401);

    const running = await setupPoolDraft("m7t2", "ac1_guards_running", QUAD, {
      status: "running",
      decisions: 3,
    });
    for (const user of [running.member, p(running, 0)]) {
      await expectJsonError(
        await getMatches(user, running.draftId),
        409,
        { error: "draft_not_done" },
        `running ${user.username}`,
      );
    }
    for (const status of ["setup", "lobby"] as const) {
      const early = await setupPoolDraft("m7t2", `ac1_guards_${status}`, QUAD, {
        status,
      });
      await expectJsonError(
        await getMatches(early.member, early.draftId),
        409,
        { error: "draft_not_started" },
        status,
      );
    }
  });
});

// ---- AC2 ------------------------------------------------------------------------

describe("M7-T2 second report", () => {
  it("M7-T2-AC2: after the first report, any player gets 409 already_reported with the saved result", async () => {
    const f = await setupDone("ac2_second", { adminPlays: false });
    const row = await rowOf(f, 0, 2);
    const first = await okJson<MatchBody>(
      await postResult(p(f, 2), row.id, games(1, 2, 0)),
    );

    await expectConflict(
      await postResult(p(f, 0), row.id, games(2, 0, 0)),
      f,
      row.id,
      "opponent",
    );
    await expectConflict(
      await postResult(p(f, 2), row.id, games(0, 2, 0)),
      f,
      row.id,
      "same reporter",
    );
    await expectConflict(
      await postNotPlayed(p(f, 0), row.id),
      f,
      row.id,
      "not played after a result",
    );
    expect(viewOf(f, await matchRowById(row.id))).toStrictEqual(first.match);
  });

  it("M7-T2-AC2: two reports sent together: the first wins, the other gets 409 with it (A-002)", async () => {
    const f = await setupDone("ac2_parallel", { adminPlays: false });
    const row = await rowOf(f, 2, 3);
    const responses = await Promise.all([
      postResult(p(f, 2), row.id, games(2, 0, 0)),
      postResult(p(f, 3), row.id, games(0, 2, 0)),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = responses.find((r) => r.status === 200);
    const loser = responses.find((r) => r.status === 409);
    if (winner === undefined || loser === undefined) {
      throw new Error("expected one 200 and one 409");
    }
    const saved = viewOf(f, await matchRowById(row.id));
    expect(((await winner.json()) as MatchBody).match).toStrictEqual(saved);
    expect((await loser.json()) as ConflictBody).toStrictEqual({
      error: "already_reported",
      match: saved,
    });
    expect([p(f, 2).userId, p(f, 3).userId]).toContain(saved.reportedBy);
  });
});

// ---- AC3 ------------------------------------------------------------------------

describe("M7-T2 who can report", () => {
  it("M7-T2-AC3: a draft player not in the match, and a member without a seat, get 403 forbidden and change nothing", async () => {
    const f = await setupDone("ac3_forbidden", { adminPlays: false });
    const row = await rowOf(f, 0, 3);
    for (const user of [p(f, 1), p(f, 2), f.member]) {
      await expectJsonError(
        await postResult(user, row.id, games(2, 0, 0)),
        403,
        { error: "forbidden" },
        `result ${user.username}`,
      );
      await expectJsonError(
        await postNotPlayed(user, row.id),
        403,
        { error: "forbidden" },
        `not-played ${user.username}`,
      );
      // 403 comes before the body check.
      await expectJsonError(
        await postResult(user, row.id, { gamesHome: -1 }),
        403,
        { error: "forbidden" },
        `invalid body ${user.username}`,
      );
    }
    expect(await matchRowById(row.id)).toStrictEqual(row);
  });

  it("M7-T2-AC3: outsiders and unknown matches get the same 404 not_found; no session gets 401", async () => {
    const f = await setupDone("ac3_outsider", { adminPlays: false });
    const row = await rowOf(f, 1, 2);
    const unknown = crypto.randomUUID();
    const cases: [string, TestUser, string][] = [
      ["outsider", f.outsider, row.id],
      ["unknown match, member", f.member, unknown],
      ["unknown match, player", p(f, 1), unknown],
      ["unknown match, admin", f.admin, unknown],
    ];
    for (const [label, user, matchId] of cases) {
      await expectJsonError(
        await postResult(user, matchId, games(2, 0, 0)),
        404,
        { error: "not_found" },
        `result ${label}`,
      );
      await expectJsonError(
        await postNotPlayed(user, matchId),
        404,
        { error: "not_found" },
        `not-played ${label}`,
      );
      // 404 comes before the body check.
      await expectJsonError(
        await postResult(user, matchId, "nope"),
        404,
        { error: "not_found" },
        `invalid body ${label}`,
      );
    }
    for (const suffix of ["/result", "/not-played"]) {
      const res = await callApi(matchPath(row.id, suffix), {
        method: "POST",
        json: games(2, 0, 0),
      });
      expect(res.status, suffix).toBe(401);
    }
    expect(await matchRowById(row.id)).toStrictEqual(row);
  });
});

// ---- AC4 ------------------------------------------------------------------------

describe("M7-T2 admin changes", () => {
  it("M7-T2-AC4: the admin changes a reported result: new result and edited_by_admin_at, reporter kept", async () => {
    const f = await setupDone("ac4_change", { adminPlays: false });
    const row = await rowOf(f, 0, 1);
    const reported = await okJson<MatchBody>(
      await postResult(p(f, 1), row.id, games(2, 1, 0)),
    );

    const before = Date.now();
    const changed = await okJson<MatchBody>(
      await postResult(f.admin, row.id, games(1, 2, 0)),
      "admin change",
    );
    const after = Date.now();
    expectRecent(changed.match.editedByAdminAt, before, after);
    expect(changed).toStrictEqual({
      match: {
        ...reported.match,
        gamesHome: 1,
        gamesAway: 2,
        gamesDraw: 0,
        editedByAdminAt: changed.match.editedByAdminAt,
      },
    });
    expect(viewOf(f, await matchRowById(row.id))).toStrictEqual(changed.match);

    // Again: the admin can always change it; players still get 409.
    const again = await okJson<MatchBody>(
      await postResult(f.admin, row.id, games(1, 1, 1)),
      "second admin change",
    );
    expect(again.match).toMatchObject({
      status: "reported",
      gamesHome: 1,
      gamesAway: 1,
      gamesDraw: 1,
      reportedBy: p(f, 1).userId,
      reportedAt: reported.match.reportedAt,
    });
    expect(again.match.editedByAdminAt ?? 0).toBeGreaterThanOrEqual(
      changed.match.editedByAdminAt ?? 0,
    );
    await expectConflict(
      await postResult(p(f, 0), row.id, games(2, 0, 0)),
      f,
      row.id,
      "player after admin change",
    );
  });

  it("M7-T2-AC4: the admin reports a pending match and turns a not-played match into a result", async () => {
    const f = await setupDone("ac4_pending", { adminPlays: false });
    const pendingRow = await rowOf(f, 3, 1);
    const before = Date.now();
    const body = await okJson<MatchBody>(
      await postResult(f.admin, pendingRow.id, games(0, 2, 0)),
    );
    const after = Date.now();
    expect(body.match).toMatchObject({
      id: pendingRow.id,
      homeUserId: p(f, 3).userId,
      awayUserId: p(f, 1).userId,
      status: "reported",
      gamesHome: 0,
      gamesAway: 2,
      gamesDraw: 0,
    });
    expectRecent(body.match.editedByAdminAt, before, after);
    expect(viewOf(f, await matchRowById(pendingRow.id))).toStrictEqual(
      body.match,
    );
    await expectConflict(
      await postResult(p(f, 3), pendingRow.id, games(2, 0, 0)),
      f,
      pendingRow.id,
      "player after admin report",
    );

    const skipped = await rowOf(f, 2, 3);
    await okJson(await postNotPlayed(p(f, 2), skipped.id));
    const revived = await okJson<MatchBody>(
      await postResult(f.admin, skipped.id, games(2, 1, 0)),
    );
    expect(revived.match).toMatchObject({
      status: "reported",
      gamesHome: 2,
      gamesAway: 1,
      gamesDraw: 0,
    });
    expect(revived.match.editedByAdminAt).not.toBeNull();
  });

  it("M7-T2-AC4: a playing admin reports once as a player in a pending match, then changes it as admin; other matches always", async () => {
    // adminPlays true: the admin is p1.
    const f = await setupDone("ac4_playing");
    expect(f.admin.userId).toBe(p(f, 1).userId);
    const own = await rowOf(f, 1, 2);

    const before = Date.now();
    const first = await okJson<MatchBody>(
      await postResult(f.admin, own.id, games(2, 0, 0)),
    );
    const after = Date.now();
    expectRecent(first.match.reportedAt, before, after);
    expect(first.match).toMatchObject({
      status: "reported",
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
      reportedBy: f.admin.userId,
      editedByAdminAt: null,
    });
    await expectConflict(
      await postResult(p(f, 2), own.id, games(0, 2, 0)),
      f,
      own.id,
      "opponent of the admin",
    );

    const changed = await okJson<MatchBody>(
      await postResult(f.admin, own.id, games(2, 1, 0)),
    );
    expect(changed.match).toMatchObject({
      status: "reported",
      gamesHome: 2,
      gamesAway: 1,
      gamesDraw: 0,
      reportedBy: f.admin.userId,
      reportedAt: first.match.reportedAt,
    });
    expect(changed.match.editedByAdminAt).not.toBeNull();

    // A match without the admin: the admin path.
    const other = await rowOf(f, 0, 3);
    const otherBody = await okJson<MatchBody>(
      await postResult(f.admin, other.id, games(1, 0, 0)),
    );
    expect(otherBody.match).toMatchObject({
      status: "reported",
      gamesHome: 1,
      gamesAway: 0,
      gamesDraw: 0,
    });
    expect(otherBody.match.editedByAdminAt).not.toBeNull();
  });
});

// ---- AC5 ------------------------------------------------------------------------

describe("M7-T2 not played", () => {
  it("M7-T2-AC5: a player marks the match not played: status not_played, no games; later reports get 409", async () => {
    const f = await setupDone("ac5_player", { adminPlays: false });
    const row = await rowOf(f, 0, 2);
    const body = await okJson<MatchBody>(await postNotPlayed(p(f, 0), row.id));
    expect(body.match).toMatchObject({
      id: row.id,
      round: viewOf(f, row).round,
      homeUserId: p(f, 0).userId,
      awayUserId: p(f, 2).userId,
      status: "not_played",
      gamesHome: null,
      gamesAway: null,
      gamesDraw: null,
      editedByAdminAt: null,
    });
    const stored = await matchRowById(row.id);
    expect(viewOf(f, stored)).toStrictEqual(body.match);

    await expectConflict(
      await postNotPlayed(p(f, 2), row.id),
      f,
      row.id,
      "opponent not-played",
    );
    await expectConflict(
      await postResult(p(f, 2), row.id, games(2, 0, 0)),
      f,
      row.id,
      "result after not-played",
    );
    expect(await matchRowById(row.id)).toStrictEqual(stored);
  });

  it("M7-T2-AC5: the admin marks a reported or a pending match not played, with edited_by_admin_at", async () => {
    const f = await setupDone("ac5_admin", { adminPlays: false });
    const row = await rowOf(f, 1, 2);
    await okJson(await postResult(p(f, 1), row.id, games(2, 0, 1)));

    const before = Date.now();
    const body = await okJson<MatchBody>(await postNotPlayed(f.admin, row.id));
    const after = Date.now();
    expect(body.match).toMatchObject({
      id: row.id,
      status: "not_played",
      gamesHome: null,
      gamesAway: null,
      gamesDraw: null,
    });
    expectRecent(body.match.editedByAdminAt, before, after);
    expect(viewOf(f, await matchRowById(row.id))).toStrictEqual(body.match);

    const pendingRow = await rowOf(f, 0, 1);
    const pendingBody = await okJson<MatchBody>(
      await postNotPlayed(f.admin, pendingRow.id),
    );
    expect(pendingBody.match).toMatchObject({
      status: "not_played",
      gamesHome: null,
      gamesAway: null,
      gamesDraw: null,
    });
    expect(pendingBody.match.editedByAdminAt).not.toBeNull();
    // Again: the admin always can.
    expect((await postNotPlayed(f.admin, pendingRow.id)).status).toBe(200);
  });
});

// ---- AC6 ------------------------------------------------------------------------

const INVALID_BODIES: [string, unknown][] = [
  ["negative games", games(-1, 2, 0)],
  ["3 wins in a best of 3", games(3, 0, 0)],
  ["both 2", games(2, 2, 0)],
  ["4 games", games(2, 1, 1)],
  ["4 draws", games(0, 0, 4)],
  ["no games", games(0, 0, 0)],
  ["fraction", games(1.5, 0, 0)],
  ["string number", { gamesHome: "2", gamesAway: 0, gamesDraw: 0 }],
  ["null games", { gamesHome: null, gamesAway: null, gamesDraw: null }],
  ["missing draw", { gamesHome: 2, gamesAway: 0 }],
  ["unknown key", { ...games(2, 0, 0), reportedBy: "someone" }],
  ["array", [2, 0, 0]],
  ["empty object", {}],
];

describe("M7-T2 invalid results", () => {
  it("M7-T2-AC6: an invalid result from a player or the admin gets 400 invalid_request and changes nothing", async () => {
    const f = await setupDone("ac6_invalid", { adminPlays: false });
    const row = await rowOf(f, 0, 3);
    for (const [label, body] of INVALID_BODIES) {
      for (const user of [p(f, 0), f.admin]) {
        await expectJsonError(
          await postResult(user, row.id, body),
          400,
          { error: "invalid_request" },
          `${label} by ${user.username}`,
        );
      }
    }
    for (const user of [p(f, 3), f.admin]) {
      const res = await call(user, matchPath(row.id, "/result"), {
        method: "POST",
        rawBody: "{not json",
      });
      await expectJsonError(
        res,
        400,
        { error: "invalid_request" },
        `malformed JSON by ${user.username}`,
      );
    }
    expect(await matchRowById(row.id)).toStrictEqual(row);

    // The match is still open to a valid report.
    const ok = await okJson<MatchBody>(
      await postResult(p(f, 3), row.id, games(0, 0, 3)),
    );
    expect(ok.match).toMatchObject({
      status: "reported",
      gamesHome: 0,
      gamesAway: 0,
      gamesDraw: 3,
    });
  });

  it("M7-T2-AC6: an invalid change by the admin keeps the reported result", async () => {
    const f = await setupDone("ac6_admin", { adminPlays: false });
    const row = await rowOf(f, 2, 3);
    await okJson(await postResult(p(f, 2), row.id, games(2, 0, 0)));
    const saved = await matchRowById(row.id);
    await expectJsonError(
      await postResult(f.admin, row.id, games(2, 2, 0)),
      400,
      { error: "invalid_request" },
    );
    expect(await matchRowById(row.id)).toStrictEqual(saved);
  });
});
