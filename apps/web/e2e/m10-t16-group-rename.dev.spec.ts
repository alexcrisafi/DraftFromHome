import type {
  BrowserContext,
  Locator,
  Page,
  Request,
  Route,
} from "@playwright/test";
import { expect, loginAs, test, uniqueUserName } from "./fixtures";

// Acceptance tests for M10-T16, Playwright project "dev": the pencil to
// rename the playgroup on /g/:id (D-068, A-065, DEV-018; D-035, D-055). No
// request leaves localhost. The error states answer the PATCH in the browser
// with page.route (500, network abort, delay).
//
// UI contract (texts in Italian):
// - AC3: on /g/:id the owner sees, in the same row as the h1 and after its
//   start, a button with the accessible name «Cambia il nome», at least
//   44×44 px; its glyph (the pencil) is in an aria-hidden element, so no
//   visible text of the button is exposed. Other members see no such button.
// - AC4: a tap replaces the h1 with the text field labelled «Nome del
//   playgroup» (value: the current name, focused, maxlength="60") and the
//   buttons «Salva» and «Annulla». «Salva» or Enter sends one PATCH
//   /api/groups/:id with {name}; the h1 shows the new name and the focus goes
//   back to the pencil. «Annulla» or Esc go back to the h1 with no request.
// - AC5: an empty or blank name sends nothing and shows the role="alert"
//   «Scrivi un nome per il playgroup.». A server or network error keeps the
//   field with its text and shows the role="alert" «Nome non salvato.
//   Riprova.». While the PATCH is in flight «Salva» is disabled; two taps
//   make one PATCH.
// - AC6: after a reload the new name shows in the menu ☰ (region
//   «Playgroup»), in the home section «I tuoi playgroup» and in the back link
//   «← <name>» of /d/<id> and /g/<id>/stats. At 390×844 a 60-character name
//   without spaces causes no horizontal scroll.

const PHONE_WIDTH = 390;
const TOUCH_MIN = 44;
const MAX_NAME = 60;
// Every page used here loads quickly; a draft in setup needs no cube.
const TEST_TIMEOUT_MS = 90_000;
const ACTION_TIMEOUT_MS = 10_000;

const PENCIL_NAME = "Cambia il nome";
const FIELD_LABEL = "Nome del playgroup";
const EMPTY_ERROR = "Scrivi un nome per il playgroup.";
const SAVE_ERROR = "Nome non salvato. Riprova.";
const HOME_HEADING = "I tuoi playgroup";

type GroupView = { id: string; name: string };

// ---- Data through the API ----------------------------------------------------

function playgroupName(): string {
  return `Amici ${crypto.randomUUID().slice(0, 8)}`;
}

