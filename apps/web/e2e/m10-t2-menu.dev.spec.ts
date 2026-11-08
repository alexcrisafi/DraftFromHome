import type { Locator, Page } from "@playwright/test";
import {
  expect,
  loginAs,
  seedLobbyDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T2, Playwright project "dev": the ☰ menu on every
// page (D-052, A-040, D-038). No request leaves localhost.
//
// UI contract (texts in Italian), logged in:
// - The header has a button named «Menu» (☰) with aria-haspopup="dialog"
//   and aria-expanded="false"|"true"; while the menu is open it has
//   aria-controls with the id of the dialog. The header has no «Esci»
//   button any more (avatar and name stay).
// - The menu is a modal <dialog> named «Menu» (aria-labelledby a heading
//   «Menu»), mounted only while open, on the right edge of the screen,
//   width min(320px, 85vw), full height. Focus goes to «Chiudi» when it
//   opens. Esc, «Chiudi», a tap on the backdrop and a tap on a link close
//   it; after Esc / «Chiudi» / backdrop the focus is back on «Menu».
// - Inside: <nav aria-label="Menu principale"> with
//     «Home»                         → /
//     one link per group, named with the group name → /g/<id>
//     one link per group, named «Statistiche di <group name>» → /g/<id>/stats
//   and aria-current="page" on the link of the current page.
// - «Fuso orario: <saved IANA zone>» and, only when the zone of the phone
//   differs, a button «Usa il fuso di questo telefono (<phone zone>)» that
//   saves it with PUT /api/me (A-040).
// - A button «Esci» that logs out (back to the home with «Entra con
//   Discord»).
// - Every link and button of the menu, and the «Menu» button, is at least
//   44 px tall.

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const DRAWER_MAX_WIDTH = 320;
const TOUCH_MIN = 44;
// The phone of every test is in Rome; the user's zone is set by hand.
const PHONE_ZONE = "Europe/Rome";
const OTHER_ZONE = "America/New_York";
// Seeding a draft through the API takes a while.
const TEST_TIMEOUT_MS = 120_000;

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };
type MeView = { id: string; timezone: string };

function uniqueGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

