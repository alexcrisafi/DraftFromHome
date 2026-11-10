import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  loginAs,
  seedRunningDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T33, Playwright project "dev": no ☰ menu any more
// (D-091, supersedes D-056 and the menu parts of D-066). No request leaves
// localhost.
//
// UI contract (texts in Italian):
// - No page has the ☰ button («Menu»), the dialog «Menu» or the ☰ glyph,
//   and the header has no button that opens a dialog.
// - Header (role banner), logged in: the link «DraftFromHome» → / and one
//   link → /impostazioni holding the avatar (.avatar) and the display name;
//   both at least 44 px tall.
// - /impostazioni ends with the button «Esci»: the last link or button of
//   <main>, below «Fuso orario». It logs out: back on / with «Entra con
//   Discord», GET /api/me answers 401, also after a reload.
// - Home, section «I tuoi playgroup»: its last link is «+ Crea playgroup»
//   → /gruppi/nuovo, below the playgroup links, with and without
//   playgroups. No «crealo dal menu» text.
// - The back links stay (M10-T15-AC14). At 390×844, with a 32-character
//   display name without spaces, no horizontal scroll and both header
//   links inside the screen.

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const TOUCH_MIN = 44;
const PHONE_ZONE = "Europe/Rome";
// Seeding a running draft through the API takes a while.
const SEED_TIMEOUT_MS = 120_000;
const SETTINGS_PATH = "/impostazioni";
const NEW_GROUP_PATH = "/gruppi/nuovo";
// 17 characters: the seeded admin is `<prefix>_admin_<8 hex>`, 32 in all,
// the longest dev-login name (^[a-z0-9_.]{2,32}$), without spaces.
const LONG_PREFIX = "m10t33_longname_x";
const LONG_NAME_LENGTH = 32;

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };

// ---- API through the page session -----------------------------------------

function uniqueGroupName(): string {
  return `Playgroup ${crypto.randomUUID().slice(0, 8)}`;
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

async function groupsLoadedHome(page: Page): Promise<void> {
  const loaded = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === "/api/groups",
  );
  await page.goto("/");
  await loaded;
  await expect(mainOf(page).getByText("Caricamento…")).toHaveCount(0);
}

// ---- Locators ---------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function banner(page: Page): Locator {
  return page.getByRole("banner");
}

function logoLink(page: Page): Locator {
  return banner(page).getByRole("link", {
    name: "DraftFromHome",
    exact: true,
  });
}

function avatarLink(page: Page): Locator {
  return banner(page).locator(`a[href="${SETTINGS_PATH}"]`);
}

function logoutButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Esci", exact: true });
}

function loginLink(page: Page): Locator {
  return page.getByRole("link", { name: "Entra con Discord" });
}

function h1(page: Page): Locator {
  return mainOf(page).getByRole("heading", { level: 1 });
}

function backLink(page: Page, name: string): Locator {
  return mainOf(page).getByRole("link", { name, exact: true });
}

function playgroupsSection(page: Page): Locator {
  return mainOf(page)
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "I tuoi playgroup", exact: true }),
    });
}

function createPlaygroupLink(page: Page): Locator {
  return playgroupsSection(page).getByRole("link", { name: /Crea playgroup/ });
}