// 60 characters without spaces, different in every test.
function longName(): string {
  const tag = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${tag}${"W".repeat(MAX_NAME - tag.length)}`;
}

async function createGroupViaApi(
  page: Page,
  name = playgroupName(),
): Promise<GroupView> {
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as GroupView;
}

async function groupNameViaApi(page: Page, groupId: string): Promise<string> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as GroupView).name;
}

async function createDraftViaApi(page: Page, groupId: string): Promise<string> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
  );
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

// The owner (on `page`) creates a playgroup.
async function ownerGroup(
  page: Page,
  prefix: string,
  name = playgroupName(),
): Promise<GroupView> {
  await loginAs(page, uniqueUserName(`${prefix}_own`));
  return createGroupViaApi(page, name);
}

// A second user, in its own context, joins the playgroup with an invite.
async function joinAsMember(
  owner: Page,
  openContext: () => Promise<BrowserContext>,
  groupId: string,
  prefix: string,
): Promise<Page> {
  const invite = await owner.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(invite.status(), await invite.text()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const member = await (await openContext()).newPage();
  await loginAs(member, uniqueUserName(`${prefix}_mem`));
  const joined = await member.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(joined.status(), await joined.text()).toBe(200);
  return member;
}

// ---- Requests -----------------------------------------------------------------

function isRenamePatch(request: Request, groupId: string): boolean {
  return (
    request.method() === "PATCH" &&
    new URL(request.url()).pathname === `/api/groups/${groupId}`
  );
}

// Every PATCH /api/groups/:id the page sends from now on.
function recordPatches(page: Page, groupId: string): Request[] {
  const seen: Request[] = [];
  page.on("request", (request) => {
    if (isRenamePatch(request, groupId)) {
      seen.push(request);
    }
  });
  return seen;
}

// Answers every PATCH of the group with `answer`; other requests go on.
async function routePatch(
  page: Page,
  groupId: string,
  answer: (route: Route) => Promise<void>,
): Promise<void> {
  await page.route(`**/api/groups/${groupId}`, async (route, request) => {
    if (request.method() !== "PATCH") {
      await route.fallback();
      return;
    }
    await answer(route);
  });
}

// ---- Locators ---------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function h1(page: Page): Locator {
  return mainOf(page).getByRole("heading", { level: 1 });
}

function pencil(page: Page): Locator {
  return page.getByRole("button", { name: PENCIL_NAME, exact: true });
}

function nameField(page: Page): Locator {
  return page.getByRole("textbox", { name: FIELD_LABEL, exact: true });
}

function saveButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Salva", exact: true });
}

function cancelButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Annulla", exact: true });
}

function alertWith(page: Page, text: string): Locator {
  return page.getByRole("alert").filter({ hasText: text });
}

async function openGroup(page: Page, group: GroupView): Promise<void> {
  await page.goto(`/g/${group.id}`);
  await expect(h1(page)).toHaveText(group.name);
}

async function openEditor(page: Page, currentName: string): Promise<void> {
  await pencil(page).click();
  await expect(nameField(page)).toBeVisible();
  await expect(nameField(page)).toHaveValue(currentName);
}

async function boxOf(locator: Locator, what: string) {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${what}: no bounding box`);
  }
  return box;
}

async function expectNoHorizontalScroll(
  page: Page,
  label: string,
): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const value of widths) {
    expect(value, `no horizontal scroll: ${label}`).toBeLessThanOrEqual(
      PHONE_WIDTH,
    );
  }
}

function backLink(page: Page): Locator {
  return mainOf(page).locator(".back-link");
}

async function expectPlaygroupBack(
  page: Page,
  name: string,
  groupId: string,
): Promise<void> {
  const link = backLink(page);
  await expect(link).toHaveCount(1);
  await expect(link).toHaveText(`←${name}`);
  await expect(link).toHaveAttribute(
    "aria-label",
    `Torna al playgroup ${name}`,
  );
  await expect(link).toHaveAttribute("href", `/g/${groupId}`);
}

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuPlaygroups(page: Page): Locator {
  return page
    .getByRole("dialog", { name: "Menu", exact: true })
    .getByRole("region", { name: "Playgroup", exact: true });
}

function homePlaygroups(page: Page): Locator {
  return mainOf(page)
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: HOME_HEADING, exact: true }),
    });
}

test.describe.configure({ timeout: TEST_TIMEOUT_MS });
// A missing control fails fast instead of waiting for the test timeout.
test.use({ actionTimeout: ACTION_TIMEOUT_MS });

// ---- AC3: the pencil ----------------------------------------------------------

