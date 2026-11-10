import { packView, type DraftConfig, type PickRecord } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { TestUser } from "./helpers/auth";
import { finishFixtureMatches, matchCount } from "./helpers/match-fixture";
import {
  DUO2,
  TRI,
  at,
  call,
  cardByIdx,
  cardView,
  dbLog,
  draftPath,
  expectJsonError,
  expectOk,
  okJson,
  setupPoolDraft,
  stateOf,
  totalDecisions,
  type CardView,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";

// Acceptance tests for M10-T29: the replay scope (D-086; design: Permessi e
// sicurezza > Chi vede cosa, row «Replay»). Changes M8-T2-AC1.
//
// GET /api/drafts/:id/replay. Checks in order: 401; 404 not_found; 409
// draft_not_started (setup, lobby); 409 draft_not_done (running, everyone).
// With the draft done:
// - tournament done (every round-robin match exists and none is pending;
//   reported and not_played are both a result): 200 for every member,
//   { scope: "all", config, players, cards, steps } as in M8-T2;
// - tournament not done (also: matches not created yet):
//   - a seated caller: 200 { scope: "mine", config, players, cards, steps }
//     with players = [own entry], steps = own steps in log order (each equal
//     to the same step of the full replay), cards = exactly the cards of
//     the packs of those steps, once each;
//   - a caller without a seat (member, seatless admin): 409
//     { error: "tournament_not_done" }.
// No other seat's step, userId or username in the "mine" JSON.
//
// D1 is isolated per file (D-019).

type ReplayPlayer = {
  seatNo: number;
  userId: string;
  username: string;
  displayName: string | null;
};

type ReplayStepBody = {
  seatNo: number;
  seatPickNo: number;
  round: number;
  pickNo: number;
  packOriginSeat: number;
  pack: number[];
  taken: number[];
  pickedAt: number;
};

type ReplayBody = {
  scope: "mine" | "all";
  config: DraftConfig;
  players: ReplayPlayer[];
  cards: CardView[];
  steps: ReplayStepBody[];
};

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m10t29", tag, config, options);
}

function getReplay(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/replay"));
}

async function replayOf(
  user: TestUser,
  draftId: string,
  label: string,
): Promise<ReplayBody> {
  return okJson<ReplayBody>(await getReplay(user, draftId), label);
}

type UserRow = { username: string; display_name: string | null };

async function playerOf(f: PoolFixture, seatNo: number): Promise<ReplayPlayer> {
  const player = at(f.players, seatNo);
  const row = await env.DB.prepare(
    "SELECT username, display_name FROM users WHERE id = ?",
  )
    .bind(player.userId)
    .first<UserRow>();
  if (row === null) {
    throw new Error(`user ${player.userId} missing`);
  }
  return {
    seatNo,
    userId: player.userId,
    username: row.username,
    displayName: row.display_name,
  };
}

async function allPlayers(f: PoolFixture): Promise<ReplayPlayer[]> {
  const players: ReplayPlayer[] = [];
  for (let seatNo = 0; seatNo < f.players.length; seatNo += 1) {
    players.push(await playerOf(f, seatNo));
  }
  return players;
}

// One step per decision of the log, in picks.id order (as in M8-T2).
function expectedSteps(
  f: PoolFixture,
  log: readonly PickRecord[],
): ReplayStepBody[] {
  const n = f.config.picksPerPass;
  const steps: ReplayStepBody[] = [];
  for (let start = 0; start < log.length; start += n) {
    const block = log.slice(start, start + n);
    const first = at(block, 0);
    const view = expectOk(
      packView(stateOf(f, log.slice(0, start)), first.seatNo),
    );
    if (view.pack === null) {
      throw new Error(`seat ${String(first.seatNo)} had no pack`);
    }
    steps.push({
      seatNo: first.seatNo,
      seatPickNo: view.seatPickNo,
      round: view.pack.round,
      pickNo: view.pack.pickNo,
      packOriginSeat: view.pack.originSeat,
      pack: view.pack.cards,
      taken: [...block]
        .sort((a, b) => a.slot - b.slot)
        .map((row) => row.cardIdx),
      pickedAt: at(block, block.length - 1).createdAt,
    });
  }
  return steps;
}

