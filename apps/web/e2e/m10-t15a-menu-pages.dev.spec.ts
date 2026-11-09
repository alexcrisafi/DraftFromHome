import type { Locator, Page, Request } from "@playwright/test";
import {
  expect,
  loginAs,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M10-T15 part a, Playwright project "dev": a menu made
// of navigation rows only, the new pages «Nuovo playgroup» (/gruppi/nuovo)
// and «Impostazioni» (/impostazioni), and the new order of the playgroup
// page (D-065, D-066, D-067, A-040, A-041, A-066). No request leaves
// localhost.
//
// UI contract (texts in Italian):
// - The dialog «Menu» holds only links, in this order: «Home» → /;
//   «Draft in corso» (heading + one link per draft, when there are drafts,
//   as M10-T3-AC1); the heading «Playgroup» (also with no playgroups), one
//   link per playgroup named with its name → /g/<id>, then «Crea playgroup»
//   → /gruppi/nuovo; «Impostazioni» → /impostazioni. At the bottom the
//   button «Esci», the last button of the dialog. («I miei cubi» → /cubi of
//   M10-T7 is ignored by these tests.)
// - No «Nuovo draft», «Invita amici», «Statistiche», textbox, «Crea» nor
//   time zone in the menu; no link to /g/<id>/stats. Opening the menu and
//   tapping a row sends no POST nor PUT.
// - Every row is one link as wide as the menu, ≥ 44 px tall, same colour
//   (rows not of the current page) and same font weight, with an
//   aria-hidden «›» on its right. «Crea playgroup» has an aria-hidden «+» on
//   its left; its accessible name is exactly «Crea playgroup». The row of
//   the current page has aria-current="page". A tap opens the page and
//   closes the menu.
// - Top right of the menu, a button with accessible name «Chiudi il menu»
//   (≥ 44×44), focused when the menu opens. It, Esc and a tap on the
//   backdrop close the menu, focus back on ☰. No button «Chiudi».
// - /gruppi/nuovo: h1 «Nuovo playgroup», textbox «Nome del playgroup»
//   (maxlength 60, focused), button «Crea». «Crea» or Enter: POST
//   /api/groups with the trimmed name, then /g/<id> replaces the form in
//   the history. Errors are role="alert": «Scrivi un nome per il
//   playgroup.» (no request) and «Non è stato possibile creare il
//   playgroup. Riprova.» (page, name kept). «Crea» disabled while sending.
// - /impostazioni: h1 «Impostazioni», the section «Fuso orario» with
//   «Fuso orario: <saved>» and, only when the phone zone differs, «Usa il
//   fuso di questo telefono (<zone>)» (PUT /api/me); error «Non è stato
//   possibile salvare il fuso orario.».
// - Without a session both pages show «Entra con Discord» and come back
//   after the login (D-038).
// - /g/<id>: h1, «Draft» with «Nuovo draft», the link «Statistiche»,
//   «Membri (N)», «Invita amici», «Canale Discord» last. After «Crea link
//   d'invito», with navigator.share, a «Condividi» button next to «Copia
//   link» (A-041).

const BASE_URL = "http://localhost:5173";
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const TOUCH_MIN = 44;
// The phone of every test is in Rome; another saved zone is set by hand.
const PHONE_ZONE = "Europe/Rome";
// A canonical IANA name: the Worker canonicalises zones with Intl.
const OTHER_ZONE = "Asia/Tokyo";
// Same limit as the Worker (D-035).
const MAX_GROUP_NAME_LENGTH = 60;
// Seeding a draft through the API takes a while.
const ONE_DRAFT_TIMEOUT_MS = 120_000;
// The X sits in the top right corner of the drawer, within its padding.
const CORNER_SLACK = 32;
// The rows fill the menu, apart from the side padding of the drawer.
const DRAWER_SIDE_PADDING_MAX = 24;

const NEW_GROUP_PATH = "/gruppi/nuovo";
const SETTINGS_PATH = "/impostazioni";
const CUBES_PATH = "/cubi";
const UUID_GROUP_PATH =
  /^\/g\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INVITE_URL_PATTERN =
  /^http:\/\/localhost:5173\/invite\/[A-Za-z0-9_-]{43}$/;

const EMPTY_NAME_ERROR = "Scrivi un nome per il playgroup.";
const CREATE_ERROR = "Non è stato possibile creare il playgroup. Riprova.";
const ZONE_ERROR = "Non è stato possibile salvare il fuso orario.";
const MANUAL_COPY_TEXT = "Copia il link a mano: è già selezionato.";

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };
type GroupDetail = GroupView & {
  members: unknown[];
  drafts: { id: string }[];
};
type MeView = { id: string; timezone: string };
type InviteView = { token: string; url: string; expiresAt: number };
type ShareCall = { url?: string; text?: string; title?: string };
type Box = { x: number; y: number; width: number; height: number };

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageStyle = { getPropertyValue(property: string): string };
type PageRect = { top: number; width: number; height: number };
type PageWindow = {
  getComputedStyle(target: unknown): PageStyle;
  document: {
    createRange(): {
      selectNodeContents(node: unknown): void;
      getClientRects(): ArrayLike<PageRect>;
    };
  };
};
type PageInput = {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  scrollWidth: number;
  clientWidth: number;
};

// ---- API through the page session -----------------------------------------

function uniqueGroupName(): string {
  return `Playgroup ${crypto.randomUUID().slice(0, 8)}`;
}

// A playgroup name of 60 characters without spaces.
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

async function groupsViaApi(page: Page): Promise<GroupView[]> {
  const res = await page.request.get("/api/groups");
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupView[];
}

async function meViaApi(page: Page): Promise<MeView> {
  const res = await page.request.get("/api/me");
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as MeView;
}

async function saveZoneViaApi(page: Page, timezone: string): Promise<void> {
  const res = await page.request.put("/api/me", { data: { timezone } });
  expect(res.status(), await res.text()).toBe(200);
}

function pathOf(url: string): string {
  return new URL(url).pathname;
}

function pathnameOf(page: Page): string {
  return pathOf(page.url());
}

function groupPath(group: GroupView): string {
  return `/g/${encodeURIComponent(group.id)}`;
}

function apiGroupPath(group: GroupView): string {
  return `/api/groups/${encodeURIComponent(group.id)}`;
}

function isPutMe(request: Request): boolean {
  return request.method() === "PUT" && pathOf(request.url()) === "/api/me";
}

function isCreateGroup(request: Request): boolean {
  return request.method() === "POST" && pathOf(request.url()) === "/api/groups";
}

