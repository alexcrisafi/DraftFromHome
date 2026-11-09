import type { Locator, Page } from "@playwright/test";
import { expect, loginAs, test, uniqueUserName } from "./fixtures";

// Acceptance tests for M10-T12, Playwright project "dev": no group form in
// the home (D-062, A-054, D-035; changes the home form of M2-T5). No request
// leaves localhost. M10-T12-AC3..AC6 are superseded by D-065: the group is
// created on the page /gruppi/nuovo (M10-T15, m10-t15a-menu-pages.dev.spec.ts).
//
// UI contract (texts in Italian):
// - The home (`main`) has no heading «Nuovo gruppo», no field «Nome del
//   gruppo» and no button «Crea gruppo», with or without groups.
// - Without groups the home says exactly «Non sei ancora in un playgroup:
//   crealo dal menu ☰ o apri un link d'invito.»; the ☰ is in an
//   aria-hidden span, the text content is unchanged.

const PHONE_ZONE = "Europe/Rome";

const EMPTY_HOME_TEXT =
  "Non sei ancora in un playgroup: crealo dal menu ☰ o apri un link d'invito.";
const OLD_EMPTY_HOME_TEXT = "Non sei ancora in nessun gruppo";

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

async function groupsViaApi(page: Page): Promise<GroupView[]> {
  const res = await page.request.get("/api/groups");
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as GroupView[];
}

// ---- Locators ---------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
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
