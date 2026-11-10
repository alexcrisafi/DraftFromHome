import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ensureMatches } from "../src/matches/schedule";
import { callApi, loginAs, type TestUser } from "./helpers/auth";
import { insertGroup, seedDraft, testCube } from "./helpers/draft-seed";

// Acceptance tests for M10-T32, worker side: GET /api/me/drafts gives a done
// draft where the caller has matches without a result the state
// {kind: "matches", pending, opponent} (D-090).
//
// Contract:
// - state {kind: "matches", pending: N, opponent}: N = the caller's own
//   matches with status "pending" (reported and not_played do not count);
//   opponent = {username, displayName} of the other player when N is 1
//   (same shape as `waiting.from`, so the web applies displayName()), else
//   null.
// - Without pending matches the M10-T1 rules apply: {kind: "deck"} for a
//   done draft without the caller's deck finished less than 14 days ago,
//   otherwise not listed (A-038).
// - Plan choice (see report): a done draft with own pending matches is
//   listed even with the deck saved or past the 14-day window (D-090: the
//   home lists what is in progress). A done draft without matches rows
//   (finished before M7) counts as having none; GET /api/me/drafts writes
//   nothing.
//
// Done drafts are seeded with SQL (helpers/draft-seed.ts, seats[i] at seat
// i) and their matches created with ensureMatches, as the last pick does.
// Results go through the real POST /api/matches/:id/result and
// /not-played. D1 is isolated per file, not per test (D-019): every test
// uses its own user names.

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** 1 pack of 2 cards per player, pick 1: the config does not matter here. */
function config(players: number): DraftConfig {
  return { players, packsPerPlayer: 1, packSize: 2, picksPerPass: 1 };
}

type Holder = { username: string; displayName: string | null };

type HomeState =
  | { kind: "pick"; packs: number }
  | { kind: "waiting"; from: Holder | null }
  | { kind: "lobby" }
  | { kind: "matches"; pending: number; opponent: Holder | null }
  | { kind: "deck" };

type HomeDraft = {
  id: string;
  groupId: string;
  groupName: string;
  name: string | null;
  cubeName: string | null;
  status: "lobby" | "running" | "done";
  state: HomeState;
};

type MatchRow = {
  id: string;
  home_user_id: string;
  away_user_id: string;
  status: string;
};

// ---- Helpers ----------------------------------------------------------------

async function myDrafts(user: TestUser): Promise<HomeDraft[]> {
  const res = await callApi("/api/me/drafts", { cookie: user.cookie });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as HomeDraft[];
}

async function stateIn(
  user: TestUser,
  draftId: string,
): Promise<HomeState | undefined> {
  return (await myDrafts(user)).find((d) => d.id === draftId)?.state;
}

/** A user with a fixed display name (null: no Discord global name). */
async function user(
  username: string,
  displayName: string | null,
): Promise<TestUser> {
  const u = await loginAs(username);
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(displayName, u.userId)
    .run();
  return u;
}

type DoneSeed = {
  groupId: string;
  admin: TestUser;
  seats: readonly TestUser[];
  tag: string;
  finishedAt?: number;
  // false: a draft finished before M7, without matches rows.
  withMatches?: boolean;
};

async function doneDraft(seed: DoneSeed): Promise<string> {
  const players = seed.seats.length;
  const { draftId } = await seedDraft(env.DB, {
    groupId: seed.groupId,
    adminId: seed.admin.userId,
    status: "done",
    config: config(players),
    cards: testCube(seed.tag, players * 2 + 4),
    seats: seed.seats.map((u) => u.userId),
    startedAt: (seed.finishedAt ?? Date.now()) - 2 * HOUR_MS,
    finishedAt: seed.finishedAt,
  });
  if (seed.withMatches !== false) {
    await ensureMatches(
      env.DB,
      { id: draftId, status: "done" },
      seed.seats.map((u, seatNo) => ({ userId: u.userId, seatNo })),
    );
  }
  return draftId;
}

async function matchRows(draftId: string): Promise<MatchRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, home_user_id, away_user_id, status FROM matches WHERE draft_id = ?",
  )
    .bind(draftId)
    .all<MatchRow>();
  return results;
}

/** The match of `draftId` between `a` and `b`, in either order. */
async function matchBetween(
  draftId: string,
  a: TestUser,
  b: TestUser,
): Promise<MatchRow> {
  const row = (await matchRows(draftId)).find(
    (m) =>
      (m.home_user_id === a.userId && m.away_user_id === b.userId) ||
      (m.home_user_id === b.userId && m.away_user_id === a.userId),
  );
  if (row === undefined) {
    throw new Error(`no match ${a.username} vs ${b.username}`);
  }
  return row;
}