// Every POST /api/groups the page sends from now on.
function recordCreateGroupPosts(page: Page): Request[] {
  const seen: Request[] = [];
  page.on("request", (request) => {
    if (isCreateGroup(request)) {
      seen.push(request);
    }
  });
  return seen;
}

// Every POST and PUT the page sends from now on, as «METHOD /path».
function recordWrites(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const method = request.method();
    if (method === "POST" || method === "PUT") {
      seen.push(`${method} ${pathOf(request.url())}`);
    }
  });
  return seen;
}

// Logs in and waits for the automatic PUT /api/me of the boot (D-038): it
// is not caused by the menu, and it cannot overwrite a zone saved later.
async function loginAndSyncZone(page: Page, prefix: string): Promise<void> {
  const synced = page.waitForResponse((response) =>
    isPutMe(response.request()),
  );
  await loginAs(page, uniqueUserName(prefix));
  expect((await synced).status()).toBe(200);
}

// ---- Locators ---------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

function closeX(page: Page): Locator {
  return menuDialog(page).getByRole("button", {
    name: "Chiudi il menu",
    exact: true,
  });
}

function menuRows(page: Page): Locator {
  return menuDialog(page).locator("a");
}

function homeRow(page: Page): Locator {
  return menuDialog(page).getByRole("link", { name: "Home", exact: true });
}

function groupRow(page: Page, group: GroupView): Locator {
  return menuDialog(page).getByRole("link", { name: group.name, exact: true });
}

function createGroupRow(page: Page): Locator {
  return menuDialog(page).getByRole("link", {
    name: "Crea playgroup",
    exact: true,
  });
}

function settingsRow(page: Page): Locator {
  return menuDialog(page).getByRole("link", {
    name: "Impostazioni",
    exact: true,
  });
}

function draftRow(page: Page, draftId: string): Locator {
  return menuDialog(page).locator(
    `a[href="/d/${draftId}"], a[href^="/d/${draftId}/"]`,
  );
}

function playgroupHeading(page: Page): Locator {
  return menuDialog(page).getByRole("heading", {
    name: "Playgroup",
    exact: true,
  });
}

function draftsHeading(page: Page): Locator {
  return menuDialog(page).getByRole("heading", {
    name: "Draft in corso",
    exact: true,
  });
}

function logoutButton(page: Page): Locator {
  return menuDialog(page).getByRole("button", { name: "Esci", exact: true });
}

function nameField(page: Page): Locator {
  return mainOf(page).getByRole("textbox", {
    name: "Nome del playgroup",
    exact: true,
  });
}

function createButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Crea", exact: true });
}

function mainAlert(page: Page, text: string): Locator {
  return mainOf(page).getByRole("alert").filter({ hasText: text });
}

function zoneText(page: Page, zone: string): Locator {
  return mainOf(page).getByText(`Fuso orario: ${zone}`, { exact: true });
}

function usePhoneZoneButton(page: Page): Locator {
  return mainOf(page).getByRole("button", {
    name: /^Usa il fuso di questo telefono/,
  });
}

function loginLink(page: Page): Locator {
  return page.getByRole("link", { name: "Entra con Discord" });
}

// ---- Menu helpers -----------------------------------------------------------

async function openMenu(page: Page): Promise<Locator> {
  const button = menuButton(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  const dialog = menuDialog(page);
  await expect(dialog).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(homeRow(page)).toBeVisible();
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

async function boxOf(target: Locator, label: string): Promise<Box> {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box ?? { x: 0, y: 0, width: 0, height: 0 };
}

// The slide-in animation of the drawer has ended: its right edge is on the
// right edge of the screen.
async function waitForDrawer(page: Page): Promise<Box> {
  const dialog = menuDialog(page);
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box === null ? null : Math.round(box.x + box.width);
    })
    .toBe(PHONE_WIDTH);
  return boxOf(dialog, "the drawer");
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

// The hrefs of the menu rows in document order, without «I miei cubi»
// (M10-T7, not part of this task).
async function rowHrefs(page: Page): Promise<string[]> {
  const hrefs = await menuRows(page).evaluateAll((links) =>
    links.map((link) => link.getAttribute("href") ?? ""),
  );
  return hrefs.filter((href) => href !== CUBES_PATH);
}

async function computedStyle(
  locator: Locator,
  property: string,
): Promise<string> {
  return locator.evaluate(
    (element, name) =>
      (globalThis as unknown as PageWindow)
        .getComputedStyle(element)
        .getPropertyValue(name),
    property,
  );
}

// How many lines the text of the element takes.
async function lineCount(target: Locator): Promise<number> {
  return target.evaluate((element) => {
    const range = (globalThis as unknown as PageWindow).document.createRange();
    range.selectNodeContents(element);
    const tops = new Set<number>();
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width > 0 && rect.height > 0) {
        tops.add(Math.round(rect.top));
      }
    }
    return tops.size;
  });
}

// No horizontal scroll in `container` nor in the page, and every link,
// button and field of `container` inside the screen width.
async function expectNoHorizontalScroll(
  page: Page,
  container: Locator,
  label: string,
): Promise<void> {
  const sizes = await container.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(
    sizes.scrollWidth,
    `${label}: the content is not wider than its box`,
  ).toBeLessThanOrEqual(sizes.clientWidth);
  const pageWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(pageWidth, `${label}: no horizontal scroll`).toBeLessThanOrEqual(
    PHONE_WIDTH,
  );
  for (const target of await container
    .locator("a, button, input, textarea, select")
    .all()) {
    const name = await targetLabel(target);
    const box = await boxOf(target, `«${name}»`);
    expect(
      Math.round(box.x + box.width),
      `${label}: «${name}» inside the screen`,
    ).toBeLessThanOrEqual(PHONE_WIDTH);
    expect(
      Math.round(box.x),
      `${label}: «${name}» inside the screen`,
    ).toBeGreaterThanOrEqual(0);
  }
}

async function targetLabel(target: Locator): Promise<string> {
  return (
    (await target.getAttribute("aria-label")) ??
    ((await target.textContent())?.trim() || "field")
  );
}

// Every link, button and field of `container` is ≥ 44 px tall.
async function expectTappableHeights(
  container: Locator,
  label: string,
): Promise<void> {
  const targets = await container
    .locator("a, button, input, textarea, select")
    .all();
  expect(targets.length, `${label}: tappable elements`).toBeGreaterThan(0);
  for (const target of targets) {
    const name = await targetLabel(target);
    const box = await boxOf(target, `«${name}»`);
    expect(box.height, `${label}: height of «${name}»`).toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
  }
}

// ---- Playgroup page helpers --------------------------------------------------

