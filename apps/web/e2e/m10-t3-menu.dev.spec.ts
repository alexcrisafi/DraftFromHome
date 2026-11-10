import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getMatchesViaApi,
  groupOf,
  loginAs,
  pickViaApi,
  reportResultViaApi,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  uniqueUserName,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T3, Playwright project "dev": the drafts in
// progress at the top of the ☰ menu (D-056, D-052). No request leaves
// localhost. M10-T3-AC2..AC6 are superseded by D-066/D-065: the menu has
// only navigation rows (M10-T15, m10-t15a-menu-pages.dev.spec.ts).
//
// UI contract (texts in Italian), on top of M10-T2 (m10-t2-menu.dev.spec.ts):
// - At the top of the dialog «Menu», a heading «Draft in corso» with one row
//   per draft of GET /api/me/drafts, in the same order. Each row is ONE link
//   with the cube name, the group name and the same state text as the home
//   (M10-T1): pick → /d/<id>/pick, waiting and lobby → /d/<id>, finished →
//   /d/<id>/deck. Without drafts the heading is not there.
// - Below, one link per group named with the group name → /g/<id>.

const PHONE_ZONE = "Europe/Rome";
// Name of the fixture cube of the CubeCobra fake (fakes/src/fixtures/cubecobra.ts).
const FIXTURE_CUBE_NAME = "Fixture Cube";
// Seeding four drafts through the API takes a while.
const FOUR_DRAFTS_TIMEOUT_MS = 180_000;

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };

// ---- API through the page session -----------------------------------------

function uniqueGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

async function createGroupViaApi(
  page: Page,
  name = uniqueGroupName(),
): Promise<GroupView> {
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as GroupView;
}

async function groupViaApi(page: Page, groupId: string): Promise<GroupView> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupView;
}

// ---- Menu locators (from m10-t2-menu.dev.spec.ts) --------------------------

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

// The row of a group: a link named with the group name.
function groupLink(page: Page, group: GroupView): Locator {
  return menuDialog(page).getByRole("link", { name: group.name, exact: true });
}

function draftsHeading(page: Page): Locator {
  return menuDialog(page).getByRole("heading", {
    name: "Draft in corso",
    exact: true,
  });
}

// The row of a draft in «Draft in corso»: the link into /d/<id>.
function draftRow(page: Page, draftId: string): Locator {
  return menuDialog(page).locator(
    `a[href="/d/${draftId}"], a[href^="/d/${draftId}/"]`,
  );
}

