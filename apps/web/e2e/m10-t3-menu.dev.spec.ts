import type { BrowserContext, Locator, Page, Response } from "@playwright/test";
import {
  displayNameOf,
  expect,
  groupOf,
  loginAs,
  pickViaApi,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  uniqueUserName,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T3, Playwright project "dev": the ☰ menu with the
// drafts in progress and the actions of every group (D-056, A-041, D-052).
// No request leaves localhost.
//
// UI contract (texts in Italian), on top of M10-T2 (m10-t2-menu.dev.spec.ts):
// - At the top of the dialog «Menu», a heading «Draft in corso» with one row
//   per draft of GET /api/me/drafts, in the same order. Each row is ONE link
//   with the cube name, the group name and the same state text as the home
//   (M10-T1): pick → /d/<id>/pick, waiting and lobby → /d/<id>, finished →
//   /d/<id>/deck. Without drafts the heading is not there.
// - One block per group: an element with role "group" named with the group
//   name, holding
//     a link named with the group name                 → /g/<id>
//     a button «Nuovo draft» (creates the draft, opens /d/<id>, menu closed)
//     a button «Invita amici» (POST /api/groups/<id>/invites, then
//       navigator.share({ url }); without navigator.share it copies the URL
//       and shows «Link copiato» in the block; an error is a role="alert" in
//       the block and the menu stays open)
//     a link with visible text «Statistiche» and aria-label
//       «Statistiche di <group name>»                    → /g/<id>/stats
//   No other /g/ links in the menu.
// - A link «Crea gruppo» → the home "/", menu closed, the field «Nome del
//   gruppo» of «Nuovo gruppo» focused.
// - At 390×844 no horizontal scroll; every link and button ≥ 44 px tall; Esc
//   and «Chiudi» close the menu with the focus back on ☰ (M10-T2-AC1).

const BASE_URL = "http://localhost:5173";
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const TOUCH_MIN = 44;
const PHONE_ZONE = "Europe/Rome";
// Name of the fixture cube of the CubeCobra fake (fakes/src/fixtures/cubecobra.ts).
const FIXTURE_CUBE_NAME = "Fixture Cube";
// Same pattern as M2-T5.
const INVITE_URL_PATTERN =
  /^http:\/\/localhost:5173\/invite\/[A-Za-z0-9_-]{43}$/;
// Seeding four drafts through the API takes a while.
const FOUR_DRAFTS_TIMEOUT_MS = 180_000;
const ONE_DRAFT_TIMEOUT_MS = 120_000;
// Same limit as the Worker (D-035).
const MAX_GROUP_NAME_LENGTH = 60;
// A menu taller than the screen: its last group block is at the bottom.
const TALL_MENU_DRAFTS = 2;
const TALL_MENU_GROUPS = 6;
// A home taller than the screen once «I tuoi draft» and the groups load.
const TALL_HOME_DRAFTS = 4;
const TALL_HOME_GROUPS = 4;

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };
type GroupDetail = GroupView & { drafts: { id: string }[] };
type InviteView = { token: string; url: string; expiresAt: number };
type ShareCall = { url?: string; text?: string; title?: string };

// ---- API through the page session -----------------------------------------

function uniqueGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

// A group name of 60 characters without spaces.
function longGroupName(): string {
  const base = `Lungo${crypto.randomUUID().replaceAll("-", "")}`;
  return base.padEnd(MAX_GROUP_NAME_LENGTH, "x");
}

async function createGroupViaApi(
  page: Page,
  name = uniqueGroupName(),
): Promise<GroupView> {
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as GroupView;
}

async function groupViaApi(page: Page, groupId: string): Promise<GroupDetail> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupDetail;
}

function isPost(response: Response, pathname: string): boolean {
  return (
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === pathname
  );
}

function invitesPath(group: GroupView): string {
  return `/api/groups/${encodeURIComponent(group.id)}/invites`;
}

function draftsPath(group: GroupView): string {
  return `/api/groups/${encodeURIComponent(group.id)}/drafts`;
}

// ---- navigator.share stubs (A-041) ----------------------------------------

// navigator.share and canShare record every call in window.__shareCalls and
// resolve, like a phone where the user picks an app.
const SHARE_STUB = `
  window.__shareCalls = [];
  Object.defineProperty(Navigator.prototype, "share", {
    configurable: true,
    writable: true,
    value: function share(data) {
      const d = data || {};
      window.__shareCalls.push({ url: d.url, text: d.text, title: d.title });
      return Promise.resolve();
    },
  });
  Object.defineProperty(Navigator.prototype, "canShare", {
    configurable: true,
    writable: true,
    value: function canShare() {
      return true;
    },
  });
`;

