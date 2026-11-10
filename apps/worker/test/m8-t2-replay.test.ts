import { packView, type DraftConfig, type PickRecord } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callApi, type TestUser } from "./helpers/auth";
import { finishFixtureMatches } from "./helpers/match-fixture";
import {
  DUO2,
  TRI,
  at,
  call,
  cardByIdx,
  cardView,
  dbLog,
  draftPath,
  enginePool,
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

// Acceptance tests for M8-T2: the replay of a done draft (design:
// Statistiche > replay; Permessi e sicurezza > Chi vede cosa; D-030, D-042,
// D-046, A-034).
//
// GET /api/drafts/:id/replay (group member). Checks in order: 401; 404
// {error: "not_found"} (non-member, missing draft); 409 {error:
// "draft_not_started"} (setup, lobby: the existing guard); 409 {error:
// "draft_not_done"} (running). When done, 200 for every member, seated or
// not, admin or not (A-034: every seat is visible to every member):
//   { config: DraftConfig,
//     players: { seatNo, userId, username, displayName }[],
//     cards: CardView[],   // every card appearing in any step, once
//     steps: { seatNo, seatPickNo, round, pickNo, packOriginSeat,
//              pack: number[],    // cards seen before the decision
//              taken: number[],   // slot order
//              pickedAt: number }[] }   // log order (picks.id)
//
// D-086 (M10-T29): the replay of every seat comes once the tournament is
// done (every match has a result); the done drafts below get all results
// first (finishFixtureMatches). The partial replay is in m10-t29.
//
// Expected steps come from the pick log in D1 and the existing engine
// functions: for each decision, `packView` of its seat on `replay` of the
// rows before it. D1 is isolated per file (D-019).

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
  config: DraftConfig;
  players: ReplayPlayer[];
  cards: CardView[];
  steps: ReplayStepBody[];
};

type PoolsBody = {
  players: { seatNo: number; userId: string; cards: CardView[] }[];
};

function setup(
  tag: string,
  config: DraftConfig,
  options: PoolSetupOptions = {},
): Promise<PoolFixture> {
  return setupPoolDraft("m8t2", tag, config, options);
}