// The form of /gruppi/nuovo is on screen, field focused.
async function gotoNewGroupPage(page: Page): Promise<Locator> {
  await page.goto(NEW_GROUP_PATH);
  return expectNewGroupForm(page);
}

async function expectNewGroupForm(page: Page): Promise<Locator> {
  await expect(
    mainOf(page).getByRole("heading", {
      level: 1,
      name: "Nuovo playgroup",
      exact: true,
    }),
  ).toBeVisible();
  const field = nameField(page);
  await expect(field).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute(
    "maxlength",
    String(MAX_GROUP_NAME_LENGTH),
  );
  await expect(createButton(page)).toBeVisible();
  return field;
}

async function gotoSettings(page: Page): Promise<void> {
  await page.goto(SETTINGS_PATH);
  await expectSettingsPage(page);
}

async function expectSettingsPage(page: Page): Promise<void> {
  await expect(
    mainOf(page).getByRole("heading", {
      level: 1,
      name: "Impostazioni",
      exact: true,
    }),
  ).toBeVisible();
  // The section «Fuso orario»: a region or a heading with that name.
  await expect(
    mainOf(page)
      .getByRole("region", { name: "Fuso orario", exact: true })
      .or(
        mainOf(page).getByRole("heading", { name: "Fuso orario", exact: true }),
      )
      .first(),
  ).toBeVisible();
}

// ---- navigator.share and clipboard stubs (A-041) ----------------------------

