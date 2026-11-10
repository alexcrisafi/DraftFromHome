import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getMatchesViaApi,
  reportResultViaApi,
  seedDoneDraft,
  test,
  type MatchView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T32 (D-090), Playwright project "dev", 390×844:
// in the home a finished draft with the user's own matches without a result
// says what is left to play and leads to «Partite».
//
// UI contract (texts in Italian), home "/" when logged in, section «I tuoi
// draft», the <li> of the draft:
// - one own pending match: state text «Partita da giocare contro <name>»
//   (display name, else username) and an action link → /d/<id>/matches;
// - N >= 2 own pending matches: «Partite da giocare: N», same link;
// - a match with a result (reported or «non giocata») does not count; once
//   none is left the item reads «Draft finito» with «Costruisci il mazzo» →
//   /d/<id>/deck (no deck saved here), as in M10-T1-AC7.
// The label of the action link is not fixed by the AC: the tests find it by
// its href.
//
// Drafts are played to the end through the API (seedDoneDraft): the last
// pick creates the round-robin matches. Viewer: the admin, who plays.

const PHONE_WIDTH = 390;
const TEST_TIMEOUT_MS = 120_000;
const RESULT = { gamesHome: 2, gamesAway: 1, gamesDraw: 0 };

function draftsSection(page: Page): Locator {
  return page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "I tuoi draft" }) });
}

// The <li> of the draft: the one with a link into /d/<id>.
function draftItem(page: Page, draftId: string): Locator {
  return draftsSection(page)
    .getByRole("listitem")
    .filter({ has: page.locator(`a[href^="/d/${draftId}"]`) });
}

function playerById(run: RunningDraft, userId: string): SeededPlayer {
  const player = run.players.find((p) => p.userId === userId);
  if (player === undefined) {
    throw new Error(`no player ${userId}`);
  }
  return player;
}

function opponentOf(match: MatchView, userId: string): string {
  return match.homeUserId === userId ? match.awayUserId : match.homeUserId;
}

async function ownMatches(
  run: RunningDraft,
  userId: string,
): Promise<MatchView[]> {
  const all = await getMatchesViaApi(run.admin.page, run.draftId);
  return all.filter((m) => m.homeUserId === userId || m.awayUserId === userId);
}

async function markNotPlayed(page: Page, matchId: string): Promise<void> {
  const res = await page.request.post(
    `/api/matches/${encodeURIComponent(matchId)}/not-played`,
  );
  expect(res.status(), await res.text()).toBe(200);
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
}

async function expectMatchesItem(
  item: Locator,
  draftId: string,
  stateText: string,
): Promise<void> {
  await expect(item).toHaveCount(1);
  await expect(item.getByText(stateText, { exact: true })).toBeVisible();
  const links = item.locator(`a[href="/d/${draftId}/matches"]`);
  await expect(links.first()).toBeVisible();
  // No link to the deck while matches are left.
  await expect(item.locator(`a[href="/d/${draftId}/deck"]`)).toHaveCount(0);
}

test.describe("M10-T32 home with matches to play", () => {
  test("M10-T32-AC2: one match left reads «Partita da giocare contro <name>» and leads to «Partite»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 2,
      prefix: "t32one",
    });
    const viewer = run.admin;
    const [match] = await ownMatches(run, viewer.userId);
    if (match === undefined) {
      throw new Error("the viewer has no match");
    }
    const opponent = playerById(run, opponentOf(match, viewer.userId));

    const home = viewer.page;
    await home.goto("/");
    const item = draftItem(home, run.draftId);
    await expectMatchesItem(
      item,
      run.draftId,
      `Partita da giocare contro ${displayNameOf(opponent.name)}`,
    );
    await expectFitsPhoneWidth(home);
    await home.screenshot({
      path: "test-results/m10-t32-ac2-one-match.png",
      fullPage: true,
    });

    await item.locator(`a[href="/d/${run.draftId}/matches"]`).first().click();
    await expect(home).toHaveURL(`/d/${run.draftId}/matches`);
    await expect(
      home.getByRole("heading", { name: "Partite e classifica", exact: true }),
    ).toBeVisible();
  });

  test("M10-T32-AC2: two matches left read «Partite da giocare: 2» and lead to «Partite»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "t32two",
    });
    const viewer = run.admin;
    expect(await ownMatches(run, viewer.userId)).toHaveLength(2);

    const home = viewer.page;
    await home.goto("/");
    const item = draftItem(home, run.draftId);
    await expectMatchesItem(item, run.draftId, "Partite da giocare: 2");
    await expect(item.getByText(/contro/)).toHaveCount(0);
    await expectFitsPhoneWidth(home);
  });

  test("M10-T32-AC3: a result or «non giocata» does not count; after the last one the home reads «Draft finito» towards the deck", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "t32res",
    });
    const viewer = run.admin;
    const [first, second] = await ownMatches(run, viewer.userId);
    if (first === undefined || second === undefined) {
      throw new Error("the viewer needs two matches");
    }
    const firstOpponent = playerById(run, opponentOf(first, viewer.userId));
    const secondOpponent = playerById(run, opponentOf(second, viewer.userId));

    const home = viewer.page;
    await home.goto("/");
    const item = draftItem(home, run.draftId);
    await expectMatchesItem(item, run.draftId, "Partite da giocare: 2");

    // The opponent reports the first match: one left, against the other.
    await reportResultViaApi(firstOpponent.page, first.id, RESULT);
    await home.reload();
    await expectMatchesItem(
      item,
      run.draftId,
      `Partita da giocare contro ${displayNameOf(secondOpponent.name)}`,
    );

    // «Non giocata» is a result too: back to «Draft finito» → deck.
    await markNotPlayed(viewer.page, second.id);
    await home.reload();
    await expect(item).toHaveCount(1);
    await expect(item.getByText("Draft finito", { exact: true })).toBeVisible();
    await expect(item.getByText(/Partit[ae] da giocare/)).toHaveCount(0);
    const deck = item.getByRole("link", {
      name: "Costruisci il mazzo",
      exact: true,
    });
    await expect(deck).toHaveAttribute("href", `/d/${run.draftId}/deck`);
    await expect(
      item.locator(`a[href="/d/${run.draftId}/matches"]`),
    ).toHaveCount(0);
  });
});
