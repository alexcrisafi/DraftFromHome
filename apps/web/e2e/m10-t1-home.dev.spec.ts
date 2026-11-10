import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getMatchesViaApi,
  groupOf,
  pickViaApi,
  reportResultViaApi,
  returnToForeground,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T1, Playwright project "dev": the home lists the
// user's drafts above the groups (D-052, A-038, A-039, DEV-011). Drafts are
// seeded and played through the API (fixtures.ts): no request leaves
// localhost.
//
// UI contract (texts in Italian), home "/" when logged in:
// - a section with a heading «I tuoi draft», before the heading «I tuoi
//   gruppi» in the DOM; shown only when the user has drafts.
// - one <li> per draft (GET /api/me/drafts order: pick, waiting, lobby,
//   deck) with the cube name as title, the group name as muted text NOT
//   inside a link (m2-t5-groups.dev.spec.ts finds the group link by its
//   name), the state text and an action link:
//     running, packs > 0   «Tocca a te: N pacchetti» («Tocca a te: 1
//                          pacchetto»), link «Scegli» → /d/<id>/pick
//     running, waiting     «In attesa di <name>» (display name, else
//                          username, A-021) or «In attesa degli altri»,
//                          link «Vai al tavolo» → /d/<id>
//     lobby                «Iscritto: in attesa dell'avvio»
//     done, no deck        «Draft finito», link «Costruisci il mazzo» →
//                          /d/<id>/deck
// - GET /api/me/drafts again every 60 s while a draft is active, and when
//   the page returns to the foreground (AC8).
// - no horizontal scroll at 390×844.

const PHONE_WIDTH = 390;
// Name of the fixture cube of the CubeCobra fake (fakes/src/fixtures/cubecobra.ts).
const FIXTURE_CUBE_NAME = "Fixture Cube";
// Seeding four drafts through the API takes a while.
const TEST_TIMEOUT_MS = 180_000;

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

async function groupNameOf(page: Page, groupId: string): Promise<string> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status()).toBe(200);
  return ((await res.json()) as { name: string }).name;
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
}

// The player of the 2-player draft who is not `userId`.
function otherPlayer(run: RunningDraft, userId: string): SeededPlayer {
  const other = run.players.find((p) => p.userId !== userId);
  if (other === undefined) {
    throw new Error("no other player");
  }
  return other;
}

// True when `first` comes before `second` in the document.
async function comesBefore(first: Locator, second: Locator): Promise<boolean> {
  const handle = await second.elementHandle();
  if (handle === null) {
    throw new Error("second element not found");
  }
  // 4: Node.DOCUMENT_POSITION_FOLLOWING.
  return first.evaluate(
    (a, b) => (a.compareDocumentPosition(b) & 4) !== 0,
    handle,
  );
}

async function expectItem(
  item: Locator,
  groupName: string,
  stateText: string,
  link: { name: string; href: string },
): Promise<void> {
  await expect(item).toHaveCount(1);
  await expect(
    item.getByText(FIXTURE_CUBE_NAME, { exact: true }),
  ).toBeVisible();
  await expect(item.getByText(groupName, { exact: true })).toBeVisible();
  await expect(item.getByRole("link", { name: groupName })).toHaveCount(0);
  await expect(item.getByText(stateText, { exact: true })).toBeVisible();
  const action = item.getByRole("link", { name: link.name, exact: true });
  await expect(action).toBeVisible();
  await expect(action).toHaveAttribute("href", link.href);
}