const byCardIdx = (a: CardView, b: CardView) => a.cardIdx - b.cardIdx;
const bySeat = (a: ReplayPlayer, b: ReplayPlayer) => a.seatNo - b.seatNo;

function cardsOf(f: PoolFixture, steps: readonly ReplayStepBody[]): CardView[] {
  const idxs = [...new Set(steps.flatMap((step) => step.pack))];
  return idxs.map((idx) => cardView(cardByIdx(f, idx))).sort(byCardIdx);
}

// The seat's own replay, with nothing of the other seats.
async function expectMine(
  f: PoolFixture,
  seatNo: number,
  body: ReplayBody,
  label: string,
): Promise<void> {
  const all = expectedSteps(f, await dbLog(f));
  const own = all.filter((step) => step.seatNo === seatNo);
  expect(own.length, label).toBeGreaterThan(0);

  expect(body.scope, label).toBe("mine");
  expect(body.config, label).toStrictEqual(f.config);
  expect(body.players, label).toStrictEqual([await playerOf(f, seatNo)]);
  expect(body.steps, label).toStrictEqual(own);
  expect([...body.cards].sort(byCardIdx), label).toStrictEqual(cardsOf(f, own));

  // No step of another seat; the cards the seat never saw stay out.
  expect(
    body.steps.every((step) => step.seatNo === seatNo),
    label,
  ).toBe(true);
  expect(body.cards.length, label).toBeLessThan(cardsOf(f, all).length);

  // No identity of another seat anywhere in the JSON.
  const json = JSON.stringify(body);
  for (const [other, player] of f.players.entries()) {
    if (other === seatNo) {
      continue;
    }
    const otherRow = await playerOf(f, other);
    expect(
      json.includes(`"${player.userId}"`),
      `${label} userId of seat ${String(other)}`,
    ).toBe(false);
    expect(
      json.includes(`"${otherRow.username}"`),
      `${label} username of seat ${String(other)}`,
    ).toBe(false);
  }
}

// The full replay of M8-T2, with scope "all".
async function expectAll(
  f: PoolFixture,
  body: ReplayBody,
  label: string,
): Promise<void> {
  const all = expectedSteps(f, await dbLog(f));
  expect(all).toHaveLength(totalDecisions(f.config));
  expect(body.scope, label).toBe("all");
  expect(body.config, label).toStrictEqual(f.config);
  expect([...body.players].sort(bySeat), label).toStrictEqual(
    await allPlayers(f),
  );
  expect(body.steps, label).toStrictEqual(all);
  expect([...body.cards].sort(byCardIdx), label).toStrictEqual(cardsOf(f, all));
}

async function expectTournamentNotDone(
  user: TestUser,
  draftId: string,
  label: string,
): Promise<void> {
  await expectJsonError(
    await getReplay(user, draftId),
    409,
    { error: "tournament_not_done" },
    label,
  );
}