async function report(player: TestUser, matchId: string): Promise<void> {
  const res = await callApi(`/api/matches/${matchId}/result`, {
    method: "POST",
    cookie: player.cookie,
    json: { gamesHome: 2, gamesAway: 1, gamesDraw: 0 },
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function notPlayed(player: TestUser, matchId: string): Promise<void> {
  const res = await callApi(`/api/matches/${matchId}/not-played`, {
    method: "POST",
    cookie: player.cookie,
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function saveDeckRow(draftId: string, u: TestUser): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, '{}', ?)",
  )
    .bind(draftId, u.userId, Date.now())
    .run();
}

async function matchesCount(): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM matches").first<{
    n: number;
  }>();
  return row?.n ?? -1;
}

/** Every object key of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
  }
  return [];
}

// ---- AC1 ----------------------------------------------------------------------

describe("M10-T32 GET /api/me/drafts: the matches state", () => {
  it("M10-T32-AC1: one pending match gives {kind: matches, pending: 1, opponent} with the opponent's name", async () => {
    const me = await user("m10t32ac1one_me", "Io");
    const marco = await user("m10t32ac1one_marco", "Marco");
    const groupId = await insertGroup(env.DB, "M10-T32 AC1 one", me.userId, [
      marco.userId,
    ]);
    const draftId = await doneDraft({
      groupId,
      admin: me,
      seats: [me, marco],
      tag: "t32ac1one",
    });

    const item = (await myDrafts(me)).find((d) => d.id === draftId);
    expect(item?.status).toBe("done");
    expect(item?.state).toEqual({
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac1one_marco", displayName: "Marco" },
    });
    // The other player sees the caller as opponent.
    expect(await stateIn(marco, draftId)).toEqual({
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac1one_me", displayName: "Io" },
    });
  });

  it("M10-T32-AC1: two or more pending matches give pending: N with opponent null; other players' matches do not count", async () => {
    const [me, a, b, c] = await Promise.all([
      user("m10t32ac1many_me", "Io"),
      user("m10t32ac1many_a", "Anna"),
      user("m10t32ac1many_b", "Bruno"),
      user("m10t32ac1many_c", "Carla"),
    ]);
    const groupId = await insertGroup(env.DB, "M10-T32 AC1 many", me.userId, [
      a.userId,
      b.userId,
      c.userId,
    ]);
    const tri = await doneDraft({
      groupId,
      admin: me,
      seats: [me, a, b],
      tag: "t32ac1tri",
    });
    // 4 players: 6 matches, 3 of them the caller's.
    const quad = await doneDraft({
      groupId,
      admin: me,
      seats: [me, a, b, c],
      tag: "t32ac1quad",
    });

    expect(await stateIn(me, tri)).toEqual({
      kind: "matches",
      pending: 2,
      opponent: null,
    });
    expect(await stateIn(me, quad)).toEqual({
      kind: "matches",
      pending: 3,
      opponent: null,
    });
  });

  it("M10-T32-AC1: without matches to play the state stays deck (no rows: a draft finished before M7), and the read creates no matches", async () => {
    const me = await user("m10t32ac1none_me", "Io");
    const rival = await user("m10t32ac1none_rival", "Rivale");
    const groupId = await insertGroup(env.DB, "M10-T32 AC1 none", me.userId, [
      rival.userId,
    ]);
    const legacy = await doneDraft({
      groupId,
      admin: me,
      seats: [me, rival],
      tag: "t32ac1legacy",
      withMatches: false,
    });

    const before = await matchesCount();
    expect(await stateIn(me, legacy)).toEqual({ kind: "deck" });
    expect(await matchesCount()).toBe(before);
  });

  it("M10-T32-AC1: the matches state shows even with the deck saved or after the 14-day window (plan choice, D-090)", async () => {
    const me = await user("m10t32ac1vis_me", "Io");
    const rival = await user("m10t32ac1vis_rival", "Rivale");
    const groupId = await insertGroup(env.DB, "M10-T32 AC1 vis", me.userId, [
      rival.userId,
    ]);
    const withDeck = await doneDraft({
      groupId,
      admin: me,
      seats: [me, rival],
      tag: "t32ac1deck",
    });
    await saveDeckRow(withDeck, me);
    const old = await doneDraft({
      groupId,
      admin: me,
      seats: [me, rival],
      tag: "t32ac1old",
      finishedAt: Date.now() - 30 * DAY_MS,
    });

    const expected = {
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac1vis_rival", displayName: "Rivale" },
    };
    expect(await stateIn(me, withDeck)).toEqual(expected);
    expect(await stateIn(me, old)).toEqual(expected);
  });
});

// ---- AC3 ----------------------------------------------------------------------

describe("M10-T32 GET /api/me/drafts: matches with a result", () => {
  it("M10-T32-AC3: a reported or not-played match does not count; after the last one the state goes back to deck", async () => {
    const me = await user("m10t32ac3_me", "Io");
    const marco = await user("m10t32ac3_marco", "Marco");
    const luca = await user("m10t32ac3_luca", null);
    const groupId = await insertGroup(env.DB, "M10-T32 AC3", me.userId, [
      marco.userId,
      luca.userId,
    ]);
    const draftId = await doneDraft({
      groupId,
      admin: marco,
      seats: [me, marco, luca],
      tag: "t32ac3",
    });
    expect(await stateIn(me, draftId)).toEqual({
      kind: "matches",
      pending: 2,
      opponent: null,
    });

    // A match of the other two players does not change the caller's count.
    await report(marco, (await matchBetween(draftId, marco, luca)).id);
    expect(await stateIn(me, draftId)).toEqual({
      kind: "matches",
      pending: 2,
      opponent: null,
    });

    // Reported by the opponent: one left, against Luca (no display name).
    await report(marco, (await matchBetween(draftId, me, marco)).id);
    expect(await stateIn(me, draftId)).toEqual({
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac3_luca", displayName: null },
    });

    // «Non giocata» counts as a result too.
    await notPlayed(me, (await matchBetween(draftId, me, luca)).id);
    expect(await stateIn(me, draftId)).toEqual({ kind: "deck" });
    // Luca's matches all have a result as well.
    expect(await stateIn(luca, draftId)).toEqual({ kind: "deck" });
  });

  it("M10-T32-AC3: with the deck saved, the draft leaves the home once the last match has a result", async () => {
    const me = await user("m10t32ac3deck_me", "Io");
    const rival = await user("m10t32ac3deck_rival", "Rivale");
    const groupId = await insertGroup(env.DB, "M10-T32 AC3 deck", me.userId, [
      rival.userId,
    ]);
    const draftId = await doneDraft({
      groupId,
      admin: me,
      seats: [me, rival],
      tag: "t32ac3deck",
    });
    await saveDeckRow(draftId, me);
    expect((await stateIn(me, draftId))?.kind).toBe("matches");

    await report(rival, (await matchBetween(draftId, me, rival)).id);
    expect(await stateIn(me, draftId)).toBeUndefined();
  });
});

// ---- AC4 ----------------------------------------------------------------------

describe("M10-T32 GET /api/me/drafts: opponent and privacy", () => {
  it("M10-T32-AC4: the opponent is {username, displayName} of this draft's match only, with no ids, results or other drafts' data", async () => {
    const me = await user("m10t32ac4_me", "Io");
    const marco = await user("m10t32ac4_marco", "Marco");
    const luca = await user("m10t32ac4_luca", null);
    const outsider = await user("m10t32ac4_out", "Esterno");
    const alpha = await insertGroup(env.DB, "M10-T32 AC4 alpha", me.userId, [
      marco.userId,
      luca.userId,
    ]);
    const beta = await insertGroup(env.DB, "M10-T32 AC4 beta", luca.userId, [
      me.userId,
    ]);
    // A group the caller left: its draft and matches are not theirs to see.
    const gone = await insertGroup(
      env.DB,
      "M10-T32 AC4 gone",
      outsider.userId,
      [me.userId],
    );

    const withMarco = await doneDraft({
      groupId: alpha,
      admin: me,
      seats: [me, marco],
      tag: "t32ac4marco",
    });
    const withLuca = await doneDraft({
      groupId: beta,
      admin: luca,
      seats: [luca, me],
      tag: "t32ac4luca",
    });
    // Other players' match in the caller's group, without the caller.
    const notMine = await doneDraft({
      groupId: alpha,
      admin: marco,
      seats: [marco, luca],
      tag: "t32ac4notmine",
    });
    const left = await doneDraft({
      groupId: gone,
      admin: outsider,
      seats: [outsider, me],
      tag: "t32ac4left",
    });
    await env.DB.prepare(
      "DELETE FROM group_members WHERE group_id = ? AND user_id = ?",
    )
      .bind(gone, me.userId)
      .run();

    const list = await myDrafts(me);
    const ids = list.map((d) => d.id);
    expect(ids).not.toContain(notMine);
    expect(ids).not.toContain(left);

    const marcoItem = list.find((d) => d.id === withMarco);
    const lucaItem = list.find((d) => d.id === withLuca);
    expect(marcoItem?.groupId).toBe(alpha);
    expect(marcoItem?.state).toEqual({
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac4_marco", displayName: "Marco" },
    });
    expect(lucaItem?.groupId).toBe(beta);
    expect(lucaItem?.state).toEqual({
      kind: "matches",
      pending: 1,
      opponent: { username: "m10t32ac4_luca", displayName: null },
    });

    // No user ids, match ids or results anywhere in the response.
    const body = JSON.stringify(list);
    for (const u of [me, marco, luca, outsider]) {
      expect(body).not.toContain(u.userId);
    }
    for (const draftId of [withMarco, withLuca, notMine, left]) {
      for (const row of await matchRows(draftId)) {
        expect(body).not.toContain(row.id);
      }
    }
    expect(body).not.toContain("Esterno");
    expect(body).not.toContain("m10t32ac4_out");
    const forbidden = [
      "userId",
      "homeUserId",
      "awayUserId",
      "matchId",
      "gamesHome",
      "gamesAway",
      "gamesDraw",
      "avatar",
      "avatarUrl",
    ];
    expect(keysOf(list).filter((k) => forbidden.includes(k))).toEqual([]);
  });
});