// A browser without Web Share.
const NO_SHARE = `
  delete Navigator.prototype.share;
  delete Navigator.prototype.canShare;
  delete navigator.share;
  delete navigator.canShare;
`;

async function shareCalls(page: Page): Promise<ShareCall[]> {
  return page.evaluate<ShareCall[]>("window.__shareCalls ?? []");
}

// The stub is in place: the page sees a navigator.share with no calls yet.
async function expectShareStub(page: Page): Promise<void> {
  expect(await page.evaluate<string>("typeof navigator.share")).toBe(
    "function",
  );
  expect(await shareCalls(page)).toEqual([]);
}

async function grantClipboard(context: BrowserContext): Promise<void> {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: BASE_URL,
  });
}

// ---- Menu locators (from m10-t2-menu.dev.spec.ts) --------------------------

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

function menuNav(page: Page): Locator {
  return menuDialog(page).getByRole("navigation", {
    name: "Menu principale",
    exact: true,
  });
}

function groupBlock(page: Page, group: GroupView): Locator {
  return menuDialog(page).getByRole("group", {
    name: group.name,
    exact: true,
  });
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

function newDraftButton(block: Locator): Locator {
  return block.getByRole("button", { name: "Nuovo draft", exact: true });
}

function inviteButton(block: Locator): Locator {
  return block.getByRole("button", { name: "Invita amici", exact: true });
}

function createGroupLink(page: Page): Locator {
  return menuDialog(page).getByRole("link", {
    name: "Crea gruppo",
    exact: true,
  });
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

async function expectMenuClosedWithFocusBack(page: Page): Promise<void> {
  await expectMenuClosed(page);
  await expect(menuButton(page)).toBeFocused();
}

// Every link and button of the menu, and the ☰ button, is ≥ 44 px tall.
async function expectTappableHeights(page: Page): Promise<void> {
  const targets = [
    menuButton(page),
    ...(await menuDialog(page).locator("a, button").all()),
  ];
  expect(targets.length).toBeGreaterThan(1);
  for (const target of targets) {
    const box = await target.boundingBox();
    const label = (await target.textContent())?.trim() ?? "";
    expect(box, `bounding box of «${label}»`).not.toBeNull();
    expect(box?.height ?? 0, `height of «${label}»`).toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
  }
}

// No horizontal scroll in the drawer nor in the page, and every target of
// the drawer inside the screen.
async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const dialog = menuDialog(page);
  const sizes = await dialog.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(
    sizes.scrollWidth,
    "the drawer content is not wider than the drawer",
  ).toBeLessThanOrEqual(sizes.clientWidth);
  const pageWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(pageWidth, "no horizontal scroll in the page").toBeLessThanOrEqual(
    PHONE_WIDTH,
  );
  for (const target of await dialog.locator("a, button").all()) {
    const box = await target.boundingBox();
    const label = (await target.textContent())?.trim() ?? "";
    expect(box, `bounding box of «${label}»`).not.toBeNull();
    if (box !== null) {
      expect(
        Math.round(box.x + box.width),
        `«${label}» inside the screen`,
      ).toBeLessThanOrEqual(PHONE_WIDTH);
      expect(
        Math.round(box.x),
        `«${label}» inside the screen`,
      ).toBeGreaterThanOrEqual(0);
    }
  }
}

// The whole element is on the 390×844 screen: its bounding box is inside
// 0..844 vertically, and nothing clips it (scroll containers included).
async function expectOnScreen(target: Locator, label: string): Promise<void> {
  await expect(target, `${label} visible`).toBeVisible();
  await expect
    .poll(
      async () => {
        const box = await target.boundingBox();
        if (box === null) {
          return "no bounding box";
        }
        const top = Math.round(box.y);
        const bottom = Math.round(box.y + box.height);
        return top >= 0 && bottom <= PHONE_HEIGHT
          ? "on screen"
          : `off screen: top ${top}, bottom ${bottom}`;
      },
      { message: `${label} inside 0..${PHONE_HEIGHT}` },
    )
    .toBe("on screen");
  await expect(target, `${label} not clipped`).toBeInViewport({ ratio: 1 });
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

// Logs in a new user with one group and opens its page.
async function loginWithGroup(page: Page, prefix: string): Promise<GroupView> {
  await loginAs(page, uniqueUserName(prefix));
  return createGroupViaApi(page);
}

type BusyUser = { drafts: string[]; groups: GroupView[] };

// Logs in a new user with `drafts` lobby drafts they joined (all in their
// first group) and `groups` groups in total: a tall home and a tall menu.
async function loginWithDraftsAndGroups(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  drafts: number,
  groups: number,
): Promise<BusyUser> {
  const first = await seedLobbyDraft({
    page,
    openContext,
    players: 2,
    members: 0,
    prefix,
  });
  const seeded = {
    groupId: first.groupId,
    admin: {
      page: first.admin.page,
      name: first.admin.name,
      userId: first.admin.userId,
    },
    members: [],
  };
  const draftIds = [first.draftId];
  while (draftIds.length < drafts) {
    const next = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      group: seeded,
    });
    draftIds.push(next.draftId);
  }
  const all: GroupView[] = [await groupViaApi(page, first.groupId)];
  while (all.length < groups) {
    all.push(await createGroupViaApi(page));
  }
  return { drafts: draftIds, groups: all };
}