test("M10-T16-AC3: the owner sees the pencil «Cambia il nome» next to the h1, at least 44×44, with its glyph hidden from screen readers", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac3_own");
  await openGroup(page, group);

  const button = pencil(page);
  await expect(button).toHaveCount(1);
  await expect(button).toBeVisible();

  const buttonBox = await boxOf(button, "pencil");
  expect(buttonBox.width, "pencil width").toBeGreaterThanOrEqual(TOUCH_MIN);
  expect(buttonBox.height, "pencil height").toBeGreaterThanOrEqual(TOUCH_MIN);

  // Same row as the title: the boxes overlap vertically, the pencil is
  // after the start of the title and inside the screen.
  const titleBox = await boxOf(h1(page), "h1");
  expect(buttonBox.y, "pencil top above the title bottom").toBeLessThan(
    titleBox.y + titleBox.height,
  );
  expect(
    buttonBox.y + buttonBox.height,
    "pencil bottom below the title top",
  ).toBeGreaterThan(titleBox.y);
  expect(buttonBox.x, "pencil after the title start").toBeGreaterThan(
    titleBox.x,
  );
  expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(PHONE_WIDTH);
  // The title text is still the name alone.
  await expect(h1(page)).toHaveText(group.name);

  // The glyph is drawn, but every visible text of the button is inside an
  // aria-hidden element.
  await expect(button.locator('[aria-hidden="true"]')).not.toHaveCount(0);
  const hiddenText = (
    await button.locator('[aria-hidden="true"]').allInnerTexts()
  )
    .join("")
    .replace(/\s+/g, "");
  expect(hiddenText, "the glyph is drawn").not.toBe("");
  const exposedText = (await button.innerText())
    .replace(/\s+/g, "")
    .replace(hiddenText, "");
  expect(exposedText, "text of the pencil outside aria-hidden").toBe("");
  await expectNoHorizontalScroll(page, "group page");
});

test("M10-T16-AC3: a member who is not the owner does not see the pencil", async ({
  page,
  openContext,
}) => {
  const group = await ownerGroup(page, "ac3_mem");
  const member = await joinAsMember(page, openContext, group.id, "ac3_mem");

  // The owner has it: the member's page below is not just early.
  await openGroup(page, group);
  await expect(pencil(page)).toBeVisible();

  await openGroup(member, group);
  await expect(pencil(member)).toHaveCount(0);
  await expect(nameField(member)).toHaveCount(0);
});

// ---- AC4: edit, save, cancel -------------------------------------------------

test("M10-T16-AC4: a tap shows the field «Nome del playgroup» with the current name, focused, maxlength 60, «Salva» and «Annulla», in place of the title", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac4_open");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);

  await openEditor(page, group.name);

  await expect(nameField(page)).toBeFocused();
  await expect(nameField(page)).toHaveAttribute("maxlength", String(MAX_NAME));
  await expect(saveButton(page)).toBeVisible();
  await expect(saveButton(page)).toBeEnabled();
  await expect(cancelButton(page)).toBeVisible();
  await expect(h1(page)).toHaveCount(0);
  expect(patches, "opening sends nothing").toHaveLength(0);
});

test("M10-T16-AC4: «Salva» sends one PATCH; the title shows the new name and the focus goes back to the pencil", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac4_save");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);
  const newName = playgroupName();

  await openEditor(page, group.name);
  await nameField(page).fill(newName);
  const answered = page.waitForResponse((res) =>
    isRenamePatch(res.request(), group.id),
  );
  await saveButton(page).click();
  expect((await answered).status()).toBe(200);

  await expect(h1(page)).toHaveText(newName);
  await expect(nameField(page)).toHaveCount(0);
  await expect(pencil(page)).toBeFocused();
  expect(patches).toHaveLength(1);
  expect(patches[0]?.postDataJSON()).toEqual({ name: newName });
  expect(await groupNameViaApi(page, group.id)).toBe(newName);
});

test("M10-T16-AC4: Enter in the field saves like «Salva»", async ({ page }) => {
  const group = await ownerGroup(page, "ac4_enter");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);
  const newName = playgroupName();

  await openEditor(page, group.name);
  await nameField(page).fill(newName);
  const answered = page.waitForResponse((res) =>
    isRenamePatch(res.request(), group.id),
  );
  await nameField(page).press("Enter");
  expect((await answered).status()).toBe(200);

  await expect(h1(page)).toHaveText(newName);
  await expect(pencil(page)).toBeFocused();
  expect(patches).toHaveLength(1);
  expect(patches[0]?.postDataJSON()).toEqual({ name: newName });
  expect(await groupNameViaApi(page, group.id)).toBe(newName);
});

