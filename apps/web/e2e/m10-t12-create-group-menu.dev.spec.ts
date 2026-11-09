import type { Locator, Page, Request } from "@playwright/test";
import { expect, loginAs, test, uniqueUserName } from "./fixtures";

// Acceptance tests for M10-T12, Playwright project "dev": a group is created
// only from the ☰ menu (D-062, A-054, D-035; changes M10-T3-AC5 and the home
// form of M2-T5). No request leaves localhost.
//
// UI contract (texts in Italian):
// - The home (`main`) has no heading «Nuovo gruppo», no field «Nome del
//   gruppo» and no button «Crea gruppo», with or without groups.
// - Without groups the home says exactly «Non sei ancora in un gruppo:
//   crealo dal menu ☰ o apri un link d'invito.»; the ☰ is in an
//   aria-hidden span, the text content is unchanged.
// - In the dialog «Menu», «Crea gruppo» is a disclosure button with
//   aria-expanded="false"|"true" and, while open, aria-controls with the id
//   of the element that holds the form. A tap opens, inside the menu, a
//   textbox «Nome del gruppo» (maxLength 60, focused on open) and a submit
//   button «Crea»; the menu stays open. A second tap closes the form. Every
//   time the menu opens, the form is closed.
// - «Crea», or Enter in the field, sends POST /api/groups with the trimmed
//   name, closes the menu (focus back on ☰) and opens /g/<id>.
// - Empty or blank name: no request, a role="alert" «Scrivi un nome per il
//   gruppo.» in the menu. Server or network error: the menu stays open, the
//   value stays, a role="alert" «Non è stato possibile creare il gruppo.
//   Riprova.». While the request runs «Crea» is disabled: two taps, one POST.
// - At 390×844, with the form open and many groups: no horizontal scroll,
//   field and «Crea» ≥ 44 px tall and on screen; Esc and «Chiudi» close the
//   menu with the focus back on ☰ (M10-T2-AC1).

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const TOUCH_MIN = 44;
const PHONE_ZONE = "Europe/Rome";
// Same limit as the Worker (D-035).
const MAX_GROUP_NAME_LENGTH = 60;
const MANY_GROUPS = 6;
const UUID_PATH =
  /^\/g\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const EMPTY_HOME_TEXT =
  "Non sei ancora in un gruppo: crealo dal menu ☰ o apri un link d'invito.";
const OLD_EMPTY_HOME_TEXT = "Non sei ancora in nessun gruppo";
const EMPTY_NAME_ERROR = "Scrivi un nome per il gruppo.";
const CREATE_ERROR = "Non è stato possibile creare il gruppo. Riprova.";

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };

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

async function groupsViaApi(page: Page): Promise<GroupView[]> {
  const res = await page.request.get("/api/groups");
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupView[];
}

async function groupViaApi(page: Page, groupId: string): Promise<GroupView> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupView;
}