describe("M10-T29 GET /api/drafts/:id/replay scope", () => {
  it("M10-T29-AC1: torneo finito = draft done e tutte le partite con un risultato; prima della fine 409 come oggi", async () => {
    // Running: 409 draft_not_done for everyone, as today.
    const running = await setup("ac1_run", TRI, { decisions: 4 });
    expect(stateOf(running, await dbLog(running)).status).toBe("running");
    for (const [label, user] of [
      ["member", running.member],
      ["playing admin", running.admin],
      ["seat 0", at(running.players, 0)],
    ] as const) {
      await expectJsonError(
        await getReplay(user, running.draftId),
        409,
        { error: "draft_not_done" },
        `running ${label}`,
      );
    }
    // Setup and lobby: draft_not_started, as today.
    for (const status of ["setup", "lobby"] as const) {
      const f = await setup(`ac1_${status}`, TRI, { status });
      await expectJsonError(
        await getReplay(f.member, f.draftId),
        409,
        { error: "draft_not_started" },
        status,
      );
    }

    // Done, matches not created yet: not finished.
    const fresh = await setup("ac1_fresh", TRI, { status: "done" });
    await expectTournamentNotDone(fresh.member, fresh.draftId, "no matches");
    await expectMine(
      fresh,
      0,
      await replayOf(at(fresh.players, 0), fresh.draftId, "no matches seat 0"),
      "no matches seat 0",
    );

    // Done, one match still pending: not finished.
    const almost = await setup("ac1_almost", TRI, { status: "done" });
    const rows = await finishFixtureMatches(almost, { leavePending: 1 });
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(1);
    await expectTournamentNotDone(almost.member, almost.draftId, "one pending");
    expect(
      (await replayOf(at(almost.players, 2), almost.draftId, "one pending"))
        .scope,
    ).toBe("mine");

    // The last result arrives: finished.
    await finishFixtureMatches(almost);
    await expectAll(
      almost,
      await replayOf(almost.member, almost.draftId, "all results"),
      "all results member",
    );

    // not_played is a result too.
    const skipped = await setup("ac1_not_played", TRI, { status: "done" });
    await finishFixtureMatches(skipped, { notPlayed: true });
    expect(await matchCount(skipped.draftId)).toBe(3);
    await expectAll(
      skipped,
      await replayOf(skipped.member, skipped.draftId, "not played"),
      "not played member",
    );
  });

  for (const [name, config] of [
    ["TRI", TRI],
    ["DUO2", DUO2],
  ] as const) {
    it(`M10-T29-AC2: a torneo non finito il giocatore riceve solo i propri pick, chi non gioca 409 tournament_not_done (${name})`, async () => {
      const f = await setup(`ac2_${name}`, config, { status: "done" });
      await finishFixtureMatches(f, { leavePending: 1 });
      expect(f.adminPlays).toBe(true);

      // Every seat, the playing admin included, gets only its own picks.
      for (let seatNo = 0; seatNo < config.players; seatNo += 1) {
        const label = `${name} seat ${String(seatNo)}`;
        await expectMine(
          f,
          seatNo,
          await replayOf(at(f.players, seatNo), f.draftId, label),
          label,
        );
      }
      expect(f.players.indexOf(f.admin)).toBe(1);

      // A member without a seat: 409.
      await expectTournamentNotDone(f.member, f.draftId, `${name} member`);
    });
  }

  it("M10-T29-AC2: l'admin senza sedia riceve 409 tournament_not_done, i giocatori i propri pick", async () => {
    const f = await setup("ac2_seatless", TRI, {
      status: "done",
      adminPlays: false,
    });
    await finishFixtureMatches(f, { leavePending: 2 });
    await expectTournamentNotDone(f.admin, f.draftId, "seatless admin");
    await expectTournamentNotDone(f.member, f.draftId, "member");
    await expectMine(
      f,
      1,
      await replayOf(at(f.players, 1), f.draftId, "seat 1"),
      "seat 1",
    );
    // A non-member still gets 404, not 409.
    await expectJsonError(await getReplay(f.outsider, f.draftId), 404, {
      error: "not_found",
    });
  });

  it("M10-T29-AC3: a torneo finito tutti i membri ricevono il replay di tutte le sedie", async () => {
    for (const adminPlays of [true, false]) {
      const f = await setup(`ac3_${String(adminPlays)}`, TRI, {
        status: "done",
        adminPlays,
      });
      await finishFixtureMatches(f);
      const reference = await replayOf(f.member, f.draftId, "member");
      await expectAll(f, reference, `member admin plays ${String(adminPlays)}`);
      for (const [label, user] of [
        ["admin", f.admin],
        ...f.players.map((p, s): [string, TestUser] => [
          `seat ${String(s)}`,
          p,
        ]),
      ] as const) {
        expect(
          await replayOf(user, f.draftId, label),
          `${label} admin plays ${String(adminPlays)}`,
        ).toStrictEqual(reference);
      }
    }
  });
});