test("M10-T16-AC4: «Annulla» and Esc go back to the title with no request", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac4_cancel");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);

  // «Annulla»
  await openEditor(page, group.name);
  await nameField(page).fill("Da non salvare");
  await cancelButton(page).click();
  await expect(nameField(page)).toHaveCount(0);
  await expect(h1(page)).toHaveText(group.name);
  await expect(pencil(page)).toBeVisible();

  // Esc
  await openEditor(page, group.name);
  await nameField(page).fill("Nemmeno questo");
  await nameField(page).press("Escape");
  await expect(nameField(page)).toHaveCount(0);
  await expect(h1(page)).toHaveText(group.name);
  await expect(pencil(page)).toBeVisible();

  // The editor opens again with the stored name, not the discarded text.
  await openEditor(page, group.name);
  await cancelButton(page).click();

  expect(patches, "no PATCH").toHaveLength(0);
  expect(await groupNameViaApi(page, group.id)).toBe(group.name);
});

// ---- AC5: errors and double taps --------------------------------------------

test("M10-T16-AC5: an empty or blank name sends no request and shows the alert «Scrivi un nome per il playgroup.»", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac5_empty");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);

  await openEditor(page, group.name);
  await nameField(page).fill("");
  await saveButton(page).click();
  await expect(alertWith(page, EMPTY_ERROR)).toBeVisible();
  await expect(alertWith(page, EMPTY_ERROR)).toHaveText(EMPTY_ERROR);
  await expect(nameField(page)).toBeVisible();
  await expect(h1(page)).toHaveCount(0);

  await nameField(page).fill("    ");
  await nameField(page).press("Enter");
  await expect(alertWith(page, EMPTY_ERROR)).toBeVisible();
  await expect(nameField(page)).toHaveValue("    ");

  expect(patches, "no PATCH").toHaveLength(0);
  expect(await groupNameViaApi(page, group.id)).toBe(group.name);
});

test("M10-T16-AC5: a server error keeps the text and shows the alert «Nome non salvato. Riprova.»", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac5_500");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);
  await routePatch(page, group.id, (route) =>
    route.fulfill({ status: 500, json: { error: "internal" } }),
  );
  const typed = "Nome che non passa";

  await openEditor(page, group.name);
  await nameField(page).fill(typed);
  await saveButton(page).click();

  await expect(alertWith(page, SAVE_ERROR)).toBeVisible();
  await expect(alertWith(page, SAVE_ERROR)).toHaveText(SAVE_ERROR);
  await expect(nameField(page)).toBeVisible();
  await expect(nameField(page)).toHaveValue(typed);
  await expect(saveButton(page)).toBeEnabled();
  await expect(h1(page)).toHaveCount(0);
  expect(patches).toHaveLength(1);
  expect(await groupNameViaApi(page, group.id)).toBe(group.name);
});

test("M10-T16-AC5: a network error keeps the text and shows the alert «Nome non salvato. Riprova.»", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac5_net");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);
  await routePatch(page, group.id, (route) => route.abort("failed"));
  const typed = "Nome senza rete";

  await openEditor(page, group.name);
  await nameField(page).fill(typed);
  await saveButton(page).click();

  await expect(alertWith(page, SAVE_ERROR)).toBeVisible();
  await expect(nameField(page)).toHaveValue(typed);
  await expect(saveButton(page)).toBeEnabled();
  await expect(h1(page)).toHaveCount(0);
  expect(patches).toHaveLength(1);
  expect(await groupNameViaApi(page, group.id)).toBe(group.name);
});

test("M10-T16-AC5: while saving «Salva» is disabled and two taps send one PATCH", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac5_busy");
  await openGroup(page, group);
  const patches = recordPatches(page, group.id);
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await routePatch(page, group.id, async (route) => {
    await released;
    await route.continue();
  });
  const newName = playgroupName();

  await openEditor(page, group.name);
  await nameField(page).fill(newName);
  await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  // The second tap lands on the disabled button.
  await saveButton(page).click({ force: true });
  await nameField(page).press("Enter");
  expect(patches, "one PATCH in flight").toHaveLength(1);

  release();
  await expect(h1(page)).toHaveText(newName);
  await expect(pencil(page)).toBeFocused();
  expect(patches, "one PATCH in total").toHaveLength(1);
  expect(await groupNameViaApi(page, group.id)).toBe(newName);
});