async function openMenu(page: Page): Promise<Locator> {
  const button = menuButton(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("aria-haspopup", "dialog");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  const dialog = menuDialog(page);
  await expect(dialog).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  return dialog;
}

async function expectMenuClosed(page: Page): Promise<void> {
  await expect(menuDialog(page)).toBeHidden();
  await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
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

// The player of the 2-player draft who is not `userId`.
function otherPlayer(run: RunningDraft, userId: string): SeededPlayer {
  const other = run.players.find((p) => p.userId !== userId);
  if (other === undefined) {
    throw new Error("no other player");
  }
  return other;
}

async function expectDraftRow(
  row: Locator,
  groupName: string,
  stateText: string,
  href: string,
): Promise<void> {
  await expect(row, "one link per draft").toHaveCount(1);
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("href", href);
  await expect(row).toContainText(FIXTURE_CUBE_NAME);
  await expect(row).toContainText(groupName);
  await expect(row).toContainText(stateText);
}

// Logs in a new user with one group.
async function loginWithGroup(page: Page, prefix: string): Promise<GroupView> {
  await loginAs(page, uniqueUserName(prefix));
  return createGroupViaApi(page);
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T3 drafts in progress in the menu", () => {
  test("M10-T3-AC1: «Draft in corso» at the top of the menu, one tap to pick / table / deck", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(FOUR_DRAFTS_TIMEOUT_MS);

    // Same four drafts as M10-T1-AC7.
    // A: the viewer has two packs (the other seat passed one).
    const runA = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: "m10t3_menu",
    });
    const viewer = runA.admin;
    await pickViaApi(otherPlayer(runA, viewer.userId).page, runA.draftId);
    const seeded = groupOf(runA);

    // B: the viewer took their pack and waits for the other player.
    const runB = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      group: seeded,
    });
    await pickViaApi(viewer.page, runB.draftId);
    const otherB = otherPlayer(runB, viewer.userId);

    // L: the viewer joined a draft in the lobby.
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      group: seeded,
    });

    // C: finished, no deck saved.
    const runC = await seedDoneDraft({ page, openContext, group: seeded });
    // M10-T32 (D-090): a match still to play would read «Partita da
    // giocare…»; with its result the draft reads «Draft finito».
    for (const match of await getMatchesViaApi(viewer.page, runC.draftId)) {
      await reportResultViaApi(viewer.page, match.id, {
        gamesHome: 2,
        gamesAway: 0,
        gamesDraw: 0,
      });
    }

    const group = await groupViaApi(viewer.page, runA.groupId);
    const menuPage = viewer.page;
    await menuPage.goto(`/g/${encodeURIComponent(group.id)}`);
    await expect(
      menuPage.getByRole("heading", { name: group.name }),
    ).toBeVisible();

    await openMenu(menuPage);
    const heading = draftsHeading(menuPage);
    await expect(heading).toBeVisible();
    const groupRow = groupLink(menuPage, group);
    await expect(groupRow).toBeVisible();
    expect(
      await comesBefore(heading, groupRow),
      "«Draft in corso» before the groups",
    ).toBe(true);

    const rowA = draftRow(menuPage, runA.draftId);
    const rowB = draftRow(menuPage, runB.draftId);
    const rowL = draftRow(menuPage, lobby.draftId);
    const rowC = draftRow(menuPage, runC.draftId);
    await expectDraftRow(
      rowA,
      group.name,
      "Tocca a te: 2 pacchetti",
      `/d/${runA.draftId}/pick`,
    );
    await expectDraftRow(
      rowB,
      group.name,
      `In attesa di ${displayNameOf(otherB.name)}`,
      `/d/${runB.draftId}`,
    );
    await expectDraftRow(
      rowL,
      group.name,
      "Iscritto: in attesa dell'avvio",
      `/d/${lobby.draftId}`,
    );
    await expectDraftRow(
      rowC,
      group.name,
      "Draft finito",
      `/d/${runC.draftId}/deck`,
    );

    // Below the heading, in the order of GET /api/me/drafts (as in home).
    expect(await comesBefore(heading, rowA)).toBe(true);
    expect(await comesBefore(rowA, rowB)).toBe(true);
    expect(await comesBefore(rowB, rowL)).toBe(true);
    expect(await comesBefore(rowL, rowC)).toBe(true);
    expect(await comesBefore(rowC, groupRow)).toBe(true);

    await menuPage.screenshot({ path: "test-results/m10-t3-ac1-menu.png" });

    // One tap on the pick row: the pick page, with the menu closed.
    await rowA.click();
    await menuPage.waitForURL(`/d/${runA.draftId}/pick`);
    await expectMenuClosed(menuPage);
  });

  test("M10-T3-AC1: no «Draft in corso» section without drafts", async ({
    page,
  }) => {
    const group = await loginWithGroup(page, "m10t3_nodrafts");
    await page.goto(`/g/${encodeURIComponent(group.id)}`);
    await expect(page.getByRole("heading", { name: group.name })).toBeVisible();

    await openMenu(page);
    // The menu has loaded (the link of the group is there).
    await expect(groupLink(page, group)).toBeVisible();
    await page.waitForLoadState("networkidle");

    await expect(draftsHeading(page)).toHaveCount(0);
    await expect(menuDialog(page).locator('a[href^="/d/"]')).toHaveCount(0);
  });
});