test.describe("M10-T1 home with the user's drafts", () => {
  test("M10-T1-AC7: the drafts sit above the groups with their state and action, no horizontal scroll", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);

    // A: the viewer has two packs (the other seat passed one).
    const runA = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: "m10t1_home",
    });
    const viewer = runA.admin;
    await pickViaApi(otherPlayer(runA, viewer.userId).page, runA.draftId);
    const group = groupOf(runA);

    // B: the viewer took their pack and waits for the other player.
    const runB = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      group,
    });
    await pickViaApi(viewer.page, runB.draftId);
    const otherB = otherPlayer(runB, viewer.userId);

    // L: the viewer joined a draft in the lobby.
    await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      group,
    });

    // C: finished, no deck saved.
    const runC = await seedDoneDraft({ page, openContext, group });
    // M10-T32 (D-090): a match still to play would read «Partita da
    // giocare…»; with its result the draft reads «Draft finito».
    for (const match of await getMatchesViaApi(viewer.page, runC.draftId)) {
      await reportResultViaApi(viewer.page, match.id, {
        gamesHome: 2,
        gamesAway: 0,
        gamesDraw: 0,
      });
    }

    const groupName = await groupNameOf(viewer.page, runA.groupId);
    const home = viewer.page;
    await home.goto("/");

    const draftsHeading = home.getByRole("heading", { name: "I tuoi draft" });
    const groupsHeading = home.getByRole("heading", {
      name: "I tuoi playgroup",
    });
    await expect(draftsHeading).toBeVisible();
    await expect(groupsHeading).toBeVisible();
    expect(await comesBefore(draftsHeading, groupsHeading)).toBe(true);

    const itemA = draftItem(home, runA.draftId);
    const itemB = draftItem(home, runB.draftId);
    const itemC = draftItem(home, runC.draftId);
    await expectItem(itemA, groupName, "Tocca a te: 2 pacchetti", {
      name: "Scegli",
      href: `/d/${runA.draftId}/pick`,
    });
    await expectItem(
      itemB,
      groupName,
      `In attesa di ${displayNameOf(otherB.name)}`,
      {
        name: "Vai al tavolo",
        href: `/d/${runB.draftId}`,
      },
    );
    await expectItem(itemC, groupName, "Draft finito", {
      name: "Costruisci il mazzo",
      href: `/d/${runC.draftId}/deck`,
    });
    const itemL = draftsSection(home)
      .getByRole("listitem")
      .filter({ hasText: "Iscritto: in attesa dell'avvio" });
    await expect(itemL).toHaveCount(1);
    await expect(
      itemL.getByText(FIXTURE_CUBE_NAME, { exact: true }),
    ).toBeVisible();

    // Home order: pick, waiting, lobby, deck.
    expect(await comesBefore(itemA, itemB)).toBe(true);
    expect(await comesBefore(itemB, itemL)).toBe(true);
    expect(await comesBefore(itemL, itemC)).toBe(true);

    // The groups are still listed, the group link still found by its name.
    await expect(home.getByRole("link", { name: groupName })).toHaveCount(1);

    await expectFitsPhoneWidth(home);
    await home.screenshot({
      path: "test-results/m10-t1-ac7-home.png",
      fullPage: true,
    });

    // «Scegli» goes straight to the pick screen.
    await itemA.getByRole("link", { name: "Scegli", exact: true }).click();
    await expect(home).toHaveURL(`/d/${runA.draftId}/pick`);
  });

  test("M10-T1-AC8: the home refreshes when it returns to the foreground", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: "m10t1_fg",
    });
    const viewer = run.admin;
    const other = otherPlayer(run, viewer.userId);
    await pickViaApi(viewer.page, run.draftId);

    const home = viewer.page;
    await home.goto("/");
    const item = draftItem(home, run.draftId);
    const waitingText = `In attesa di ${displayNameOf(other.name)}`;
    await expect(item.getByText(waitingText, { exact: true })).toBeVisible();

    // The other player passes their pack; the polling period is 60 s, so
    // within the 5 s of the assertion only the foreground refresh counts.
    await pickViaApi(other.page, run.draftId);
    await expect(item.getByText(waitingText, { exact: true })).toBeVisible();
    await returnToForeground(home);

    await expect(
      item.getByText("Tocca a te: 1 pacchetto", { exact: true }),
    ).toBeVisible();
    await expect(
      item.getByRole("link", { name: "Scegli", exact: true }),
    ).toHaveAttribute("href", `/d/${run.draftId}/pick`);
  });
});