async function createGroupViaApi(page: Page): Promise<GroupView> {
  const res = await page.request.post("/api/groups", {
    data: { name: uniqueGroupName() },
  });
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

async function meViaApi(page: Page): Promise<MeView> {
  const res = await page.request.get("/api/me");
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as MeView;
}

function isPutMe(request: { method(): string; url(): string }): boolean {
  return (
    request.method() === "PUT" && new URL(request.url()).pathname === "/api/me"
  );
}

// Logs in and waits for the automatic PUT /api/me of the boot (D-038), so it
// cannot overwrite a zone the test saves afterwards.
async function loginAndSyncZone(page: Page, prefix: string): Promise<void> {
  const synced = page.waitForResponse((response) =>
    isPutMe(response.request()),
  );
  await loginAs(page, uniqueUserName(prefix));
  expect((await synced).status()).toBe(200);
}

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

function groupLink(page: Page, group: GroupView): Locator {
  return menuNav(page).getByRole("link", { name: group.name, exact: true });
}

function statsLink(page: Page, group: GroupView): Locator {
  return menuNav(page).getByRole("link", {
    name: `Statistiche di ${group.name}`,
    exact: true,
  });
}

function zoneText(page: Page, zone: string): Locator {
  return menuDialog(page).getByText(`Fuso orario: ${zone}`, { exact: true });
}

function usePhoneZoneButton(page: Page, zone: string): Locator {
  return menuDialog(page).getByRole("button", {
    name: `Usa il fuso di questo telefono (${zone})`,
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
  const dialogId = await dialog.getAttribute("id");
  expect(dialogId, "the dialog has an id for aria-controls").toBeTruthy();
  await expect(button).toHaveAttribute("aria-controls", dialogId ?? "");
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

// The drawer hugs the right edge, full height, at most 320 px wide.
async function expectDrawerOnTheRight(page: Page): Promise<void> {
  const dialog = menuDialog(page);
  // Waits for the end of any slide-in animation.
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box === null ? null : Math.round(box.x + box.width);
    })
    .toBe(PHONE_WIDTH);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  expect(box.x, "the drawer leaves the left part visible").toBeGreaterThan(0);
  expect(box.width).toBeLessThanOrEqual(DRAWER_MAX_WIDTH + 1);
  expect(box.x + box.width / 2, "drawer in the right half").toBeGreaterThan(
    PHONE_WIDTH / 2,
  );
  expect(Math.round(box.y)).toBe(0);
  expect(Math.round(box.height)).toBe(PHONE_HEIGHT);
}

// The full content of the menu for a user in `groups`, with the saved zone
// equal to the phone zone.
async function expectMenuContent(
  page: Page,
  groups: readonly GroupView[],
): Promise<void> {
  const dialog = menuDialog(page);
  await expect(
    dialog.getByRole("heading", { name: "Menu", exact: true }),
  ).toBeVisible();
  await expect(menuNav(page)).toBeVisible();

  const home = menuNav(page).getByRole("link", { name: "Home", exact: true });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/");

  // One row per group and one statistics link per group, nothing more.
  await expect(menuNav(page).locator('a[href^="/g/"]')).toHaveCount(
    groups.length * 2,
  );
  await expect(menuNav(page).locator('a[href$="/stats"]')).toHaveCount(
    groups.length,
  );
  for (const group of groups) {
    const link = groupLink(page, group);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute(
      "href",
      `/g/${encodeURIComponent(group.id)}`,
    );
    const stats = statsLink(page, group);
    await expect(stats).toBeVisible();
    await expect(stats).toHaveAttribute(
      "href",
      `/g/${encodeURIComponent(group.id)}/stats`,
    );
  }

  await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /^Usa il fuso di questo telefono/ }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Esci", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Chiudi", exact: true }),
  ).toBeVisible();
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T2 menu on every page", () => {
  test("M10-T2-AC1: ☰ «Menu» opens an accessible drawer on the right with Home, groups, statistics, time zone and «Esci» on /, /g/:id and /d/:id", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);

    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      prefix: "m10t2_menu",
    });
    const first = await groupViaApi(page, lobby.groupId);
    const second = await createGroupViaApi(page);
    const groups = [first, second];
    const firstPath = `/g/${encodeURIComponent(first.id)}`;
    const draftPath = `/d/${encodeURIComponent(lobby.draftId)}`;

    // ---- Home ----
    await page.goto("/");
    await expect(menuButton(page)).toBeVisible();
    // «Esci» moved from the header into the menu.
    await expect(
      page.getByRole("button", { name: "Esci", exact: true }),
    ).toHaveCount(0);

    await openMenu(page);
    await expect(
      menuDialog(page).getByRole("button", { name: "Chiudi", exact: true }),
    ).toBeFocused();
    await expectMenuContent(page, groups);
    await expect(
      menuNav(page).getByRole("link", { name: "Home", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expectTappableHeights(page);
    await expectDrawerOnTheRight(page);
    await page.screenshot({ path: "test-results/m10-t2-ac1-menu-home.png" });

    // Esc closes it and the focus goes back to ☰.
    await page.keyboard.press("Escape");
    await expectMenuClosedWithFocusBack(page);

    // «Chiudi» closes it and the focus goes back to ☰.
    await openMenu(page);
    await menuDialog(page)
      .getByRole("button", { name: "Chiudi", exact: true })
      .click();
    await expectMenuClosedWithFocusBack(page);

    // A tap on the backdrop (left of the drawer) closes it.
    await openMenu(page);
    await expectDrawerOnTheRight(page);
    await page.mouse.click(10, PHONE_HEIGHT / 2);
    await expectMenuClosedWithFocusBack(page);

    // A link navigates and closes the menu.
    await openMenu(page);
    await groupLink(page, first).click();
    await page.waitForURL(firstPath);
    await expectMenuClosed(page);

    // ---- Group page ----
    await expect(page.getByRole("heading", { name: first.name })).toBeVisible();
    await openMenu(page);
    await expectMenuContent(page, groups);
    await expect(groupLink(page, first)).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      menuNav(page).getByRole("link", { name: "Home", exact: true }),
    ).not.toHaveAttribute("aria-current", "page");
    await expectTappableHeights(page);
    await expectDrawerOnTheRight(page);
    await page.screenshot({ path: "test-results/m10-t2-ac1-menu-group.png" });
    await page.keyboard.press("Escape");
    await expectMenuClosedWithFocusBack(page);

    // ---- Draft page ----
    await page.goto(draftPath);
    await openMenu(page);
    await expectMenuContent(page, groups);
    await expectTappableHeights(page);
    await expectDrawerOnTheRight(page);
    await page.screenshot({ path: "test-results/m10-t2-ac1-menu-draft.png" });
    await menuDialog(page)
      .getByRole("button", { name: "Chiudi", exact: true })
      .click();
    await expectMenuClosedWithFocusBack(page);

    // The statistics link navigates and closes the menu.
    await openMenu(page);
    await statsLink(page, second).click();
    await page.waitForURL(`/g/${encodeURIComponent(second.id)}/stats`);
    await expectMenuClosed(page);
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M10-T2 time zone in the menu", () => {
  test("M10-T2-AC2: the menu shows the saved zone and «Usa il fuso di questo telefono» saves the phone zone", async ({
    page,
  }) => {
    await loginAndSyncZone(page, "m10t2_zone");
    expect((await meViaApi(page)).timezone).toBe(PHONE_ZONE);

    // The zone saved elsewhere (another phone) differs from this phone.
    const put = await page.request.put("/api/me", {
      data: { timezone: OTHER_ZONE },
    });
    expect(put.status(), await put.text()).toBe(200);

    // The tab already sent its zone once (sessionStorage, D-038): the reload
    // must not send it again, or the saved zone would change by itself.
    const automaticPuts: string[] = [];
    page.on("request", (request) => {
      if (isPutMe(request)) {
        automaticPuts.push(request.postData() ?? "");
      }
    });
    await page.reload();
    await expect(menuButton(page)).toBeVisible();
    expect(automaticPuts, "no automatic PUT /api/me after reload").toEqual([]);
    expect((await meViaApi(page)).timezone).toBe(OTHER_ZONE);

    // The menu shows the saved zone and offers the phone zone.
    await openMenu(page);
    await expect(zoneText(page, OTHER_ZONE)).toBeVisible();
    const usePhone = usePhoneZoneButton(page, PHONE_ZONE);
    await expect(usePhone).toBeVisible();
    await expectTappableHeights(page);
    await page.screenshot({ path: "test-results/m10-t2-ac2-zone.png" });

    const saved = page.waitForResponse((response) =>
      isPutMe(response.request()),
    );
    await usePhone.click();
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({
      timezone: PHONE_ZONE,
    });

    await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
    await expect(zoneText(page, OTHER_ZONE)).toHaveCount(0);
    await expect(
      menuDialog(page).getByRole("button", {
        name: /^Usa il fuso di questo telefono/,
      }),
    ).toHaveCount(0);
    expect((await meViaApi(page)).timezone).toBe(PHONE_ZONE);

    // Still the saved zone after closing and reopening the menu.
    await page.keyboard.press("Escape");
    await expectMenuClosedWithFocusBack(page);
    await openMenu(page);
    await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M10-T2 logout from the menu", () => {
  test("M10-T2-AC3: «Esci» in the menu ends the session", async ({ page }) => {
    await loginAndSyncZone(page, "m10t2_logout");
    const group = await createGroupViaApi(page);
    await page.goto(`/g/${encodeURIComponent(group.id)}`);
    await expect(page.getByRole("heading", { name: group.name })).toBeVisible();

    await openMenu(page);
    await menuDialog(page)
      .getByRole("button", { name: "Esci", exact: true })
      .click();

    await page.waitForURL("/");
    await expect(
      page.getByRole("link", { name: "Entra con Discord" }),
    ).toBeVisible();
    await expect(menuButton(page)).toHaveCount(0);
    await expect(menuDialog(page)).toHaveCount(0);

    const me = await page.request.get("/api/me");
    expect(me.status()).toBe(401);

    // Still logged out after a reload.
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Entra con Discord" }),
    ).toBeVisible();
    await expect(menuButton(page)).toHaveCount(0);
  });
});