function isCreateGroup(request: Request): boolean {
  return (
    request.method() === "POST" &&
    new URL(request.url()).pathname === "/api/groups"
  );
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

function pathnameOf(page: Page): string {
  return new URL(page.url()).pathname;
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

function createGroupButton(page: Page): Locator {
  return menuDialog(page).getByRole("button", {
    name: "Crea gruppo",
    exact: true,
  });
}

function nameField(page: Page): Locator {
  return menuDialog(page).getByRole("textbox", {
    name: "Nome del gruppo",
    exact: true,
  });
}

function submitButton(page: Page): Locator {
  return menuDialog(page).getByRole("button", { name: "Crea", exact: true });
}

function menuAlert(page: Page, text: string): Locator {
  return menuDialog(page).getByRole("alert").filter({ hasText: text });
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
  return dialog;
}

async function expectMenuClosedWithFocusBack(page: Page): Promise<void> {
  await expect(menuDialog(page)).toBeHidden();
  await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect(menuButton(page)).toBeFocused();
}

// The form of «Crea gruppo» is closed: collapsed button, no field, no «Crea».
async function expectFormClosed(page: Page, label: string): Promise<void> {
  const toggle = createGroupButton(page);
  await expect(toggle, `«Crea gruppo», ${label}`).toBeVisible();
  await expect(toggle, `collapsed, ${label}`).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(nameField(page), `no field, ${label}`).toBeHidden();
  await expect(submitButton(page), `no «Crea», ${label}`).toBeHidden();
}

// Taps «Crea gruppo» and checks the form is open in the menu, field focused.
async function openForm(page: Page): Promise<Locator> {
  const toggle = createGroupButton(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(menuDialog(page), "the menu stays open").toBeVisible();
  const field = nameField(page);
  await expect(field).toBeVisible();
  await expect(field).toBeFocused();
  await expect(submitButton(page)).toBeVisible();
  return field;
}

// The whole element is on the 390×844 screen and nothing clips it.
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

// No horizontal scroll in the drawer nor in the page; every link, button
// and input of the drawer inside the screen width.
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
  for (const target of await dialog.locator("a, button, input").all()) {
    const box = await target.boundingBox();
    const label =
      (await target.getAttribute("aria-label")) ??
      ((await target.textContent())?.trim() || "input");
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

// Every link, button and input of the menu is ≥ 44 px tall.
async function expectTappableHeights(page: Page): Promise<void> {
  const targets = await menuDialog(page).locator("a, button, input").all();
  expect(targets.length).toBeGreaterThan(1);
  for (const target of targets) {
    const box = await target.boundingBox();
    const label =
      (await target.getAttribute("aria-label")) ??
      ((await target.textContent())?.trim() || "input");
    expect(box, `bounding box of «${label}»`).not.toBeNull();
    expect(box?.height ?? 0, `height of «${label}»`).toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
  }
}

// The home has loaded its list of groups.
async function gotoHomeLoaded(page: Page): Promise<void> {
  const groupsLoaded = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === "/api/groups",
  );
  await page.goto("/");
  await groupsLoaded;
  await expect(mainOf(page).getByText("Caricamento…")).toHaveCount(0);
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T12 no group form in the home", () => {
  test("M10-T12-AC1: the home has no «Nuovo gruppo», «Nome del gruppo» nor «Crea gruppo», with and without groups", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_nohomeform"));

    async function expectNoForm(label: string): Promise<void> {
      const main = mainOf(page);
      await expect(main).toBeVisible();
      await expect(
        main.getByRole("heading", { name: "Nuovo gruppo" }),
        `no «Nuovo gruppo», ${label}`,
      ).toHaveCount(0);
      await expect(
        main.getByLabel("Nome del gruppo"),
        `no «Nome del gruppo», ${label}`,
      ).toHaveCount(0);
      await expect(
        main.getByRole("button", { name: "Crea gruppo" }),
        `no «Crea gruppo», ${label}`,
      ).toHaveCount(0);
    }

    // Without groups.
    await gotoHomeLoaded(page);
    expect(await groupsViaApi(page)).toEqual([]);
    await expectNoForm("without groups");

    // With a group.
    const group = await createGroupViaApi(page);
    await gotoHomeLoaded(page);
    await expect(
      mainOf(page).getByRole("link", { name: group.name }),
    ).toBeVisible();
    await expectNoForm("with a group");
    await page.screenshot({ path: "test-results/m10-t12-ac1-home.png" });
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M10-T12 empty home", () => {
  test("M10-T12-AC2: without groups the home points to the ☰ menu and to invite links", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_emptyhome"));
    await gotoHomeLoaded(page);
    expect(await groupsViaApi(page)).toEqual([]);

    const main = mainOf(page);
    const note = main.getByText(EMPTY_HOME_TEXT, { exact: true });
    await expect(note).toBeVisible();
    await expect(note).toHaveText(EMPTY_HOME_TEXT);
    // The ☰ is decoration: hidden from screen readers.
    await expect(note.locator('[aria-hidden="true"]')).toHaveText("☰");
    await expect(main.getByText(OLD_EMPTY_HOME_TEXT)).toHaveCount(0);
    await page.screenshot({ path: "test-results/m10-t12-ac2-empty-home.png" });
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M10-T12 «Crea gruppo» opens a form in the menu", () => {
  test("M10-T12-AC3: «Crea gruppo» is a disclosure button: one tap opens the focused field and «Crea», another closes it", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_disclosure"));
    const group = await createGroupViaApi(page);
    const groupPath = `/g/${encodeURIComponent(group.id)}`;

    for (const start of ["/", groupPath]) {
      await page.goto(start);
      await openMenu(page);
      await expectFormClosed(page, `first open from ${start}`);

      // First tap: the form opens inside the menu, the page does not change.
      const field = await openForm(page);
      expect(pathnameOf(page), `no navigation from ${start}`).toBe(start);
      const toggle = createGroupButton(page);
      const controls = await toggle.getAttribute("aria-controls");
      expect(controls, "aria-controls while open").toBeTruthy();
      const region = page.locator(`[id="${controls ?? ""}"]`);
      await expect(region).toHaveCount(1);
      await expect(
        menuDialog(page).locator(`[id="${controls ?? ""}"]`),
        "the controlled element is inside the menu",
      ).toHaveCount(1);
      await expect(
        region.getByRole("textbox", { name: "Nome del gruppo", exact: true }),
      ).toBeVisible();
      await expect(
        region.getByRole("button", { name: "Crea", exact: true }),
      ).toBeVisible();
      await expect(field).toHaveValue("");

      // Second tap: the form closes, the menu stays open.
      await toggle.click();
      await expect(menuDialog(page)).toBeVisible();
      await expectFormClosed(page, `second tap from ${start}`);

      // Open, type, close the menu with «Chiudi»: closed when it opens again.
      await (await openForm(page)).fill(uniqueGroupName());
      await menuDialog(page)
        .getByRole("button", { name: "Chiudi", exact: true })
        .click();
      await expectMenuClosedWithFocusBack(page);
      await openMenu(page);
      await expectFormClosed(page, `reopened after «Chiudi» from ${start}`);

      // Same after Esc.
      await openForm(page);
      await page.keyboard.press("Escape");
      await expectMenuClosedWithFocusBack(page);
      await openMenu(page);
      await expectFormClosed(page, `reopened after Esc from ${start}`);
      await page.keyboard.press("Escape");
      await expectMenuClosedWithFocusBack(page);
    }
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M10-T12 create a group from the menu", () => {
  async function expectCreated(
    page: Page,
    submit: (field: Locator) => Promise<void>,
    start: string,
  ): Promise<void> {
    const name = uniqueGroupName();
    await page.goto(start);
    await openMenu(page);
    const field = await openForm(page);
    await field.fill(`  ${name}  `);

    const posted = page.waitForRequest(isCreateGroup);
    const answered = page.waitForResponse((response) =>
      isCreateGroup(response.request()),
    );
    await submit(field);
    const request = await posted;
    expect(request.postDataJSON(), "the trimmed name").toEqual({ name });
    const response = await answered;
    expect(response.status()).toBe(201);
    const created = (await response.json()) as GroupView;
    expect(created.name).toBe(name);

    await expect.poll(() => pathnameOf(page)).toMatch(UUID_PATH);
    expect(pathnameOf(page)).toBe(`/g/${created.id}`);
    await expect(
      mainOf(page).getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    await expectMenuClosedWithFocusBack(page);
    expect((await groupViaApi(page, created.id)).name).toBe(name);
  }

  test("M10-T12-AC4: «Crea» creates the group with the trimmed name and opens /g/<id> with the menu closed", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_create"));
    await expectCreated(
      page,
      (field) => submitButton(field.page()).click(),
      "/",
    );
    await page.screenshot({ path: "test-results/m10-t12-ac4-group.png" });
  });

  test("M10-T12-AC4: Enter in the field creates the group too, from a group page", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_enter"));
    const other = await createGroupViaApi(page);
    await expectCreated(
      page,
      (field) => field.press("Enter"),
      `/g/${encodeURIComponent(other.id)}`,
    );
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M10-T12 errors and double taps", () => {
  test("M10-T12-AC5: an empty or blank name sends nothing and shows «Scrivi un nome per il gruppo.»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_empty"));
    await page.goto("/");
    const posts = recordCreateGroupPosts(page);
    await openMenu(page);
    const field = await openForm(page);

    // Empty.
    await submitButton(page).click();
    await expect(menuAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await expect(menuDialog(page)).toBeVisible();
    expect(posts, "no request with an empty name").toHaveLength(0);

    // Only spaces, with «Crea» and with Enter.
    await field.fill("   ");
    await submitButton(page).click();
    await expect(menuAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await field.press("Enter");
    await expect(menuAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await expect(menuDialog(page)).toBeVisible();
    expect(pathnameOf(page)).toBe("/");
    expect(posts, "no request with a blank name").toHaveLength(0);
    expect(await groupsViaApi(page)).toEqual([]);
  });

  test("M10-T12-AC5: the name field takes at most 60 characters", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_maxlen"));
    await page.goto("/");
    await openMenu(page);
    const field = await openForm(page);
    await expect(field).toHaveAttribute(
      "maxlength",
      String(MAX_GROUP_NAME_LENGTH),
    );

    const typed = `Gruppo${"y".repeat(MAX_GROUP_NAME_LENGTH)}`;
    expect(typed.length).toBeGreaterThan(MAX_GROUP_NAME_LENGTH);
    await field.pressSequentially(typed);
    const kept = typed.slice(0, MAX_GROUP_NAME_LENGTH);
    await expect(field).toHaveValue(kept);

    const posted = page.waitForRequest(isCreateGroup);
    await submitButton(page).click();
    expect((await posted).postDataJSON()).toEqual({ name: kept });
    await expect.poll(() => pathnameOf(page)).toMatch(UUID_PATH);
  });

  test("M10-T12-AC5: a server or network error keeps the menu open with the name and shows the error", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_error"));
    await page.goto("/");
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

      await openMenu(page);
      const field = await openForm(page);
      await field.fill(name);
      const posted = page.waitForRequest(isCreateGroup);
      await submitButton(page).click();
      await posted;

      await expect(
        menuAlert(page, CREATE_ERROR),
        `error shown after a ${failure} error`,
      ).toBeVisible();
      await expect(menuDialog(page), `menu open, ${failure}`).toBeVisible();
      await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
      await expect(field, `name kept, ${failure}`).toHaveValue(name);
      await expect(
        submitButton(page),
        `«Crea» usable again, ${failure}`,
      ).toBeEnabled();
      expect(pathnameOf(page)).toBe("/");

      await page.unrouteAll({ behavior: "wait" });
      await page.keyboard.press("Escape");
      await expectMenuClosedWithFocusBack(page);
    }
    expect(await groupsViaApi(page)).toEqual([]);
  });

  test("M10-T12-AC5: «Crea» is disabled while the request runs: two taps make one POST", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_double"));
    await page.goto("/");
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

    await openMenu(page);
    const field = await openForm(page);
    await field.fill(name);
    const crea = submitButton(page);

    // Two quick taps, then one more on the disabled button.
    await crea.dblclick();
    await expect(crea, "disabled while the request runs").toBeDisabled();
    await crea.click({ force: true });
    await expect.poll(() => routed).toBe(1);
    expect(posts).toHaveLength(1);

    release();
    await expect.poll(() => pathnameOf(page)).toMatch(UUID_PATH);
    await expectMenuClosedWithFocusBack(page);
    expect(posts, "one POST").toHaveLength(1);
    expect(routed).toBe(1);
    const mine = (await groupsViaApi(page)).filter((g) => g.name === name);
    expect(mine, "one group created").toHaveLength(1);
  });
});

// ---- AC6 ------------------------------------------------------------------

test.describe("M10-T12 menu layout with the form open", () => {
  test("M10-T12-AC6: with the form open and many groups no horizontal scroll, 44 px field and «Crea» on screen, Esc and «Chiudi» close", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t12_layout"));
    const groups: GroupView[] = [];
    for (let i = 0; i < MANY_GROUPS; i += 1) {
      groups.push(await createGroupViaApi(page, longGroupName()));
    }
    for (const group of groups) {
      expect(group.name).toHaveLength(MAX_GROUP_NAME_LENGTH);
    }
    await page.goto("/");
    await openMenu(page);
    await expect(menuDialog(page).getByRole("group")).toHaveCount(MANY_GROUPS);
    const drawer = await menuDialog(page).evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(
      drawer.scrollHeight,
      "the drawer is taller than the screen",
    ).toBeGreaterThan(drawer.clientHeight);

    const field = await openForm(page);
    await expectOnScreen(field, "«Nome del gruppo»");
    await expectOnScreen(submitButton(page), "«Crea»");
    await field.fill(longGroupName());
    await expectNoHorizontalScroll(page);
    await expectTappableHeights(page);
    await expectOnScreen(field, "«Nome del gruppo» with a long name");
    await expectOnScreen(submitButton(page), "«Crea» with a long name");

    // With the error of an empty name too.
    await field.fill("");
    await submitButton(page).click();
    await expect(menuAlert(page, EMPTY_NAME_ERROR)).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTappableHeights(page);
    await page.screenshot({ path: "test-results/m10-t12-ac6-menu-form.png" });

    // Esc closes the menu and the focus goes back to ☰.
    await field.focus();
    await page.keyboard.press("Escape");
    await expectMenuClosedWithFocusBack(page);

    // «Chiudi» closes it too, with the form open.
    await openMenu(page);
    await openForm(page);
    await menuDialog(page)
      .getByRole("button", { name: "Chiudi", exact: true })
      .click();
    await expectMenuClosedWithFocusBack(page);
  });
});