function getReplay(user: TestUser, draftId: string): Promise<Response> {
  return call(user, draftPath(draftId, "/replay"));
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

async function expectedPlayers(f: PoolFixture): Promise<ReplayPlayer[]> {
  const players: ReplayPlayer[] = [];
  for (const [seatNo, player] of f.players.entries()) {
    const user = await userRow(player.userId);
    players.push({
      seatNo,
      userId: player.userId,
      username: user.username,
      displayName: user.display_name,
    });
  }
  return players;
}

// One step per decision of the log, in picks.id order.
function expectedSteps(
  f: PoolFixture,
  log: readonly PickRecord[],
): ReplayStepBody[] {
  const n = f.config.picksPerPass;
  const steps: ReplayStepBody[] = [];
  for (let start = 0; start < log.length; start += n) {
    const block = log.slice(start, start + n);
    const first = at(block, 0);
    const before = stateOf(f, log.slice(0, start));
    const view = expectOk(packView(before, first.seatNo));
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

describe("M8-T2 GET /api/drafts/:id/replay", () => {
  it("M8-T2-AC1: /replay solo con il draft in done, altrimenti 409", async () => {
    // Running: 409 draft_not_done for every member, before and after picks.
    for (const decisions of [0, 5]) {
      for (const adminPlays of [true, false]) {
        const f = await setup(
          `ac1_run_${String(decisions)}_${String(adminPlays)}`,
          TRI,
          { decisions, adminPlays },
        );
        expect(stateOf(f, await dbLog(f)).status).toBe("running");
        const callers: [string, TestUser][] = [
          ["admin", f.admin],
          ["member", f.member],
          ...f.players.map((p, s): [string, TestUser] => [
            `seat ${String(s)}`,
            p,
          ]),
        ];
        for (const [label, user] of callers) {
          await expectJsonError(
            await getReplay(user, f.draftId),
            409,
            { error: "draft_not_done" },
            `running ${String(decisions)} admin plays ${String(adminPlays)} ${label}`,
          );
        }
      }
    }

    // Last decision missing: still running, still 409.
    const almost = await setup("ac1_almost", DUO2, {
      decisions: totalDecisions(DUO2) - 1,
    });
    expect(stateOf(almost, await dbLog(almost)).status).toBe("running");
    await expectJsonError(
      await getReplay(almost.member, almost.draftId),
      409,
      { error: "draft_not_done" },
      "one decision left",
    );

    // Setup and lobby: the existing guard answers draft_not_started.
    for (const status of ["setup", "lobby"] as const) {
      const f = await setup(`ac1_${status}`, TRI, { status });
      for (const user of [f.admin, f.member]) {
        await expectJsonError(
          await getReplay(user, f.draftId),
          409,
          { error: "draft_not_started" },
          `${status} ${user.username}`,
        );
      }
    }

    // Done (and the tournament done, D-086): 200 for a member without a
    // seat, the playing admin, a player.
    const done = await setup("ac1_done", TRI, { status: "done" });
    await finishFixtureMatches(done);
    expect(done.adminPlays).toBe(true);
    const notAdmin = done.players.find((p) => p.userId !== done.admin.userId);
    if (notAdmin === undefined) {
      throw new Error("no player besides the admin");
    }
    for (const [label, user] of [
      ["member", done.member],
      ["playing admin", done.admin],
      ["player", notAdmin],
    ] as const) {
      expect((await getReplay(user, done.draftId)).status, label).toBe(200);
    }

    // Done with an admin without a seat: 200 for that admin too.
    const seatless = await setup("ac1_done_seatless", TRI, {
      status: "done",
      adminPlays: false,
    });
    await finishFixtureMatches(seatless);
    expect((await getReplay(seatless.admin, seatless.draftId)).status).toBe(
      200,
    );
  });

  for (const [name, config] of [
    ["TRI", TRI],
    ["DUO2", DUO2],
  ] as const) {
    it(`M8-T2-AC2: il replay ricostruisce ogni pick in ordine e coincide con lo stato finale (${name})`, async () => {
      const f = await setup(`ac2_${name}`, config, { status: "done" });
      await finishFixtureMatches(f);
      const log = await dbLog(f);
      const final = stateOf(f, log);
      expect(final.status).toBe("done");

      const body = await okJson<ReplayBody>(
        await getReplay(f.member, f.draftId),
        name,
      );

      // Config and players.
      expect(body.config).toStrictEqual(config);
      expect([...body.players].sort(bySeat)).toStrictEqual(
        await expectedPlayers(f),
      );

      // One step per decision, in picks.id order, with the pack seen before
      // the decision and the cards taken in slot order.
      const steps = expectedSteps(f, log);
      expect(steps).toHaveLength(totalDecisions(config));
      expect(body.steps).toHaveLength(totalDecisions(config));
      expect(body.steps).toStrictEqual(steps);

      // Concatenated `taken` of each seat = engine pool = /pools.
      const pools = await okJson<PoolsBody>(
        await call(f.admin, draftPath(f.draftId, "/pools")),
        "/pools",
      );
      for (let seatNo = 0; seatNo < config.players; seatNo += 1) {
        const taken = body.steps
          .filter((step) => step.seatNo === seatNo)
          .flatMap((step) => step.taken);
        expect(taken, `seat ${String(seatNo)}`).toEqual(
          enginePool(final, seatNo),
        );
        const seatPool = pools.players.find((p) => p.seatNo === seatNo);
        expect(
          seatPool?.cards.map((card) => card.cardIdx),
          `seat ${String(seatNo)} /pools`,
        ).toEqual(taken);
      }
      const allTaken = body.steps.flatMap((step) => step.taken);
      expect(new Set(allTaken).size).toBe(allTaken.length);

      // Every card appearing in any step, once, with its cube data.
      const seen = [...new Set(body.steps.flatMap((step) => step.pack))];
      expect([...body.cards].sort(byCardIdx)).toStrictEqual(
        seen.map((cardIdx) => cardView(cardByIdx(f, cardIdx))).sort(byCardIdx),
      );
      expect(body.cards).toHaveLength(
        config.players * config.packsPerPlayer * config.packSize,
      );

      // A-034: the playing admin and a player get the same replay.
      for (const user of [f.admin, at(f.players, 0)]) {
        const other = await okJson<ReplayBody>(
          await getReplay(user, f.draftId),
          user.username,
        );
        expect(other).toStrictEqual(body);
      }
    });
  }

  it("/replay answers 404 not_found to a non-member and for a missing draft, 401 without a session", async () => {
    const f = await setup("guards", TRI, { status: "done" });
    await expectJsonError(await getReplay(f.outsider, f.draftId), 404, {
      error: "not_found",
    });
    await expectJsonError(await getReplay(f.member, crypto.randomUUID()), 404, {
      error: "not_found",
    });
    await expectJsonError(await callApi(draftPath(f.draftId, "/replay")), 401, {
      error: "unauthorized",
    });
    // A non-member of a running draft also gets 404, not 409.
    const running = await setup("guards_run", TRI, { decisions: 2 });
    await expectJsonError(
      await getReplay(running.outsider, running.draftId),
      404,
      { error: "not_found" },
    );
  });
});