function pathnameOf(page: Page): string {
  return new URL(page.url()).pathname;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function boxOf(target: Locator, label: string) {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box ?? { x: 0, y: 0, width: 0, height: 0 };
}

async function bodyText(page: Page): Promise<string> {
  return page.evaluate<string>("document.body.textContent ?? ''");
}

// ---- Shared checks ----------------------------------------------------------

// No ☰ button, no menu dialog, no ☰ glyph, no dialog opener in the header.
async function expectNoMenu(page: Page, label: string): Promise<void> {
  await expect(
    page.getByRole("button", { name: "Menu", exact: true }),
    `${label}: no ☰ «Menu» button`,
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Menu", exact: true }),
    `${label}: no menu dialog`,
  ).toHaveCount(0);
  await expect(
    page.locator("header [aria-haspopup]"),
    `${label}: no menu opener in the header`,
  ).toHaveCount(0);
  expect(await bodyText(page), `${label}: no ☰ glyph`).not.toContain("☰");
}

async function expectTall(target: Locator, label: string): Promise<void> {
  const box = await boxOf(target, label);
  expect(box.height, `${label}: height`).toBeGreaterThanOrEqual(TOUCH_MIN);
}

// The logo → / and the avatar with the name → /impostazioni, ≥ 44 px.
async function expectHeaderLinks(
  page: Page,
  displayName: string,
  label: string,
): Promise<void> {
  await expect(logoLink(page), `${label}: logo link`).toBeVisible();
  await expect(logoLink(page)).toHaveAttribute("href", "/");
  await expectTall(logoLink(page), `${label}: logo`);

  const avatar = avatarLink(page);
  await expect(avatar, `${label}: one avatar link`).toHaveCount(1);
  await expect(avatar, `${label}: avatar link`).toBeVisible();
  await expect(
    avatar.locator(".avatar"),
    `${label}: the avatar inside`,
  ).toHaveCount(1);
  await expect(avatar, `${label}: the name inside`).toContainText(displayName);
  await expect(avatar, `${label}: accessible name`).toHaveAccessibleName(
    new RegExp(escapeRegExp(displayName)),
  );
  await expectTall(avatar, `${label}: avatar link`);
}

// No horizontal scroll at 390 px; the header and its links fit the screen.
async function expectHeaderFits(page: Page, label: string): Promise<void> {
  const sizes = await page.evaluate<{ doc: number; body: number }>(
    "({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth })",
  );
  expect(sizes.doc, `${label}: page scroll width`).toBeLessThanOrEqual(
    PHONE_WIDTH,
  );
  expect(sizes.body, `${label}: body scroll width`).toBeLessThanOrEqual(
    PHONE_WIDTH,
  );
  const header = page.locator("header").first();
  const headerSizes = await header.evaluate((element) => ({
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }));
  expect(
    headerSizes.scroll,
    `${label}: header scroll width`,
  ).toBeLessThanOrEqual(headerSizes.client);
  for (const [what, target] of [
    ["logo", logoLink(page)],
    ["avatar link", avatarLink(page)],
  ] as const) {
    await expect(target, `${label}: ${what}`).toBeVisible();
    const box = await boxOf(target, `${label}: ${what}`);
    expect(box.x, `${label}: ${what} left`).toBeGreaterThanOrEqual(0);
    expect(
      Math.round(box.x + box.width),
      `${label}: ${what} right`,
    ).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T33 no ☰ menu", () => {
  test("M10-T33-AC1: no ☰ button and no menu panel on the home, playgroup, stats, draft, pick, pool, new playgroup and settings pages, nor logged out", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(SEED_TIMEOUT_MS);
    const run = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: "m10t33_nomenu",
    });
    const group = await groupViaApi(page, run.groupId);
    const g = `/g/${encodeURIComponent(group.id)}`;
    const d = `/d/${encodeURIComponent(run.draftId)}`;

    const pages: { path: string; ready: Locator }[] = [
      {
        path: "/",
        ready: mainOf(page).getByRole("heading", { name: "I tuoi playgroup" }),
      },
      { path: g, ready: h1(page) },
      {
        path: `${g}/stats`,
        ready: backLink(page, `Torna al playgroup ${group.name}`),
      },
      { path: d, ready: backLink(page, `Torna al playgroup ${group.name}`) },
      { path: `${d}/pick`, ready: backLink(page, "Torna al tavolo") },
      { path: `${d}/pool`, ready: backLink(page, "Torna al tavolo") },
      { path: NEW_GROUP_PATH, ready: h1(page) },
      { path: SETTINGS_PATH, ready: h1(page) },
    ];
    for (const { path, ready } of pages) {
      await page.goto(path);
      await expect(ready, `${path} is ready`).toBeVisible();
      await expect(logoLink(page)).toBeVisible();
      await expectNoMenu(page, path);
    }
    await page.goto(`${d}/pick`);
    await expect(backLink(page, "Torna al tavolo")).toBeVisible();
    await page.screenshot({ path: "test-results/m10-t33-ac1-pick.png" });

    // Logged out.
    const anon = await (await openContext()).newPage();
    await anon.goto("/");
    await expect(loginLink(anon)).toBeVisible();
    await expectNoMenu(anon, "logged out home");
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M10-T33 header links", () => {
  test("M10-T33-AC2: the logo «DraftFromHome» links to the home and the avatar with the name links to «Impostazioni», both ≥ 44 px", async ({
    page,
  }) => {
    const user = uniqueUserName("m10t33_header");
    const name = displayNameOf(user);
    await loginAs(page, user);
    const group = await createGroupViaApi(page);
    const g = `/g/${encodeURIComponent(group.id)}`;

    await groupsLoadedHome(page);
    await expectHeaderLinks(page, name, "home");
    await page.screenshot({ path: "test-results/m10-t33-ac2-header.png" });

    // The avatar opens «Impostazioni» from the home.
    await avatarLink(page).click();
    await expect.poll(() => pathnameOf(page)).toBe(SETTINGS_PATH);
    await expect(h1(page)).toHaveText("Impostazioni");
    await expectHeaderLinks(page, name, "settings");

    // The logo goes back to the home.
    await logoLink(page).click();
    await expect.poll(() => pathnameOf(page)).toBe("/");
    await expect(
      mainOf(page).getByRole("heading", { name: "I tuoi playgroup" }),
    ).toBeVisible();

    // From the playgroup page too.
    await page.goto(g);
    await expect(h1(page)).toHaveText(group.name);
    await expectHeaderLinks(page, name, "playgroup page");
    await avatarLink(page).click();
    await expect.poll(() => pathnameOf(page)).toBe(SETTINGS_PATH);
    await expect(h1(page)).toHaveText("Impostazioni");
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M10-T33 logout from «Impostazioni»", () => {
  test("M10-T33-AC3: «Esci» at the bottom of «Impostazioni» ends the session", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t33_logout"));
    const me = await page.request.get("/api/me");
    expect(me.status(), "logged in first").toBe(200);

    await page.goto(SETTINGS_PATH);
    await expect(h1(page)).toHaveText("Impostazioni");
    const esci = logoutButton(page);
    await expect(esci).toBeVisible();
    await expectTall(esci, "«Esci»");
    // At the bottom: the last link or button of the page, below the zone.
    const lastTarget = mainOf(page).locator("a, button").last();
    await expect(lastTarget, "«Esci» is the last button").toHaveText("Esci");
    const zone = mainOf(page).getByText(/^Fuso orario: /);
    await expect(zone).toBeVisible();
    const zoneBox = await boxOf(zone, "«Fuso orario»");
    const esciBox = await boxOf(esci, "«Esci»");
    expect(esciBox.y, "«Esci» below «Fuso orario»").toBeGreaterThan(
      zoneBox.y + zoneBox.height - 1,
    );
    await page.screenshot({ path: "test-results/m10-t33-ac3-settings.png" });

    const logoutPost = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/auth/logout",
    );
    await esci.click();
    await logoutPost;

    await expect.poll(() => pathnameOf(page)).toBe("/");
    await expect(loginLink(page)).toBeVisible();
    await expect(avatarLink(page)).toHaveCount(0);

    const after = await page.request.get("/api/me");
    expect(after.status(), "the session is over").toBe(401);

    // Still logged out after a reload, and «Impostazioni» asks to log in.
    await page.reload();
    await expect(loginLink(page)).toBeVisible();
    await page.goto(SETTINGS_PATH);
    await expect(loginLink(page)).toBeVisible();
    await expect(logoutButton(page)).toHaveCount(0);
    expect((await page.request.get("/api/me")).status()).toBe(401);
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M10-T33 «+ Crea playgroup» in the home", () => {
  async function expectCreateLinkLast(page: Page): Promise<Locator> {
    const link = createPlaygroupLink(page);
    await expect(link, "one «+ Crea playgroup»").toHaveCount(1);
    await expect(link).toBeVisible();
    await expect(link).toHaveText(/^\s*\+\s*Crea playgroup\s*$/);
    await expect(link).toHaveAttribute("href", NEW_GROUP_PATH);
    await expect(
      playgroupsSection(page).locator("a").last(),
      "«+ Crea playgroup» ends «I tuoi playgroup»",
    ).toHaveAttribute("href", NEW_GROUP_PATH);
    const text = await bodyText(page);
    expect(text, "no «crealo dal menu»").not.toContain("crealo dal menu");
    expect(text, "no ☰").not.toContain("☰");
    return link;
  }

  test("M10-T33-AC4: with playgroups «I tuoi playgroup» ends with «+ Crea playgroup» → /gruppi/nuovo", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t33_create"));
    const first = await createGroupViaApi(page);
    const second = await createGroupViaApi(page);
    await groupsLoadedHome(page);

    const section = playgroupsSection(page);
    const link = await expectCreateLinkLast(page);
    const linkBox = await boxOf(link, "«+ Crea playgroup»");
    for (const group of [first, second]) {
      const groupLink = section.locator(
        `a[href="/g/${encodeURIComponent(group.id)}"]`,
      );
      await expect(groupLink).toBeVisible();
      const box = await boxOf(groupLink, group.name);
      expect(linkBox.y, `below «${group.name}»`).toBeGreaterThan(box.y);
    }
    await page.screenshot({ path: "test-results/m10-t33-ac4-home.png" });

    await link.click();
    await expect.poll(() => pathnameOf(page)).toBe(NEW_GROUP_PATH);
    await expect(h1(page)).toHaveText("Nuovo playgroup");
  });

  test("M10-T33-AC4: without playgroups «+ Crea playgroup» is there and «crealo dal menu» is gone", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t33_empty"));
    await groupsLoadedHome(page);
    const groups = await page.request.get("/api/groups");
    expect(await groups.json()).toEqual([]);

    const link = await expectCreateLinkLast(page);
    await page.screenshot({ path: "test-results/m10-t33-ac4-empty.png" });

    await link.click();
    await expect.poll(() => pathnameOf(page)).toBe(NEW_GROUP_PATH);
    await expect(h1(page)).toHaveText("Nuovo playgroup");
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M10-T33 back links and a long name", () => {
  test("M10-T33-AC5: the back links stay; at 390×844 the header has no horizontal scroll with a 32-character name", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(SEED_TIMEOUT_MS);
    expect(page.viewportSize()).toEqual({
      width: PHONE_WIDTH,
      height: PHONE_HEIGHT,
    });
    const run = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: LONG_PREFIX,
    });
    expect(run.admin.name).toHaveLength(LONG_NAME_LENGTH);
    expect(run.admin.name).not.toContain(" ");
    const name = displayNameOf(run.admin.name);
    const group = await groupViaApi(page, run.groupId);
    const g = `/g/${encodeURIComponent(group.id)}`;
    const d = `/d/${encodeURIComponent(run.draftId)}`;
    const toGroup = `Torna al playgroup ${group.name}`;

    const cases: {
      path: string;
      back?: { name: string; href: string };
      ready: Locator;
    }[] = [
      {
        path: "/",
        ready: mainOf(page).getByRole("heading", { name: "I tuoi playgroup" }),
      },
      {
        path: g,
        back: { name: "Torna alla home", href: "/" },
        ready: h1(page),
      },
      {
        path: `${g}/stats`,
        back: { name: toGroup, href: g },
        ready: backLink(page, toGroup),
      },
      {
        path: d,
        back: { name: toGroup, href: g },
        ready: backLink(page, toGroup),
      },
      {
        path: `${d}/pick`,
        back: { name: "Torna al tavolo", href: d },
        ready: backLink(page, "Torna al tavolo"),
      },
      {
        path: SETTINGS_PATH,
        back: { name: "Torna alla home", href: "/" },
        ready: h1(page),
      },
    ];
    for (const { path, back, ready } of cases) {
      await page.goto(path);
      await expect(ready, `${path} is ready`).toBeVisible();
      if (back !== undefined) {
        const link = backLink(page, back.name);
        await expect(link, `${path}: back link «${back.name}»`).toBeVisible();
        await expect(link).toHaveAttribute("href", back.href);
      }
      await expect(avatarLink(page), `${path}: the name`).toContainText(name);
      await expectHeaderFits(page, path);
    }
    await page.goto(`${d}/pick`);
    await expect(backLink(page, "Torna al tavolo")).toBeVisible();
    await page.screenshot({ path: "test-results/m10-t33-ac5-pick-long.png" });

    // The back link of the table still leads to the playgroup.
    await page.goto(d);
    await backLink(page, toGroup).click();
    await expect.poll(() => pathnameOf(page)).toBe(g);
    await expect(h1(page)).toHaveText(group.name);
  });
});
