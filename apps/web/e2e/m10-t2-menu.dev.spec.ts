import type { Locator, Page } from "@playwright/test";
import {
  expect,
  loginAs,
  seedLobbyDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T2, Playwright project "dev": the ☰ menu on every
// page (D-052, D-066, D-038). No request leaves localhost. The content of the
// menu is tested in M10-T15-AC1 (m10-t15a-menu-pages.dev.spec.ts); the time
// zone moved to «Impostazioni» (M10-T15-AC8, M10-T2-AC2 superseded).
//
// UI contract (texts in Italian), logged in:
// - The header has a button named «Menu» (☰) with aria-haspopup="dialog"
//   and aria-expanded="false"|"true"; while the menu is open it has
//   aria-controls with the id of the dialog. The header has no «Esci»
//   button any more (avatar and name stay).
// - The menu is a modal <dialog> named «Menu» (aria-labelledby a heading
//   «Menu»), mounted only while open, on the right edge of the screen,
//   width min(320px, 85vw), full height. Focus goes to the X «Chiudi il
//   menu» when it opens. Esc, the X, a tap on the backdrop and a tap on a
//   link close it; after Esc / X / backdrop the focus is back on «Menu».
// - A button «Esci» that logs out (back to the home with «Entra con
//   Discord»).
// - Every link and button of the menu, and the «Menu» button, is at least
//   44 px tall.

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const DRAWER_MAX_WIDTH = 320;
const TOUCH_MIN = 44;
// The phone of every test is in Rome.
const PHONE_ZONE = "Europe/Rome";
// Seeding a draft through the API takes a while.
const TEST_TIMEOUT_MS = 120_000;

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };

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

function isPutMe(request: { method(): string; url(): string }): boolean {
  return (
    request.method() === "PUT" && new URL(request.url()).pathname === "/api/me"
  );
}

// Logs in and waits for the automatic PUT /api/me of the boot (D-038).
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

// The X of the menu (D-066).
function closeX(page: Page): Locator {
  return menuDialog(page).getByRole("button", {
    name: "Chiudi il menu",
    exact: true,
  });
}

function groupLink(page: Page, group: GroupView): Locator {
  return menuDialog(page).getByRole("link", { name: group.name, exact: true });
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
  await expect(
    dialog.getByRole("heading", { name: "Menu", exact: true }),
  ).toBeVisible();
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
    const label =
      (await target.getAttribute("aria-label")) ??
      (await target.textContent())?.trim() ??
      "";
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

// Opens the menu and closes it with the X, Esc and the backdrop: each time
// the focus is back on ☰.
async function expectEveryWayOut(page: Page, label: string): Promise<void> {
  await openMenu(page);
  // The X is focused when the menu opens.
  await expect(closeX(page), `X focused on ${label}`).toBeFocused();
  await expectDrawerOnTheRight(page);
  await expectTappableHeights(page);
  const x = await closeX(page).boundingBox();
  expect(x, `the X on ${label}`).not.toBeNull();
  expect(x?.width ?? 0, `X width on ${label}`).toBeGreaterThanOrEqual(
    TOUCH_MIN,
  );
  await expect(
    menuDialog(page).getByRole("button", { name: "Chiudi", exact: true }),
    `no «Chiudi» on ${label}`,
  ).toHaveCount(0);
  await page.screenshot({ path: `test-results/m10-t2-ac1-menu-${label}.png` });

  await closeX(page).click();
  await expectMenuClosedWithFocusBack(page);

  await openMenu(page);
  await expect(closeX(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expectMenuClosedWithFocusBack(page);

  await openMenu(page);
  await expect(closeX(page)).toBeFocused();
  await expectDrawerOnTheRight(page);
  await page.mouse.click(10, PHONE_HEIGHT / 2);
  await expectMenuClosedWithFocusBack(page);
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T2 menu on every page", () => {
  test("M10-T2-AC1: ☰ «Menu» opens an accessible drawer on the right; the X «Chiudi il menu», Esc and the backdrop close it on /, /g/:id and /d/:id", async ({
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
    const group = await groupViaApi(page, lobby.groupId);
    const groupPath = `/g/${encodeURIComponent(group.id)}`;
    const draftPath = `/d/${encodeURIComponent(lobby.draftId)}`;

    // ---- Home ----
    await page.goto("/");
    await expect(menuButton(page)).toBeVisible();
    // «Esci» moved from the header into the menu.
    await expect(
      page.getByRole("button", { name: "Esci", exact: true }),
    ).toHaveCount(0);
    await expectEveryWayOut(page, "home");

    // A link navigates and closes the menu.
    await openMenu(page);
    await groupLink(page, group).click();
    await page.waitForURL(groupPath);
    await expectMenuClosed(page);

    // ---- Group page ----
    await expect(page.getByRole("heading", { name: group.name })).toBeVisible();
    await expectEveryWayOut(page, "group");

    // ---- Draft page ----
    await page.goto(draftPath);
    await expectEveryWayOut(page, "draft");
    expect(new URL(page.url()).pathname).toBe(draftPath);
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