// navigator.share records every call in window.__shareCalls and then
// resolves, or rejects with the DOMException `error`.
function shareStub(error?: "AbortError" | "NotAllowedError"): string {
  const outcome =
    error === undefined
      ? "Promise.resolve()"
      : `Promise.reject(new DOMException("share refused", "${error}"))`;
  return `
    window.__shareCalls = [];
    Object.defineProperty(Navigator.prototype, "share", {
      configurable: true,
      writable: true,
      value: function share(data) {
        const d = data || {};
        window.__shareCalls.push({ url: d.url, text: d.text, title: d.title });
        return ${outcome};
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
}

// A browser without Web Share.
const NO_SHARE = `
  delete Navigator.prototype.share;
  delete Navigator.prototype.canShare;
  delete navigator.share;
  delete navigator.canShare;
`;

// navigator.clipboard.writeText records every call in
// window.__clipboardWrites and then resolves, or rejects like a phone that
// refuses the copy.
function clipboardStub(allowed: boolean): string {
  const outcome = allowed
    ? "Promise.resolve()"
    : `Promise.reject(new DOMException("copy refused", "NotAllowedError"))`;
  return `
    window.__clipboardWrites = [];
    Object.defineProperty(Clipboard.prototype, "writeText", {
      configurable: true,
      writable: true,
      value: function writeText(text) {
        window.__clipboardWrites.push(String(text));
        return ${outcome};
      },
    });
  `;
}

async function shareCalls(page: Page): Promise<ShareCall[]> {
  return page.evaluate<ShareCall[]>("window.__shareCalls ?? []");
}

async function clipboardWrites(page: Page): Promise<string[]> {
  return page.evaluate<string[]>("window.__clipboardWrites ?? []");
}

// Two animation frames: React has rendered whatever the last promise did.
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
}

function inviteSection(page: Page): Locator {
  return mainOf(page)
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "Invita amici", exact: true }),
    });
}

function shareButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Condividi", exact: true });
}

function copyButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Copia link", exact: true });
}

// Opens the playgroup page, taps «Crea link d'invito» and returns the link.
async function createInviteOnPage(
  page: Page,
  group: GroupView,
): Promise<InviteView> {
  await page.goto(groupPath(group));
  await expect(
    mainOf(page).getByRole("heading", { level: 1, name: group.name }),
  ).toBeVisible();
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      pathOf(response.url()) === `${apiGroupPath(group)}/invites`,
  );
  await mainOf(page)
    .getByRole("button", { name: /^Crea link d['’]invito$/ })
    .click();
  const response = await created;
  expect(response.status()).toBe(201);
  const invite = (await response.json()) as InviteView;
  expect(invite.url).toMatch(INVITE_URL_PATTERN);
  await expect(copyButton(page)).toBeVisible();
  return invite;
}

// The requests to /api/* (but /api/health) the page sends from now on.
function recordApiCalls(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const path = pathOf(request.url());
    if (path.startsWith("/api/") && path !== "/api/health") {
      seen.push(`${request.method()} ${path}`);
    }
  });
  return seen;
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T15 menu items", () => {
  test("M10-T15-AC1: Home, «Draft in corso», «Playgroup» with its links and «Crea playgroup», «Impostazioni», then «Esci»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      prefix: "m10t15_items",
    });
    const first = await groupViaApi(page, lobby.groupId);
    const second = await createGroupViaApi(page);

    await page.goto("/");
    await openMenu(page);
    await expect(draftRow(page, lobby.draftId)).toBeVisible();
    await expect(groupRow(page, first)).toBeVisible();
    await expect(groupRow(page, second)).toBeVisible();

    // The rows, in order.
    const hrefs = await rowHrefs(page);
    expect(hrefs, "one row each").toHaveLength(6);
    expect(hrefs[0], "Home first").toBe("/");
    expect(hrefs[1]).toBe(`/d/${lobby.draftId}`);
    expect(new Set(hrefs.slice(2, 4)), "one link per playgroup").toEqual(
      new Set([groupPath(first), groupPath(second)]),
    );
    expect(hrefs.slice(4)).toEqual([NEW_GROUP_PATH, SETTINGS_PATH]);
    await expect(homeRow(page)).toHaveAttribute("href", "/");
    await expect(groupRow(page, first)).toHaveAttribute(
      "href",
      groupPath(first),
    );
    await expect(groupRow(page, second)).toHaveAttribute(
      "href",
      groupPath(second),
    );
    await expect(createGroupRow(page)).toHaveAttribute("href", NEW_GROUP_PATH);
    await expect(settingsRow(page)).toHaveAttribute("href", SETTINGS_PATH);

    // The headings around the rows.
    const drafts = draftsHeading(page);
    const playgroups = playgroupHeading(page);
    await expect(drafts).toBeVisible();
    await expect(playgroups).toBeVisible();
    expect(await comesBefore(homeRow(page), drafts)).toBe(true);
    expect(await comesBefore(drafts, draftRow(page, lobby.draftId))).toBe(true);
    expect(await comesBefore(draftRow(page, lobby.draftId), playgroups)).toBe(
      true,
    );
    expect(await comesBefore(playgroups, groupRow(page, first))).toBe(true);
    expect(await comesBefore(playgroups, groupRow(page, second))).toBe(true);
    expect(await comesBefore(groupRow(page, first), createGroupRow(page))).toBe(
      true,
    );
    expect(
      await comesBefore(groupRow(page, second), createGroupRow(page)),
    ).toBe(true);
    expect(await comesBefore(createGroupRow(page), settingsRow(page))).toBe(
      true,
    );

    // «Esci» at the bottom: after «Impostazioni», the last button.
    await expect(logoutButton(page)).toBeVisible();
    expect(await comesBefore(settingsRow(page), logoutButton(page))).toBe(true);
    await expect(menuDialog(page).locator("button").last()).toHaveText("Esci");
    await page.screenshot({ path: "test-results/m10-t15-ac1-menu.png" });
  });

  test("M10-T15-AC1: without drafts and playgroups the «Playgroup» heading and «Crea playgroup» are there", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_empty"));
    expect(await groupsViaApi(page)).toEqual([]);
    await page.goto("/");
    await openMenu(page);
    await page.waitForLoadState("networkidle");

    expect(await rowHrefs(page)).toEqual(["/", NEW_GROUP_PATH, SETTINGS_PATH]);
    await expect(draftsHeading(page)).toHaveCount(0);
    const playgroups = playgroupHeading(page);
    await expect(playgroups).toBeVisible();
    expect(await comesBefore(homeRow(page), playgroups)).toBe(true);
    expect(await comesBefore(playgroups, createGroupRow(page))).toBe(true);
    await expect(menuDialog(page).locator("button").last()).toHaveText("Esci");
    await page.screenshot({ path: "test-results/m10-t15-ac1-menu-empty.png" });
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M10-T15 no actions in the menu", () => {
  test("M10-T15-AC2: no «Nuovo draft», «Invita amici», «Statistiche», fields, «Crea» nor time zone; no POST or PUT from the menu", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      prefix: "m10t15_noactions",
    });
    const group = await groupViaApi(page, lobby.groupId);

    // The boot PUT /api/me (D-038) is over before the recording starts.
    await page.goto(groupPath(group));
    await expect(
      mainOf(page).getByRole("heading", { level: 1, name: group.name }),
    ).toBeVisible();
    await page.waitForLoadState("networkidle");
    const writes = recordWrites(page);

    const dialog = await openMenu(page);
    await expect(groupRow(page, group)).toBeVisible();
    await expect(draftRow(page, lobby.draftId)).toBeVisible();
    await page.waitForLoadState("networkidle");

    for (const name of ["Nuovo draft", "Invita amici", "Crea"]) {
      await expect(
        dialog.getByRole("button", { name, exact: true }),
        `no button «${name}»`,
      ).toHaveCount(0);
    }
    await expect(
      dialog.getByRole("button", { name: /^Usa il fuso/ }),
    ).toHaveCount(0);
    await expect(dialog.getByText("Statistiche")).toHaveCount(0);
    await expect(dialog.getByText("Invita amici")).toHaveCount(0);
    await expect(dialog.getByText("Nuovo draft")).toHaveCount(0);
    await expect(dialog.getByText(/Fuso orario/)).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.locator("input, textarea, select")).toHaveCount(0);
    await expect(dialog.locator('a[href$="/stats"]')).toHaveCount(0);
    await expect(dialog.locator("form")).toHaveCount(0);

    // A tap on every row: only navigation.
    const taps: { row: (p: Page) => Locator; path: string }[] = [
      { row: (p) => homeRow(p), path: "/" },
      { row: (p) => draftRow(p, lobby.draftId), path: `/d/${lobby.draftId}` },
      { row: (p) => groupRow(p, group), path: groupPath(group) },
      { row: (p) => createGroupRow(p), path: NEW_GROUP_PATH },
      { row: (p) => settingsRow(p), path: SETTINGS_PATH },
    ];
    let first = true;
    for (const tap of taps) {
      if (!first) {
        await openMenu(page);
      }
      first = false;
      await tap.row(page).click();
      await expect.poll(() => pathnameOf(page)).toBe(tap.path);
      await expectMenuClosed(page);
      await page.waitForLoadState("networkidle");
    }
    expect(writes, "no POST nor PUT from the menu").toEqual([]);
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M10-T15 rows all alike", () => {
  test("M10-T15-AC3: every row is as wide as the menu, ≥ 44 px, same colour and weight, «›» on the right, «+» on «Crea playgroup»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      players: 2,
      members: 0,
      prefix: "m10t15_rows",
    });
    const group = await groupViaApi(page, lobby.groupId);

    await page.goto("/");
    await openMenu(page);
    await expect(draftRow(page, lobby.draftId)).toBeVisible();
    await expect(groupRow(page, group)).toBeVisible();
    const drawer = await waitForDrawer(page);

    const rows = await menuRows(page).all();
    expect(rows.length).toBeGreaterThanOrEqual(5);
    const first = await boxOf(rows[0] ?? menuRows(page), "the first row");
    expect(
      first.width,
      "the rows fill the menu, apart from its side padding",
    ).toBeGreaterThanOrEqual(drawer.width - 2 * DRAWER_SIDE_PADDING_MAX);

    const colours = new Set<string>();
    const weights = new Set<string>();
    for (const row of rows) {
      const label = `row «${(await row.textContent())?.trim() ?? ""}»`;
      const box = await boxOf(row, label);
      expect(
        Math.abs(box.x - first.x),
        `${label}: same left edge`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(box.width - first.width),
        `${label}: same width`,
      ).toBeLessThanOrEqual(1);
      expect(box.height, `${label}: height`).toBeGreaterThanOrEqual(TOUCH_MIN);
      weights.add(await computedStyle(row, "font-weight"));
      if ((await row.getAttribute("aria-current")) === null) {
        colours.add(await computedStyle(row, "color"));
      }

      // «›» on the right, hidden from screen readers.
      const chevron = row.locator('[aria-hidden="true"]', { hasText: "›" });
      await expect(chevron, `${label}: one «›»`).toHaveCount(1);
      const chevronBox = await boxOf(chevron, `the «›» of ${label}`);
      expect(
        chevronBox.x,
        `${label}: «›» in the right part of the row`,
      ).toBeGreaterThan(box.x + box.width / 2);
    }
    expect([...colours], "same text colour on every row").toHaveLength(1);
    expect([...weights], "same font weight on every row").toHaveLength(1);

    // Exact names: the «›» and the «+» are not part of them.
    await expect(homeRow(page)).toHaveCount(1);
    await expect(groupRow(page, group)).toHaveCount(1);
    await expect(settingsRow(page)).toHaveCount(1);
    const create = createGroupRow(page);
    await expect(create).toHaveCount(1);
    const createBox = await boxOf(create, "«Crea playgroup»");
    const plus = create.locator('[aria-hidden="true"]', { hasText: "+" });
    await expect(plus, "one hidden «+»").toHaveCount(1);
    const plusBox = await boxOf(plus, "the «+»");
    expect(plusBox.x, "«+» on the left").toBeLessThan(
      createBox.x + createBox.width / 2,
    );
    await page.screenshot({ path: "test-results/m10-t15-ac3-rows.png" });
  });

  test("M10-T15-AC3: aria-current on /, /g/<id>, /gruppi/nuovo and /impostazioni; a tap opens the page and closes the menu", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_current"));
    const group = await createGroupViaApi(page);
    await page.goto("/");

    async function expectCurrent(row: Locator, label: string): Promise<void> {
      await expect(row, `${label} is the current page`).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(
        menuDialog(page).locator('[aria-current="page"]'),
        `only ${label} is current`,
      ).toHaveCount(1);
    }

    await openMenu(page);
    await expectCurrent(homeRow(page), "Home");

    await groupRow(page, group).click();
    await expect.poll(() => pathnameOf(page)).toBe(groupPath(group));
    await expectMenuClosed(page);
    await openMenu(page);
    await expectCurrent(groupRow(page, group), "the playgroup");

    await createGroupRow(page).click();
    await expect.poll(() => pathnameOf(page)).toBe(NEW_GROUP_PATH);
    await expectMenuClosed(page);
    await expect(nameField(page)).toBeVisible();
    await openMenu(page);
    await expectCurrent(createGroupRow(page), "«Crea playgroup»");

    await settingsRow(page).click();
    await expect.poll(() => pathnameOf(page)).toBe(SETTINGS_PATH);
    await expectMenuClosed(page);
    await expectSettingsPage(page);
    await openMenu(page);
    await expectCurrent(settingsRow(page), "«Impostazioni»");

    await homeRow(page).click();
    await expect.poll(() => pathnameOf(page)).toBe("/");
    await expectMenuClosed(page);
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M10-T15 the X of the menu", () => {
  test("M10-T15-AC4: the X «Chiudi il menu» is top right, 44×44, focused; X, Esc and the backdrop close with the focus back on ☰", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_close"));
    const group = await createGroupViaApi(page);

    for (const start of ["/", groupPath(group)]) {
      await page.goto(start);
      await openMenu(page);
      const x = closeX(page);
      await expect(x, `X focused on ${start}`).toBeFocused();
      const drawer = await waitForDrawer(page);
      const box = await boxOf(x, "the X");
      expect(box.width, "X width").toBeGreaterThanOrEqual(TOUCH_MIN);
      expect(box.height, "X height").toBeGreaterThanOrEqual(TOUCH_MIN);
      expect(
        box.x + box.width,
        "X at the right edge of the menu",
      ).toBeGreaterThanOrEqual(drawer.x + drawer.width - CORNER_SLACK);
      expect(box.y, "X at the top of the menu").toBeLessThanOrEqual(
        drawer.y + CORNER_SLACK,
      );
      const homeBox = await boxOf(homeRow(page), "Home");
      expect(box.y + box.height, "X above the rows").toBeLessThanOrEqual(
        homeBox.y + 1,
      );

      // No «Chiudi» button any more.
      await expect(
        menuDialog(page).getByRole("button", { name: "Chiudi", exact: true }),
      ).toHaveCount(0);
      await expect(
        menuDialog(page)
          .locator("button")
          .filter({ hasText: /^\s*Chiudi\s*$/ }),
      ).toHaveCount(0);
      expect((await x.textContent()) ?? "").not.toContain("Chiudi");
      await page.screenshot({
        path: `test-results/m10-t15-ac4-x${start === "/" ? "-home" : "-group"}.png`,
      });

      // The X.
      await x.click();
      await expectMenuClosedWithFocusBack(page);

      // Esc.
      await openMenu(page);
      await expect(closeX(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expectMenuClosedWithFocusBack(page);

      // A tap on the backdrop, left of the drawer.
      await openMenu(page);
      await waitForDrawer(page);
      await page.mouse.click(10, PHONE_HEIGHT / 2);
      await expectMenuClosedWithFocusBack(page);
      expect(pathnameOf(page)).toBe(start);
    }
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M10-T15 the «Nuovo playgroup» page", () => {
  test("M10-T15-AC5: «Crea» creates the playgroup with the trimmed name and opens /g/<id>; Back does not reopen the form", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_create"));
    await page.goto("/");
    await openMenu(page);
    await createGroupRow(page).click();
    await expect.poll(() => pathnameOf(page)).toBe(NEW_GROUP_PATH);
    const field = await expectNewGroupForm(page);
    await page.screenshot({ path: "test-results/m10-t15-ac5-new.png" });

    const name = uniqueGroupName();
    await field.fill(`   ${name}  `);
    const posted = page.waitForResponse((response) =>
      isCreateGroup(response.request()),
    );
    await createButton(page).click();
    const response = await posted;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ name });
    const created = (await response.json()) as GroupView;
    expect(created.name).toBe(name);

    await expect.poll(() => pathnameOf(page)).toBe(groupPath(created));
    expect(pathnameOf(page)).toMatch(UUID_GROUP_PATH);
    await expect(mainOf(page).getByRole("heading", { level: 1 })).toHaveText(
      name,
    );

    // Back from the playgroup page skips the form.
    await page.goBack();
    await expect.poll(() => pathnameOf(page)).not.toBe(groupPath(created));
    expect(pathnameOf(page)).not.toBe(NEW_GROUP_PATH);
    await expect(nameField(page)).toHaveCount(0);
  });

  test("M10-T15-AC5: Enter in the field creates the playgroup too", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_enter"));
    await page.goto("/");
    const field = await gotoNewGroupPage(page);

    const name = uniqueGroupName();
    await field.fill(` ${name} `);
    const posted = page.waitForResponse((response) =>
      isCreateGroup(response.request()),
    );
    await field.press("Enter");
    const response = await posted;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ name });
    const created = (await response.json()) as GroupView;

    await expect.poll(() => pathnameOf(page)).toBe(groupPath(created));
    await expect(mainOf(page).getByRole("heading", { level: 1 })).toHaveText(
      name,
    );
    await page.goBack();
    await expect.poll(() => pathnameOf(page)).not.toBe(groupPath(created));
    expect(pathnameOf(page)).not.toBe(NEW_GROUP_PATH);
  });
});

// ---- AC6 ------------------------------------------------------------------

test.describe("M10-T15 errors of the «Nuovo playgroup» page", () => {
  test("M10-T15-AC6: an empty or blank name sends nothing and shows «Scrivi un nome per il playgroup.»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_blank"));
    const field = await gotoNewGroupPage(page);
    const posts = recordCreateGroupPosts(page);

    for (const value of ["", "    "]) {
      await field.fill(value);
      await createButton(page).click();
      await expect(
        mainAlert(page, EMPTY_NAME_ERROR),
        `alert for «${value}»`,
      ).toBeVisible();
      await expect(mainAlert(page, EMPTY_NAME_ERROR)).toHaveText(
        EMPTY_NAME_ERROR,
      );
      expect(pathnameOf(page)).toBe(NEW_GROUP_PATH);
    }
    await field.fill("   ");
    await field.press("Enter");
    await expect(mainAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await settle(page);
    expect(posts, "no POST /api/groups").toHaveLength(0);
    expect(await groupsViaApi(page)).toEqual([]);
  });

  test("M10-T15-AC6: a server or network error keeps the page and the name and shows the error", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_error"));
    const field = await gotoNewGroupPage(page);
    const name = uniqueGroupName();

    for (const failure of ["server", "network"] as const) {
      await page.route("**/api/groups", async (route, request) => {
        if (!isCreateGroup(request)) {
          await route.fallback();
          return;
        }
        if (failure === "server") {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "internal" }),
          });
        } else {
          await route.abort("failed");
        }
      });

      await field.fill(name);
      const posted = page.waitForRequest(isCreateGroup);
      await createButton(page).click();
      await posted;

      const alert = mainAlert(page, CREATE_ERROR);
      await expect(alert, `error after a ${failure} error`).toBeVisible();
      await expect(alert).toHaveText(CREATE_ERROR);
      expect(pathnameOf(page), `same page, ${failure}`).toBe(NEW_GROUP_PATH);
      await expect(field, `name kept, ${failure}`).toHaveValue(name);
      await expect(
        createButton(page),
        `«Crea» again, ${failure}`,
      ).toBeEnabled();
      await page.unrouteAll({ behavior: "wait" });
    }
    expect(await groupsViaApi(page)).toEqual([]);
  });

  test("M10-T15-AC6: «Crea» is disabled while the request runs: two taps make one POST", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_double"));
    const field = await gotoNewGroupPage(page);
    const name = uniqueGroupName();
    const posts = recordCreateGroupPosts(page);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let routed = 0;
    await page.route("**/api/groups", async (route, request) => {
      if (!isCreateGroup(request)) {
        await route.fallback();
        return;
      }
      routed += 1;
      await gate;
      await route.fallback();
    });

    await field.fill(name);
    const crea = createButton(page);
    await crea.dblclick();
    await expect(crea, "disabled while the request runs").toBeDisabled();
    await crea.click({ force: true });
    await expect.poll(() => routed).toBe(1);
    expect(posts).toHaveLength(1);

    release();
    await expect.poll(() => pathnameOf(page)).toMatch(UUID_GROUP_PATH);
    expect(posts, "one POST").toHaveLength(1);
    const mine = (await groupsViaApi(page)).filter((g) => g.name === name);
    expect(mine, "one playgroup created").toHaveLength(1);
  });
});

// ---- AC7 ------------------------------------------------------------------

test.describe("M10-T15 new pages without a session", () => {
  test("M10-T15-AC7: /gruppi/nuovo and /impostazioni show «Entra con Discord» and come back after the login", async ({
    page,
    openContext,
  }) => {
    const second = await (await openContext()).newPage();
    const cases: {
      tab: Page;
      path: string;
      check: (p: Page) => Promise<void>;
    }[] = [
      {
        tab: page,
        path: NEW_GROUP_PATH,
        check: async (p) => {
          await expectNewGroupForm(p);
        },
      },
      {
        tab: second,
        path: SETTINGS_PATH,
        check: expectSettingsPage,
      },
    ];

    for (const { tab, path, check } of cases) {
      await tab.goto(path);
      await expect(loginLink(tab), `login on ${path}`).toBeVisible();
      await expect(loginLink(tab)).toHaveAttribute(
        "href",
        "/auth/discord/login",
      );
      await expect(menuButton(tab)).toHaveCount(0);
      await tab.screenshot({
        path: `test-results/m10-t15-ac7-login${path.replaceAll("/", "-")}.png`,
      });

      // The dev login of the page (D-020), then back on the same page.
      await tab
        .getByRole("textbox", { name: "Utente di prova" })
        .fill(uniqueUserName("m10t15_back"));
      await tab.getByRole("button", { name: "Entra come (dev)" }).click();
      await expect.poll(() => pathnameOf(tab), `back on ${path}`).toBe(path);
      await expect(loginLink(tab)).toHaveCount(0);
      await check(tab);
    }
  });
});

// ---- AC8 ------------------------------------------------------------------

test.describe("M10-T15 the «Impostazioni» page", () => {
  test("M10-T15-AC8: «Fuso orario: <saved>», «Usa il fuso di questo telefono» only for another zone, saved with PUT, no PUT on reload", async ({
    page,
  }) => {
    await loginAndSyncZone(page, "m10t15_zone");
    expect((await meViaApi(page)).timezone).toBe(PHONE_ZONE);

    // Same zone as the phone: no button.
    await gotoSettings(page);
    await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(usePhoneZoneButton(page)).toHaveCount(0);

    // Saved elsewhere (another phone): the reload sends no PUT by itself.
    await saveZoneViaApi(page, OTHER_ZONE);
    const puts: string[] = [];
    page.on("request", (request) => {
      if (isPutMe(request)) {
        puts.push(request.postData() ?? "");
      }
    });
    await page.reload();
    await expectSettingsPage(page);
    await expect(zoneText(page, OTHER_ZONE)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(puts, "no automatic PUT /api/me after the reload").toEqual([]);
    expect((await meViaApi(page)).timezone).toBe(OTHER_ZONE);

    const usePhone = mainOf(page).getByRole("button", {
      name: `Usa il fuso di questo telefono (${PHONE_ZONE})`,
      exact: true,
    });
    await expect(usePhone).toBeVisible();
    await page.screenshot({ path: "test-results/m10-t15-ac8-settings.png" });

    const saved = page.waitForResponse((response) =>
      isPutMe(response.request()),
    );
    await usePhone.click();
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({ timezone: PHONE_ZONE });

    await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
    await expect(zoneText(page, OTHER_ZONE)).toHaveCount(0);
    await expect(usePhoneZoneButton(page)).toHaveCount(0);
    expect((await meViaApi(page)).timezone).toBe(PHONE_ZONE);

    // After a reload: still the saved zone, no PUT.
    puts.length = 0;
    await page.reload();
    await expectSettingsPage(page);
    await expect(zoneText(page, PHONE_ZONE)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(puts, "no PUT on the second reload").toEqual([]);
  });

  test("M10-T15-AC8: a failed save shows «Non è stato possibile salvare il fuso orario.»", async ({
    page,
  }) => {
    await loginAndSyncZone(page, "m10t15_zoneerr");
    await saveZoneViaApi(page, OTHER_ZONE);
    await gotoSettings(page);
    await expect(zoneText(page, OTHER_ZONE)).toBeVisible();

    await page.route("**/api/me", async (route, request) => {
      if (request.method() !== "PUT") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });
    const usePhone = usePhoneZoneButton(page);
    await expect(usePhone).toBeVisible();
    const tried = page.waitForRequest(isPutMe);
    await usePhone.click();
    await tried;

    const alert = mainAlert(page, ZONE_ERROR);
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(ZONE_ERROR);
    await expect(zoneText(page, OTHER_ZONE)).toBeVisible();
    await page.unrouteAll({ behavior: "wait" });
    expect((await meViaApi(page)).timezone).toBe(OTHER_ZONE);
  });
});

// ---- AC9 ------------------------------------------------------------------

test.describe("M10-T15 order of the playgroup page", () => {
  test("M10-T15-AC9: name, «Draft» with «Nuovo draft», «Statistiche», «Membri (N)», «Invita amici», «Canale Discord» last", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_order"));
    const group = await createGroupViaApi(page);
    const detail = await groupViaApi(page, group.id);
    await page.goto(groupPath(group));

    const main = mainOf(page);
    const statsPath = `${groupPath(group)}/stats`;
    const stats = main.locator(`a[href="${statsPath}"]`);
    const parts: [string, Locator][] = [
      [
        "the name",
        main.getByRole("heading", { level: 1, name: group.name, exact: true }),
      ],
      ["«Draft»", main.getByRole("heading", { name: "Draft", exact: true })],
      [
        "«Nuovo draft»",
        main.getByRole("button", { name: "Nuovo draft", exact: true }),
      ],
      ["«Statistiche»", stats],
      [
        "«Membri (N)»",
        main.getByRole("heading", {
          name: `Membri (${detail.members.length})`,
          exact: true,
        }),
      ],
      [
        "«Invita amici»",
        main.getByRole("heading", { name: "Invita amici", exact: true }),
      ],
      [
        "«Canale Discord»",
        main.getByRole("heading", { name: "Canale Discord", exact: true }),
      ],
    ];
    let previous: { label: string; y: number } | null = null;
    for (const [label, target] of parts) {
      await expect(target, label).toHaveCount(1);
      await expect(target, label).toBeVisible();
      const box = await boxOf(target, label);
      if (previous !== null) {
        expect(box.y, `${label} below ${previous.label}`).toBeGreaterThan(
          previous.y,
        );
      }
      previous = { label, y: box.y };
    }
    await expect(main.getByRole("heading").last()).toHaveText("Canale Discord");
    await expect(stats).toHaveText("Statistiche");
    const statsBox = await boxOf(stats, "«Statistiche»");
    expect(statsBox.height, "«Statistiche» height").toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
    await page.screenshot({
      path: "test-results/m10-t15-ac9-group.png",
      fullPage: true,
    });

    // «Statistiche» opens the statistics.
    await stats.click();
    await expect.poll(() => pathnameOf(page)).toBe(statsPath);
    await page.goBack();
    await expect.poll(() => pathnameOf(page)).toBe(groupPath(group));

    // «Nuovo draft» creates the draft and opens it.
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathOf(response.url()) === `${apiGroupPath(group)}/drafts`,
    );
    await main
      .getByRole("button", { name: "Nuovo draft", exact: true })
      .click();
    const response = await created;
    expect(response.status()).toBe(201);
    const draft = (await response.json()) as { id: string };
    await expect.poll(() => pathnameOf(page)).toBe(`/d/${draft.id}`);
  });
});

// ---- AC10 -----------------------------------------------------------------

test.describe("M10-T15 «Condividi» on the playgroup page", () => {
  test("M10-T15-AC10: «Condividi» next to «Copia link» passes the link to navigator.share with no request first", async ({
    page,
  }) => {
    await page.addInitScript(shareStub());
    await page.addInitScript(clipboardStub(true));
    await loginAs(page, uniqueUserName("m10t15_share"));
    const group = await createGroupViaApi(page);
    await page.goto(groupPath(group));
    await expect(
      mainOf(page).getByRole("heading", { level: 1, name: group.name }),
    ).toBeVisible();
    // No «Condividi» before the link exists.
    await expect(shareButton(page)).toHaveCount(0);

    const invite = await createInviteOnPage(page, group);
    const share = shareButton(page);
    await expect(share).toBeVisible();
    await expect(
      inviteSection(page).getByRole("button", {
        name: "Condividi",
        exact: true,
      }),
    ).toBeVisible();
    // Next to «Copia link»: on the same row.
    const shareBox = await boxOf(share, "«Condividi»");
    const copyBox = await boxOf(copyButton(page), "«Copia link»");
    expect(
      shareBox.y < copyBox.y + copyBox.height &&
        copyBox.y < shareBox.y + shareBox.height,
      "«Condividi» and «Copia link» on the same row",
    ).toBe(true);
    expect(shareBox.height).toBeGreaterThanOrEqual(TOUCH_MIN);
    await page.screenshot({ path: "test-results/m10-t15-ac10-share.png" });

    const calls = recordApiCalls(page);
    expect(await shareCalls(page)).toEqual([]);
    await share.click();
    await expect.poll(async () => (await shareCalls(page)).length).toBe(1);
    expect(await shareCalls(page)).toEqual([
      {
        title: "DraftFromHome",
        text: `Entra nel playgroup ${group.name}`,
        url: invite.url,
      },
    ]);
    expect(calls, "no request before the share sheet").toEqual([]);
    await settle(page);
    await expect(mainOf(page).getByRole("alert")).toHaveCount(0);
  });

  test("M10-T15-AC10: closing the share sheet (AbortError) shows nothing", async ({
    page,
  }) => {
    await page.addInitScript(shareStub("AbortError"));
    await page.addInitScript(clipboardStub(true));
    await loginAs(page, uniqueUserName("m10t15_abort"));
    const group = await createGroupViaApi(page);
    await createInviteOnPage(page, group);

    await shareButton(page).click();
    await expect.poll(async () => (await shareCalls(page)).length).toBe(1);
    await settle(page);
    expect(await clipboardWrites(page), "no copy").toEqual([]);
    await expect(mainOf(page).getByText("Link copiato")).toHaveCount(0);
    await expect(mainOf(page).getByText(MANUAL_COPY_TEXT)).toHaveCount(0);
    await expect(mainOf(page).getByRole("alert")).toHaveCount(0);
  });

  test("M10-T15-AC10: a refused share (NotAllowedError) copies the link and shows «Link copiato»", async ({
    page,
  }) => {
    await page.addInitScript(shareStub("NotAllowedError"));
    await page.addInitScript(clipboardStub(true));
    await loginAs(page, uniqueUserName("m10t15_refused"));
    const group = await createGroupViaApi(page);
    const invite = await createInviteOnPage(page, group);

    await shareButton(page).click();
    await expect(mainOf(page).getByText("Link copiato")).toBeVisible();
    expect(await shareCalls(page)).toHaveLength(1);
    expect(await clipboardWrites(page)).toEqual([invite.url]);
  });

  test("M10-T15-AC10: a refused share and a refused copy show the link selected", async ({
    page,
  }) => {
    await page.addInitScript(shareStub("NotAllowedError"));
    await page.addInitScript(clipboardStub(false));
    await loginAs(page, uniqueUserName("m10t15_manual"));
    const group = await createGroupViaApi(page);
    const invite = await createInviteOnPage(page, group);

    await shareButton(page).click();
    await expect(mainOf(page).getByText(MANUAL_COPY_TEXT)).toBeVisible();
    await expect(mainOf(page).getByText("Link copiato")).toHaveCount(0);
    expect(await clipboardWrites(page)).toEqual([invite.url]);

    const url = mainOf(page).getByTestId("invite-url");
    await expect(url).toHaveValue(invite.url);
    await expect(url).toBeFocused();
    const selection = await url.evaluate((element) => {
      const input = element as unknown as PageInput;
      return {
        start: input.selectionStart,
        end: input.selectionEnd,
        length: input.value.length,
      };
    });
    expect(selection, "the whole link is selected").toEqual({
      start: 0,
      end: invite.url.length,
      length: invite.url.length,
    });
    await page.screenshot({ path: "test-results/m10-t15-ac10-manual.png" });
  });

  test("M10-T15-AC10: without navigator.share there is no «Condividi» and «Copia link» copies", async ({
    page,
    context,
  }) => {
    await page.addInitScript(NO_SHARE);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: BASE_URL,
    });
    await loginAs(page, uniqueUserName("m10t15_noshare"));
    const group = await createGroupViaApi(page);
    const invite = await createInviteOnPage(page, group);
    expect(await page.evaluate<boolean>("'share' in navigator")).toBe(false);

    await expect(shareButton(page)).toHaveCount(0);
    await copyButton(page).click();
    await expect(mainOf(page).getByText("Link copiato")).toBeVisible();
    expect(await page.evaluate<string>("navigator.clipboard.readText()")).toBe(
      invite.url,
    );
    await expect(shareButton(page)).toHaveCount(0);
  });
});

// ---- AC11 -----------------------------------------------------------------

test.describe("M10-T15 phone layout", () => {
  test("M10-T15-AC11: the menu with a running draft and a 60-character name: no horizontal scroll, 44 px targets, the name wraps", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const run = await seedRunningDraft({
      page,
      openContext,
      players: 2,
      prefix: "m10t15_layout",
    });
    const long = await createGroupViaApi(page, longGroupName());
    expect(long.name).toHaveLength(MAX_GROUP_NAME_LENGTH);
    expect(long.name).not.toContain(" ");
    expect(page.viewportSize()).toEqual({
      width: PHONE_WIDTH,
      height: PHONE_HEIGHT,
    });

    await page.goto("/");
    const dialog = await openMenu(page);
    await expect(draftsHeading(page)).toBeVisible();
    await expect(draftRow(page, run.draftId)).toBeVisible();
    const longRow = groupRow(page, long);
    await expect(longRow).toBeVisible();
    // The navigation-only menu of AC1 and AC4.
    await expect(closeX(page)).toBeVisible();
    await expect(createGroupRow(page)).toBeVisible();
    await expect(settingsRow(page)).toBeVisible();
    await waitForDrawer(page);

    await expectNoHorizontalScroll(page, dialog, "menu");
    await expectTappableHeights(dialog, "menu");
    const menuBox = await boxOf(menuButton(page), "☰");
    expect(menuBox.height, "☰ height").toBeGreaterThanOrEqual(TOUCH_MIN);
    const rowSizes = await longRow.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(
      rowSizes.scrollWidth,
      "the long name is not cut",
    ).toBeLessThanOrEqual(rowSizes.clientWidth);
    expect(await lineCount(longRow), "the long name wraps").toBeGreaterThan(1);
    await page.screenshot({ path: "test-results/m10-t15-ac11-menu.png" });
  });

  test("M10-T15-AC11: /gruppi/nuovo, with a long name and with the errors: no horizontal scroll, 44 px targets", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t15_newlayout"));
    const field = await gotoNewGroupPage(page);
    const main = mainOf(page);

    await expectNoHorizontalScroll(page, main, "/gruppi/nuovo");
    await expectTappableHeights(main, "/gruppi/nuovo");

    await field.fill(longGroupName());
    await expectNoHorizontalScroll(page, main, "/gruppi/nuovo, long name");

    await field.fill("");
    await createButton(page).click();
    await expect(mainAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await expectNoHorizontalScroll(page, main, "/gruppi/nuovo, empty name");
    await expectTappableHeights(main, "/gruppi/nuovo, empty name");

    await page.route("**/api/groups", async (route, request) => {
      if (!isCreateGroup(request)) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });
    await field.fill(longGroupName());
    await createButton(page).click();
    await expect(mainAlert(page, CREATE_ERROR)).toBeVisible();
    await expectNoHorizontalScroll(page, main, "/gruppi/nuovo, server error");
    await expectTappableHeights(main, "/gruppi/nuovo, server error");
    await page.screenshot({ path: "test-results/m10-t15-ac11-new-error.png" });
    await page.unrouteAll({ behavior: "wait" });
  });

  test("M10-T15-AC11: /impostazioni with the phone zone button: no horizontal scroll, 44 px targets", async ({
    page,
  }) => {
    await loginAndSyncZone(page, "m10t15_setlayout");
    await saveZoneViaApi(page, OTHER_ZONE);
    await gotoSettings(page);
    await expect(usePhoneZoneButton(page)).toBeVisible();
    const main = mainOf(page);

    await expectNoHorizontalScroll(page, main, "/impostazioni");
    await expectTappableHeights(main, "/impostazioni");
    await page.screenshot({ path: "test-results/m10-t15-ac11-settings.png" });
  });
});