// The last group block of the menu, scrolled to the bottom edge of the
// drawer: the user scrolled just enough to see its «Invita amici».
async function lastBlockAtBottom(page: Page, groups: number): Promise<Locator> {
  const blocks = menuDialog(page).getByRole("group");
  await expect(blocks).toHaveCount(groups);
  const block = blocks.last();
  const invite = inviteButton(block);
  await expect(invite).toBeVisible();
  const drawer = await menuDialog(page).evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(
    drawer.scrollHeight,
    "the drawer is taller than the screen",
  ).toBeGreaterThan(drawer.clientHeight);
  await invite.evaluate((element) => {
    element.scrollIntoView({ block: "end" });
  });
  await expectOnScreen(invite, "«Invita amici» of the last group");
  const box = await invite.boundingBox();
  expect(
    Math.round((box?.y ?? 0) + (box?.height ?? 0)),
    "«Invita amici» near the bottom of the screen",
  ).toBeGreaterThan(PHONE_HEIGHT - 2 * TOUCH_MIN);
  return block;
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

    const group = await groupViaApi(viewer.page, runA.groupId);
    const menuPage = viewer.page;
    await menuPage.goto(`/g/${encodeURIComponent(group.id)}`);
    await expect(
      menuPage.getByRole("heading", { name: group.name }),
    ).toBeVisible();

    await openMenu(menuPage);
    const heading = draftsHeading(menuPage);
    await expect(heading).toBeVisible();
    const block = groupBlock(menuPage, group);
    await expect(block).toBeVisible();
    expect(
      await comesBefore(heading, block),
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
    expect(await comesBefore(rowC, block)).toBe(true);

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
    // The menu has loaded (the group block with its actions is there).
    const block = groupBlock(page, group);
    await expect(block).toBeVisible();
    await expect(newDraftButton(block)).toBeVisible();
    await page.waitForLoadState("networkidle");

    await expect(draftsHeading(page)).toHaveCount(0);
    await expect(menuDialog(page).locator('a[href^="/d/"]')).toHaveCount(0);
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M10-T3 group actions in the menu", () => {
  test("M10-T3-AC2: every group has name, «Nuovo draft», «Invita amici» and «Statistiche»", async ({
    page,
  }) => {
    const first = await loginWithGroup(page, "m10t3_groups");
    const second = await createGroupViaApi(page);
    const groups = [first, second];

    await page.goto("/");
    await openMenu(page);

    for (const group of groups) {
      const path = `/g/${encodeURIComponent(group.id)}`;
      const block = groupBlock(page, group);
      await expect(block, `block of ${group.name}`).toBeVisible();

      const name = block.getByRole("link", { name: group.name, exact: true });
      await expect(name).toBeVisible();
      await expect(name).toHaveAttribute("href", path);

      await expect(newDraftButton(block)).toBeVisible();
      await expect(inviteButton(block)).toBeVisible();

      const stats = block.getByRole("link", {
        name: `Statistiche di ${group.name}`,
        exact: true,
      });
      await expect(stats).toBeVisible();
      await expect(stats).toHaveText("Statistiche");
      await expect(stats).toHaveAttribute("href", `${path}/stats`);
    }

    // No other /g/ links in the menu: one name and one statistics per group.
    await expect(menuDialog(page).locator('a[href^="/g/"]')).toHaveCount(
      groups.length * 2,
    );
    // The M10-T2 navigation keeps its group and statistics links.
    await expect(menuNav(page)).toBeVisible();
    await expect(
      menuNav(page).getByRole("link", { name: "Home", exact: true }),
    ).toHaveAttribute("href", "/");
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M10-T3 new draft from the menu", () => {
  test("M10-T3-AC3: «Nuovo draft» in the menu creates the draft and opens its page with the menu closed", async ({
    page,
  }) => {
    const group = await loginWithGroup(page, "m10t3_newdraft");
    await page.goto("/");
    await openMenu(page);
    const block = groupBlock(page, group);
    await expect(block).toBeVisible();

    const created = page.waitForResponse((response) =>
      isPost(response, draftsPath(group)),
    );
    await newDraftButton(block).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const draft = (await response.json()) as { id: string };
    expect(draft.id).toBeTruthy();

    await page.waitForURL(`/d/${draft.id}`);
    await expectMenuClosed(page);

    const detail = await groupViaApi(page, group.id);
    expect(detail.drafts.map((d) => d.id)).toContain(draft.id);
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M10-T3 invite from the menu", () => {
  test("M10-T3-AC4: «Invita amici» passes a new invite link to navigator.share", async ({
    page,
  }) => {
    await page.addInitScript(SHARE_STUB);
    const group = await loginWithGroup(page, "m10t3_share");
    await page.goto(`/g/${encodeURIComponent(group.id)}`);
    await expectShareStub(page);
    await openMenu(page);
    const block = groupBlock(page, group);
    await expect(block).toBeVisible();

    const created = page.waitForResponse((response) =>
      isPost(response, invitesPath(group)),
    );
    await inviteButton(block).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const invite = (await response.json()) as InviteView;
    expect(invite.url).toMatch(INVITE_URL_PATTERN);

    await expect.poll(async () => (await shareCalls(page)).length).toBe(1);
    const calls = await shareCalls(page);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(invite.url);
    expect(calls[0]?.url).toMatch(INVITE_URL_PATTERN);

    // The menu stays open, with no error.
    await expect(menuDialog(page)).toBeVisible();
    await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
    await expect(block.getByRole("alert")).toHaveCount(0);
    await expect(menuDialog(page).getByRole("alert")).toHaveCount(0);
  });

  test("M10-T3-AC4: without navigator.share the link is copied and «Link copiato» shows", async ({
    page,
    context,
  }) => {
    await page.addInitScript(NO_SHARE);
    await grantClipboard(context);
    const group = await loginWithGroup(page, "m10t3_copy");
    await page.goto(`/g/${encodeURIComponent(group.id)}`);
    expect(await page.evaluate<boolean>("'share' in navigator")).toBe(false);

    await openMenu(page);
    const block = groupBlock(page, group);
    await expect(block).toBeVisible();

    const created = page.waitForResponse((response) =>
      isPost(response, invitesPath(group)),
    );
    await inviteButton(block).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const invite = (await response.json()) as InviteView;
    expect(invite.url).toMatch(INVITE_URL_PATTERN);

    await expect(block.getByText("Link copiato")).toBeVisible();
    const copied = await page.evaluate<string>(
      "navigator.clipboard.readText()",
    );
    expect(copied).toBe(invite.url);
    await expect(menuDialog(page)).toBeVisible();
  });

  test("M10-T3-AC4: an invite error stays visible in the menu", async ({
    page,
  }) => {
    await page.addInitScript(SHARE_STUB);
    const group = await loginWithGroup(page, "m10t3_inviteerr");
    let failed = 0;
    await page.route("**/api/groups/*/invites", async (route, request) => {
      if (request.method() !== "POST") {
        await route.fallback();
        return;
      }
      failed += 1;
      await route.fulfill({ status: 500, json: { error: "internal_error" } });
    });

    await page.goto(`/g/${encodeURIComponent(group.id)}`);
    await expectShareStub(page);
    await openMenu(page);
    const block = groupBlock(page, group);
    await expect(block).toBeVisible();

    await inviteButton(block).click();
    await expect(block.getByRole("alert")).toBeVisible();
    expect(failed).toBe(1);

    // The dialog stays open, the share sheet never opened.
    await expect(menuDialog(page)).toBeVisible();
    await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
    expect(await shareCalls(page)).toEqual([]);
  });

  test("M10-T3-AC4: «Link copiato» of the last group is on screen in a tall menu", async ({
    page,
    context,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS * 2);
    await page.addInitScript(NO_SHARE);
    await grantClipboard(context);
    const busy = await loginWithDraftsAndGroups(
      page,
      openContext,
      "m10t3_copytall",
      TALL_MENU_DRAFTS,
      TALL_MENU_GROUPS,
    );
    await page.goto(`/g/${encodeURIComponent(busy.groups[0]?.id ?? "")}`);
    expect(await page.evaluate<boolean>("'share' in navigator")).toBe(false);

    await openMenu(page);
    for (const draftId of busy.drafts) {
      await expect(draftRow(page, draftId)).toBeVisible();
    }
    const block = await lastBlockAtBottom(page, TALL_MENU_GROUPS);

    const created = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /^\/api\/groups\/[^/]+\/invites$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await inviteButton(block).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const invite = (await response.json()) as InviteView;
    expect(invite.url).toMatch(INVITE_URL_PATTERN);

    const copied = block.getByText("Link copiato");
    await expect(copied).toBeVisible();
    await expectOnScreen(copied, "«Link copiato»");
    expect(await page.evaluate<string>("navigator.clipboard.readText()")).toBe(
      invite.url,
    );
    await expect(menuDialog(page)).toBeVisible();
  });

  test("M10-T3-AC4: the invite error of the last group is on screen in a tall menu", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS * 2);
    await page.addInitScript(SHARE_STUB);
    const busy = await loginWithDraftsAndGroups(
      page,
      openContext,
      "m10t3_errtall",
      TALL_MENU_DRAFTS,
      TALL_MENU_GROUPS,
    );
    let failed = 0;
    await page.route("**/api/groups/*/invites", async (route, request) => {
      if (request.method() !== "POST") {
        await route.fallback();
        return;
      }
      failed += 1;
      await route.fulfill({ status: 500, json: { error: "internal_error" } });
    });

    await page.goto(`/g/${encodeURIComponent(busy.groups[0]?.id ?? "")}`);
    await expectShareStub(page);
    await openMenu(page);
    for (const draftId of busy.drafts) {
      await expect(draftRow(page, draftId)).toBeVisible();
    }
    const block = await lastBlockAtBottom(page, TALL_MENU_GROUPS);

    await inviteButton(block).click();
    const alert = block.getByRole("alert");
    await expect(alert).toBeVisible();
    expect(failed).toBe(1);
    await expectOnScreen(alert, "the invite error");

    await expect(menuDialog(page)).toBeVisible();
    await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
    expect(await shareCalls(page)).toEqual([]);
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M10-T3 create a group from the menu", () => {
  test("M10-T3-AC5: «Crea gruppo» opens the home form with the name field focused", async ({
    page,
  }) => {
    const group = await loginWithGroup(page, "m10t3_creategroup");

    const starts = [`/g/${encodeURIComponent(group.id)}`, "/"];
    for (const start of starts) {
      await page.goto(start);
      await openMenu(page);
      const link = createGroupLink(page);
      await expect(link, `«Crea gruppo» from ${start}`).toBeVisible();

      await link.click();
      await expect
        .poll(() => new URL(page.url()).pathname, `from ${start}`)
        .toBe("/");
      await expectMenuClosed(page);
      await expect(
        page.getByRole("heading", { name: "Nuovo gruppo", exact: true }),
      ).toBeVisible();
      const field = page.getByLabel("Nome del gruppo");
      await expect(field, `focused from ${start}`).toBeFocused();
      await expect(field).toBeInViewport();
    }
  });

  test("M10-T3-AC5: «Crea gruppo» focuses the name field again on every tap, without reloading", async ({
    page,
  }) => {
    const group = await loginWithGroup(page, "m10t3_createagain");
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Nuovo gruppo", exact: true }),
    ).toBeVisible();
    // Gone after a full reload: every tap below stays in the same page.
    await page.evaluate("window.__sameDocument = true");
    const field = page.getByLabel("Nome del gruppo");

    async function tapCreateGroup(round: string): Promise<void> {
      await openMenu(page);
      await createGroupLink(page).click();
      await expect.poll(() => new URL(page.url()).pathname, round).toBe("/");
      await expectMenuClosed(page);
      await expect(field, `focused, ${round}`).toBeFocused();
      await expect(field, `on screen, ${round}`).toBeInViewport();
      expect(
        await page.evaluate<boolean>("window.__sameDocument === true"),
        `no reload, ${round}`,
      ).toBe(true);
    }

    // The user leaves the field without typing.
    async function leaveField(): Promise<void> {
      await field.blur();
      await expect(field).not.toBeFocused();
      await page.evaluate("window.scrollTo(0, 0)");
    }

    await tapCreateGroup("first tap on the home");
    await leaveField();
    await tapCreateGroup("second tap on the home");
    await leaveField();
    await tapCreateGroup("third tap on the home");

    // Then to the group page through the menu, and back with «Crea gruppo».
    await leaveField();
    await openMenu(page);
    await groupBlock(page, group)
      .getByRole("link", { name: group.name, exact: true })
      .click();
    await page.waitForURL(`/g/${encodeURIComponent(group.id)}`);
    await expect(page.getByRole("heading", { name: group.name })).toBeVisible();
    await tapCreateGroup("from the group page");
    await leaveField();
    await tapCreateGroup("on the home after the group page");
  });

  test("M10-T3-AC5: the name field stays focused and on screen after the home lists load", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(FOUR_DRAFTS_TIMEOUT_MS);
    const busy = await loginWithDraftsAndGroups(
      page,
      openContext,
      "m10t3_createtall",
      TALL_HOME_DRAFTS,
      TALL_HOME_GROUPS,
    );
    const first = busy.groups[0];
    if (first === undefined) {
      throw new Error("no group");
    }
    await page.goto(`/g/${encodeURIComponent(first.id)}`);
    await expect(page.getByRole("heading", { name: first.name })).toBeVisible();

    await openMenu(page);
    await createGroupLink(page).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    await expectMenuClosed(page);

    // The home lists have loaded: every draft and every group.
    const myDrafts = page.getByRole("region", {
      name: "I tuoi draft",
      exact: true,
    });
    await expect(myDrafts).toBeVisible();
    await expect(myDrafts.getByRole("listitem")).toHaveCount(TALL_HOME_DRAFTS);
    for (const group of busy.groups) {
      await expect(
        page
          .getByRole("main")
          .getByRole("link", { name: group.name, exact: false }),
      ).toBeVisible();
    }
    await page.waitForLoadState("networkidle");

    const field = page.getByLabel("Nome del gruppo");
    await expect(field).toBeFocused();
    await expectOnScreen(field, "«Nome del gruppo»");
    await page.screenshot({ path: "test-results/m10-t3-ac5-tall-home.png" });
  });
});

// ---- AC6 ------------------------------------------------------------------

test.describe("M10-T3 menu layout", () => {
  test("M10-T3-AC6: no horizontal scroll, 44 px targets, Esc and «Chiudi» close the menu", async ({
    page,
    context,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    // Without Web Share, so «Link copiato» shows in the menu.
    await page.addInitScript(NO_SHARE);
    await grantClipboard(context);

    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      prefix: "m10t3_layout",
    });
    const first = await groupViaApi(page, lobby.groupId);
    const long = await createGroupViaApi(page, longGroupName());
    expect(long.name).toHaveLength(MAX_GROUP_NAME_LENGTH);
    expect(long.name).not.toContain(" ");

    await page.goto(`/g/${encodeURIComponent(first.id)}`);
    await openMenu(page);
    await expect(draftsHeading(page)).toBeVisible();
    await expect(draftRow(page, lobby.draftId)).toBeVisible();
    const longBlock = groupBlock(page, long);
    await expect(longBlock).toBeVisible();
    await expect(groupBlock(page, first)).toBeVisible();
    await expect(createGroupLink(page)).toBeVisible();

    await expectNoHorizontalScroll(page);
    await expectTappableHeights(page);

    // After «Link copiato» shows.
    await inviteButton(longBlock).click();
    await expect(longBlock.getByText("Link copiato")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTappableHeights(page);
    await page.screenshot({ path: "test-results/m10-t3-ac6-menu.png" });

    // Esc closes it and the focus goes back to ☰.
    await page.keyboard.press("Escape");
    await expectMenuClosedWithFocusBack(page);

    // «Chiudi» closes it and the focus goes back to ☰.
    await openMenu(page);
    await menuDialog(page)
      .getByRole("button", { name: "Chiudi", exact: true })
      .click();
    await expectMenuClosedWithFocusBack(page);
  });
});
