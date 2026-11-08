import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callApi, loginAs, type TestUser } from "./helpers/auth";
import { insertGroup } from "./helpers/draft-seed";
import { call, expectJsonError, okJson } from "./helpers/pool-fixture";
import {
  ASH_MIRE,
  DAWN_HERALD,
  FINISHED_A,
  FINISHED_B,
  FLAME_JAB,
  GRAVE_TYRANT,
  NAMELESS_IDOL,
  ROT_HYBRID,
  buildStatsFixture,
  cardKeyOf,
  normalizeStats,
  referenceStats,
  sortedByKey,
  statsPath,
  type ColorStats,
  type GroupStats,
  type MainCardStats,
  type PlayerStats,
  type StatsFixture,
} from "./helpers/stats-fixture";

// Acceptance tests for M8-T1: GET /api/groups/:id/stats (design:
// Statistiche, API dell'app; D-046, A-003, A-004, A-028..A-035).
//
// - Members only: 404 {error: "not_found"} for a non-member or an unknown
//   group, 401 without a session. A group without done drafts gives 200
//   with every list empty.
// - Only drafts in `done` and matches `reported` count (AC7).
// - Card key: oracle_id, or `name:<name>` without it.
// - pickOrder sorted by avgPick asc, picks desc, name, key; firstPicks by
//   count desc, name, key (pick_no = 1, every round, A-032). The other lists
//   have no fixed order: they are compared in a canonical order.
// - Deck colours: colours with >= 3 main cards, WUBRG order, "C" without
//   colours (A-030); only marked decks count (A-004).
// - Match won = more games won; a draw is not won (A-033); gameWinRate =
//   games won ÷ games played, draws included (A-003).
//
// Expected values come from a plain JS reference over the seeded rows
// (helpers/stats-fixture.ts) and from hand-written literals of the fixed
// dataset; each test first checks the literals against the reference, then
// compares the API with both. D1 is isolated per file (D-019).

let fx: StatsFixture;
let expected: GroupStats;

beforeAll(async () => {
  fx = await buildStatsFixture("main");
  expected = await referenceStats(fx.groupId);
});

async function getStats(user: TestUser, groupId: string): Promise<GroupStats> {
  return normalizeStats(
    await okJson<GroupStats>(
      await call(user, statsPath(groupId)),
      `stats as ${user.username}`,
    ),
  );
}

function playerOf(stats: GroupStats, userId: string): PlayerStats {
  const player = stats.players.find((p) => p.userId === userId);
  if (player === undefined) {
    throw new Error(`no player ${userId}`);
  }
  return player;
}

function mainCardOf(
  stats: GroupStats,
  cardKey: string,
): MainCardStats | undefined {
  return stats.mainCards.find((c) => c.cardKey === cardKey);
}

const IDOL_KEY = "name:Stats Nameless Idol";