// ---- AC6: the new name everywhere, no horizontal scroll -----------------------

test("M10-T16-AC6: after a rename and a reload the new name shows in the menu, in the home and in the back link of the draft and of the statistics", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac6_where");
  const draftId = await createDraftViaApi(page, group.id);
  await openGroup(page, group);
  const newName = playgroupName();

  await openEditor(page, group.name);
  await nameField(page).fill(newName);
  await saveButton(page).click();
  await expect(h1(page)).toHaveText(newName);

  await page.reload();
  await expect(h1(page)).toHaveText(newName);

  // Menu ☰, section «Playgroup».
  await menuButton(page).click();
  const menuSection = menuPlaygroups(page);
  await expect(menuSection).toBeVisible();
  await expect(
    menuSection.getByRole("link", { name: newName, exact: true }),
  ).toHaveAttribute("href", `/g/${group.id}`);
  await expect(menuSection.getByText(group.name, { exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");

  // Home, «I tuoi playgroup».
  await page.goto("/");
  const homeSection = homePlaygroups(page);
  await expect(homeSection).toHaveCount(1);
  await expect(homeSection.locator(`a[href="/g/${group.id}"]`)).toContainText(
    newName,
  );
  await expect(homeSection.getByText(group.name, { exact: true })).toHaveCount(
    0,
  );

  // «← <name>» of the draft page and of the statistics.
  await page.goto(`/d/${draftId}`);
  await expectPlaygroupBack(page, newName, group.id);
  await page.goto(`/g/${group.id}/stats`);
  await expectPlaygroupBack(page, newName, group.id);
});

test("M10-T16-AC6: a 60-character name without spaces causes no horizontal scroll on the group page, its editor, the home, the menu, the draft and the statistics", async ({
  page,
}) => {
  const group = await ownerGroup(page, "ac6_long", longName());
  expect(group.name).toHaveLength(MAX_NAME);
  const draftId = await createDraftViaApi(page, group.id);

  // Group page, title.
  await openGroup(page, group);
  await expect(pencil(page)).toBeVisible();
  const pencilBox = await boxOf(pencil(page), "pencil");
  expect(pencilBox.x + pencilBox.width, "pencil on screen").toBeLessThanOrEqual(
    PHONE_WIDTH,
  );
  await expectNoHorizontalScroll(page, "group page");

  // Group page, editor.
  await openEditor(page, group.name);
  await expect(saveButton(page)).toBeVisible();
  await expect(cancelButton(page)).toBeVisible();
  await expectNoHorizontalScroll(page, "group editor");
  for (const [what, locator] of [
    ["field", nameField(page)],
    ["Salva", saveButton(page)],
    ["Annulla", cancelButton(page)],
  ] as const) {
    const box = await boxOf(locator, what);
    expect(box.x, `${what} left`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${what} right`).toBeLessThanOrEqual(PHONE_WIDTH);
  }

  // Rename to another 60-character name: the saved title fits too.
  const renamed = longName();
  await nameField(page).fill(renamed);
  await saveButton(page).click();
  await expect(h1(page)).toHaveText(renamed);
  await expectNoHorizontalScroll(page, "group page after the rename");

  // Home.
  await page.goto("/");
  await expect(
    homePlaygroups(page).locator(`a[href="/g/${group.id}"]`),
  ).toContainText(renamed);
  await expectNoHorizontalScroll(page, "home");

  // Menu.
  await menuButton(page).click();
  await expect(
    menuPlaygroups(page).getByRole("link", { name: renamed, exact: true }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page, "menu");
  await page.keyboard.press("Escape");

  // Draft and statistics.
  await page.goto(`/d/${draftId}`);
  await expectPlaygroupBack(page, renamed, group.id);
  await expectNoHorizontalScroll(page, "draft");
  await page.goto(`/g/${group.id}/stats`);
  await expectPlaygroupBack(page, renamed, group.id);
  await expectNoHorizontalScroll(page, "stats");
});