describe("M8-T1 group statistics", () => {
  it("M8-T1-AC1: average pick position per card key over both done drafts, sorted by avgPick, picks, name", async () => {
    // Literal checks of the dataset (and of the reference).
    expect(cardKeyOf(NAMELESS_IDOL)).toBe(IDOL_KEY);
    expect(expected.pickOrder.slice(0, 3)).toStrictEqual([
      {
        cardKey: "m8t1-oracle-dawn-herald",
        name: "Stats Dawn Herald",
        avgPick: 1,
        picks: 3,
      },
      {
        cardKey: "m8t1-oracle-flame-jab",
        name: "Stats Flame Jab",
        avgPick: 1,
        picks: 2,
      },
      { cardKey: IDOL_KEY, name: "Stats Nameless Idol", avgPick: 1, picks: 2 },
    ]);
    const byKey = (key: string) =>
      expected.pickOrder.find((e) => e.cardKey === key);
    // Grave Tyrant: pick 5 in A (pick 1), pick 3 in B (pick 2).
    expect(byKey(cardKeyOf(GRAVE_TYRANT))).toStrictEqual({
      cardKey: "m8t1-oracle-grave-tyrant",
      name: "Stats Grave Tyrant",
      avgPick: 4,
      picks: 2,
    });
    // Ash Mire: pick 4 in A, pick 2 in B.
    expect(byKey(cardKeyOf(ASH_MIRE))).toStrictEqual({
      cardKey: "m8t1-oracle-ash-mire",
      name: "Stats Ash Mire",
      avgPick: 3,
      picks: 2,
    });
    expect(byKey(cardKeyOf(ROT_HYBRID))).toMatchObject({
      avgPick: 1,
      picks: 1,
    });
    // 30 picks in A + 36 in B; nothing from the running draft, the other
    // group or the cards not found.
    expect(expected.pickOrder.reduce((n, e) => n + e.picks, 0)).toBe(66);
    expect(
      expected.pickOrder.every((e) => e.avgPick >= 1 && e.avgPick <= 5),
    ).toBe(true);
    // The cube rows not found: another printing of Dawn Herald (its key
    // stays at 3 picks) and a card nobody can pick.
    const ghosts = fx.draftA.cards
      .filter((c) => c.imageUrl === null && c.name !== DAWN_HERALD.name)
      .map((c) => c.name);
    expect(ghosts).toHaveLength(1);
    expect(expected.pickOrder.some((e) => ghosts.includes(e.name))).toBe(false);

    const actual = await getStats(fx.eve, fx.groupId);
    expect(actual.pickOrder).toStrictEqual(expected.pickOrder);
  });

  it("M8-T1-AC2: cards taken most often as first pick of a pack, every round, sorted by count, name", async () => {
    expect(expected.firstPicks.slice(0, 3)).toStrictEqual([
      {
        cardKey: "m8t1-oracle-dawn-herald",
        name: "Stats Dawn Herald",
        count: 3,
      },
      { cardKey: "m8t1-oracle-flame-jab", name: "Stats Flame Jab", count: 2 },
      { cardKey: IDOL_KEY, name: "Stats Nameless Idol", count: 2 },
    ]);
    // A: 3 seats × 2 rounds; B: 3 seats × 2 rounds × 2 cards per decision.
    expect(expected.firstPicks.reduce((n, e) => n + e.count, 0)).toBe(18);
    expect(expected.firstPicks).toHaveLength(14);
    expect(expected.firstPicks.slice(3).every((e) => e.count === 1)).toBe(true);
    expect(
      expected.firstPicks.find((e) => e.cardKey === cardKeyOf(ROT_HYBRID)),
    ).toStrictEqual({
      cardKey: "m8t1-oracle-rot-hybrid",
      name: "Stats Rot Hybrid",
      count: 1,
    });
    expect(
      expected.firstPicks.some((e) => e.cardKey === cardKeyOf(GRAVE_TYRANT)),
    ).toBe(false);

    const actual = await getStats(fx.ann, fx.groupId);
    expect(actual.firstPicks).toStrictEqual(expected.firstPicks);
  });

  it("M8-T1-AC3: deck colours of every player: >= 3 main cards per colour, WUBRG order, C when colourless, only marked decks", async () => {
    const a = fx.draftA.draftId;
    const b = fx.draftB.draftId;
    const decksOf = (stats: GroupStats) =>
      Object.fromEntries(stats.players.map((p) => [p.userId, p.decks]));
    const literal = {
      // WU in A (exactly 3 W, 3 U; 3 G only in the side) and in B (4 B in
      // the side).
      [fx.ann.userId]: sortedByKey(
        [
          { draftId: a, finishedAt: FINISHED_A, colors: "WU" },
          { draftId: b, finishedAt: FINISHED_B, colors: "WU" },
        ],
        (d) => d.draftId,
      ),
      // 2 R splash and 1 G from a gold card stay under the threshold.
      [fx.bob.userId]: [{ draftId: a, finishedAt: FINISHED_A, colors: "B" }],
      // No deck in A (A-004).
      [fx.cid.userId]: [{ draftId: b, finishedAt: FINISHED_B, colors: "UBR" }],
      // Artifacts, lands and 2 G: colourless; 5 R only in the side.
      [fx.dee.userId]: [{ draftId: b, finishedAt: FINISHED_B, colors: "C" }],
    };
    expect(decksOf(expected)).toStrictEqual(literal);

    const actual = await getStats(fx.bob, fx.groupId);
    expect(decksOf(actual)).toStrictEqual(literal);
  });

  it("M8-T1-AC4: record and game win rate of every player, draws included in the games played", async () => {
    const row = (
      user: { userId: string; username: string },
      values: Omit<
        PlayerStats,
        "userId" | "username" | "displayName" | "decks"
      >,
    ) => ({
      userId: user.userId,
      username: user.username,
      displayName:
        user.username.charAt(0).toUpperCase() + user.username.slice(1),
      ...values,
    });
    const literal = sortedByKey(
      [
        // A: W vs bob 2-1, D vs cid 1-1-1; B: L vs dee 0-2, L vs cid 0-2-1.
        row(fx.ann, {
          drafts: 2,
          matchesWon: 1,
          matchesDrawn: 1,
          matchesLost: 2,
          gamesWon: 3,
          gamesLost: 6,
          gamesDrawn: 2,
          gameWinRate: 3 / 11,
        }),
        // A: L vs ann 1-2; vs cid not played.
        row(fx.bob, {
          drafts: 1,
          matchesWon: 0,
          matchesDrawn: 0,
          matchesLost: 1,
          gamesWon: 1,
          gamesLost: 2,
          gamesDrawn: 0,
          gameWinRate: 1 / 3,
        }),
        // A: D vs ann; B: W vs ann 2-0-1, vs dee pending.
        row(fx.cid, {
          drafts: 2,
          matchesWon: 1,
          matchesDrawn: 1,
          matchesLost: 0,
          gamesWon: 3,
          gamesLost: 1,
          gamesDrawn: 2,
          gameWinRate: 0.5,
        }),
        // B: W vs ann 2-0, vs cid pending.
        row(fx.dee, {
          drafts: 1,
          matchesWon: 1,
          matchesDrawn: 0,
          matchesLost: 0,
          gamesWon: 2,
          gamesLost: 0,
          gamesDrawn: 0,
          gameWinRate: 1,
        }),
      ],
      (p) => p.userId,
    );
    const withoutDecks = (stats: GroupStats) =>
      stats.players.map((p) => {
        const { decks, ...rest } = p;
        void decks;
        return rest;
      });
    expect(withoutDecks(expected)).toStrictEqual(literal);

    const actual = await getStats(fx.cid, fx.groupId);
    expect(withoutDecks(actual)).toStrictEqual(literal);
    expect(actual.players).toStrictEqual(expected.players);
  });

  it("M8-T1-AC5: win rate by exact colour combination, a draw is not a win", async () => {
    const literal: ColorStats[] = sortedByKey(
      [
        // A/ann W D, B/ann L L.
        {
          colors: "WU",
          decks: 2,
          matchesWon: 1,
          matchesDrawn: 1,
          matchesLost: 2,
          winRate: 0.25,
        },
        // A/bob L (the not_played match does not count).
        {
          colors: "B",
          decks: 1,
          matchesWon: 0,
          matchesDrawn: 0,
          matchesLost: 1,
          winRate: 0,
        },
        // B/dee W (pending vs cid).
        {
          colors: "C",
          decks: 1,
          matchesWon: 1,
          matchesDrawn: 0,
          matchesLost: 0,
          winRate: 1,
        },
        // B/cid W (pending vs dee).
        {
          colors: "UBR",
          decks: 1,
          matchesWon: 1,
          matchesDrawn: 0,
          matchesLost: 0,
          winRate: 1,
        },
      ],
      (c) => c.colors,
    );
    expect(expected.colors).toStrictEqual(literal);

    const actual = await getStats(fx.dee, fx.groupId);
    expect(actual.colors).toStrictEqual(literal);
  });

  it("M8-T1-AC6: win rate of the cards played in the main, by card key across drafts", async () => {
    // Literal checks of the dataset.
    expect(mainCardOf(expected, cardKeyOf(DAWN_HERALD))).toStrictEqual({
      cardKey: "m8t1-oracle-dawn-herald",
      name: "Stats Dawn Herald",
      decks: 2,
      matchesWon: 1,
      matchesDrawn: 1,
      matchesLost: 2,
      winRate: 0.25,
    });
    expect(mainCardOf(expected, IDOL_KEY)).toStrictEqual({
      cardKey: IDOL_KEY,
      name: "Stats Nameless Idol",
      decks: 2,
      matchesWon: 2,
      matchesDrawn: 1,
      matchesLost: 0,
      winRate: 2 / 3,
    });
    expect(mainCardOf(expected, cardKeyOf(GRAVE_TYRANT))).toStrictEqual({
      cardKey: "m8t1-oracle-grave-tyrant",
      name: "Stats Grave Tyrant",
      decks: 2,
      matchesWon: 1,
      matchesDrawn: 0,
      matchesLost: 1,
      winRate: 0.5,
    });
    expect(mainCardOf(expected, cardKeyOf(ASH_MIRE))).toStrictEqual({
      cardKey: "m8t1-oracle-ash-mire",
      name: "Stats Ash Mire",
      decks: 2,
      matchesWon: 0,
      matchesDrawn: 0,
      matchesLost: 3,
      winRate: 0,
    });
    // Only in a side and in the pool of a player without deck.
    expect(mainCardOf(expected, cardKeyOf(FLAME_JAB))).toBeUndefined();
    // 7 + 8 (A) + 7 + 8 + 10 (B) main cards, 4 keys shared by two decks.
    expect(expected.mainCards).toHaveLength(36);
    expect(expected.mainCards.reduce((n, c) => n + c.decks, 0)).toBe(40);

    const actual = await getStats(fx.ann, fx.groupId);
    expect(mainCardOf(actual, cardKeyOf(DAWN_HERALD))?.winRate).toBe(0.25);
    expect(actual.mainCards).toStrictEqual(expected.mainCards);
  });

  it("M8-T1-AC7: running and lobby drafts, other groups, not_played and pending matches are left out", async () => {
    const actual = await getStats(fx.eve, fx.groupId);
    // Only the 4 players of A and B: eve (lobby only) and the other group
    // are not listed; drafts count only done drafts of this group.
    expect(actual.players.map((p) => [p.userId, p.drafts])).toStrictEqual(
      sortedByKey(
        [
          [fx.ann.userId, 2],
          [fx.bob.userId, 1],
          [fx.cid.userId, 2],
          [fx.dee.userId, 1],
        ] as [string, number][],
        (e) => e[0],
      ),
    );
    // bob: the not_played match vs cid, the running draft and the other
    // group's draft give nothing.
    expect(playerOf(actual, fx.bob.userId)).toMatchObject({
      matchesWon: 0,
      matchesDrawn: 0,
      matchesLost: 1,
      gamesWon: 1,
      gamesLost: 2,
      gamesDrawn: 0,
    });
    expect(playerOf(actual, fx.dee.userId)).toMatchObject({
      matchesWon: 1,
      matchesDrawn: 0,
      matchesLost: 0,
    });
    expect(actual.pickOrder.reduce((n, e) => n + e.picks, 0)).toBe(66);
    expect(actual).toStrictEqual(expected);
  });

  it("M8-T1-AC7: a match turned not_played and a draft back to running stop counting", async () => {
    const f = await buildStatsFixture("ac7");
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE matches SET status = 'not_played', games_home = NULL,
           games_away = NULL, games_draw = NULL
         WHERE draft_id = ?3 AND ((home_user_id = ?1 AND away_user_id = ?2)
           OR (home_user_id = ?2 AND away_user_id = ?1))`,
      ).bind(f.ann.userId, f.bob.userId, f.draftA.draftId),
      env.DB.prepare(
        "UPDATE drafts SET status = 'running', finished_at = NULL WHERE id = ?",
      ).bind(f.draftB.draftId),
    ]);
    const ref = await referenceStats(f.groupId);
    const a = f.draftA.draftId;
    const literalPlayers = sortedByKey(
      [
        {
          userId: f.ann.userId,
          drafts: 1,
          matchesWon: 0,
          matchesDrawn: 1,
          matchesLost: 0,
          gamesWon: 1,
          gamesLost: 1,
          gamesDrawn: 1,
          gameWinRate: 1 / 3,
          decks: [{ draftId: a, finishedAt: FINISHED_A, colors: "WU" }],
        },
        {
          userId: f.bob.userId,
          drafts: 1,
          matchesWon: 0,
          matchesDrawn: 0,
          matchesLost: 0,
          gamesWon: 0,
          gamesLost: 0,
          gamesDrawn: 0,
          gameWinRate: null,
          decks: [{ draftId: a, finishedAt: FINISHED_A, colors: "B" }],
        },
        {
          userId: f.cid.userId,
          drafts: 1,
          matchesWon: 0,
          matchesDrawn: 1,
          matchesLost: 0,
          gamesWon: 1,
          gamesLost: 1,
          gamesDrawn: 1,
          gameWinRate: 1 / 3,
          decks: [],
        },
      ],
      (p) => p.userId,
    );
    const literalColors: ColorStats[] = [
      {
        colors: "B",
        decks: 1,
        matchesWon: 0,
        matchesDrawn: 0,
        matchesLost: 0,
        winRate: null,
      },
      {
        colors: "WU",
        decks: 1,
        matchesWon: 0,
        matchesDrawn: 1,
        matchesLost: 0,
        winRate: 0,
      },
    ];
    const playersCore = (stats: GroupStats) =>
      stats.players.map((p) => {
        const { username, displayName, ...rest } = p;
        void username;
        void displayName;
        return rest;
      });
    expect(playersCore(ref)).toStrictEqual(literalPlayers);
    expect(ref.colors).toStrictEqual(literalColors);
    expect(mainCardOf(ref, cardKeyOf(GRAVE_TYRANT))).toMatchObject({
      decks: 1,
      matchesWon: 0,
      matchesDrawn: 0,
      matchesLost: 0,
      winRate: null,
    });
    expect(ref.pickOrder.reduce((n, e) => n + e.picks, 0)).toBe(30);
    expect(ref.firstPicks.reduce((n, e) => n + e.count, 0)).toBe(6);

    const actual = await getStats(f.cid, f.groupId);
    expect(playersCore(actual)).toStrictEqual(literalPlayers);
    expect(actual.colors).toStrictEqual(literalColors);
    expect(actual).toStrictEqual(ref);
  });

  it("M8-T1-AC7: a group whose drafts are not done answers 200 with every list empty", async () => {
    const empty = {
      players: [],
      pickOrder: [],
      firstPicks: [],
      colors: [],
      mainCards: [],
    };
    const owner = await loginAs("m8t1_empty_owner");
    // No drafts at all.
    const bare = await insertGroup(env.DB, "M8-T1 bare", owner.userId);
    expect(await getStats(owner, bare)).toStrictEqual(empty);
    // Only a running draft (picks, a deck, a reported match) and a lobby
    // draft: the main fixture's noise drafts, moved here for this test.
    const moved = await insertGroup(env.DB, "M8-T1 not done", owner.userId);
    await env.DB.prepare("UPDATE drafts SET group_id = ? WHERE id IN (?, ?)")
      .bind(moved, fx.draftC.draftId, fx.lobbyDraftId)
      .run();
    try {
      expect(await getStats(owner, moved)).toStrictEqual(empty);
    } finally {
      await env.DB.prepare("UPDATE drafts SET group_id = ? WHERE id IN (?, ?)")
        .bind(fx.groupId, fx.draftC.draftId, fx.lobbyDraftId)
        .run();
    }
  });

  it("GET /stats answers 404 to non-members and unknown groups, 401 without a session", async () => {
    await expectJsonError(
      await call(fx.outsider, statsPath(fx.groupId)),
      404,
      { error: "not_found" },
      "outsider",
    );
    await expectJsonError(
      await call(fx.ann, statsPath(crypto.randomUUID())),
      404,
      { error: "not_found" },
      "unknown group",
    );
    await expectJsonError(
      await callApi(statsPath(fx.groupId)),
      401,
      { error: "unauthorized" },
      "no session",
    );
  });
});
