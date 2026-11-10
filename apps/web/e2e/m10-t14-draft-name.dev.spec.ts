import type { BrowserContext, Locator, Page, Request } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  getTableViaApi,
  importFixtureCube,
  joinDraftViaApi,
  loginAs,
  pickViaApi,
  returnToForeground,
  seedLobbyDraft,
  startDraftViaApi,
  test,
  uniqueUserName,
  type SeededUser,
} from "./fixtures";

// Acceptance tests for M10-T14, Playwright project "dev": the draft name
// (D-064, A-064, DEV-016). Drafts are seeded through the API (fixtures.ts):
// no request leaves localhost.
//
// UI contract (texts in Italian), draft page /d/<id>:
// - In setup and in the lobby the admin sees, at the top and above the
//   heading «Cubo» (in the lobby also above the lobby panel «Iscritti»), a
//   text field labelled «Nome del draft»: optional, maxlength="60", with the
//   cube name as placeholder once the cube is imported, and the button
//   «Salva». «Salva», or Enter in the field, sends PATCH /api/drafts/<id>
//   with {name}. The h1 shows the new title as soon as the PATCH answers,
//   and after a reload. With the field empty the title falls back to the
//   cube name, or «Nuovo draft» without one. A failed PATCH shows «Nome non
//   salvato. Riprova.» and keeps the text. «Salva» is disabled while the
//   PATCH is on its way. The refresh (every 30 s, and on the return to the
//   foreground) never overwrites the text being typed.
// - The h1 is draftTitle(name, cubeName) (M10-T14-AC7) for every member,
//   also on the table and on a finished draft. Members who are not the admin
//   never see the field; after the start nobody sees it.
// - «Nuovo draft» on the playgroup page: one tap, one POST with no body,
//   then /d/<id> with the field at the top (M10-T15-AC9).
// - The draft title (name, else cube name) is the title of the draft in the
//   home «I tuoi draft», in the menu «Draft in corso» and in the list of the
//   playgroup page. Long names wrap: no horizontal scroll at 390×844. The
//   field and «Salva» are at least 44 px tall.

const PHONE_WIDTH = 390;
const TOUCH_MIN = 44;
const MAX_NAME_LENGTH = 60;
// Name of the fixture cube of the CubeCobra fake (fakes/src/fixtures/cubecobra.ts).
const FIXTURE_CUBE_NAME = "Fixture Cube";
const NO_CUBE_TITLE = "Nuovo draft";
const SAVE_ERROR = "Nome non salvato. Riprova.";
// A small import: enough for the placeholder, quick to seed.
const SMALL_CUBE_CARDS = 20;
// Seeding a draft with the full fixture cube takes a while.
const ONE_DRAFT_TIMEOUT_MS = 120_000;
const TWO_DRAFTS_TIMEOUT_MS = 240_000;
const UUID_DRAFT_PATH =
  /^\/d\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type DraftView = {
  id: string;
  name?: string | null;
  status: string;
  cube: { name: string | null };
};

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageRect = { top: number; width: number; height: number };
type PageWindow = {
  document: {
    createRange(): {
      selectNodeContents(node: unknown): void;
      getClientRects(): ArrayLike<PageRect>;
    };
  };
};

// ---- API through the page session -----------------------------------------

async function okJson<T>(
  response: { status(): number; text(): Promise<string> },
  status: number,
  what: string,
): Promise<T> {
  const text = await response.text();
  expect(response.status(), `${what}: ${text}`).toBe(status);
  return JSON.parse(text) as T;
}

function draftApiPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

async function getDraftViaApi(page: Page, draftId: string): Promise<DraftView> {
  return okJson<DraftView>(
    await page.request.get(draftApiPath(draftId)),
    200,
    "GET draft",
  );
}

async function nameViaApi(
  page: Page,
  draftId: string,
  name: string | null,
): Promise<void> {
  await okJson<unknown>(
    await page.request.patch(draftApiPath(draftId), { data: { name } }),
    200,
    "PATCH name",
  );
}

async function newPerson(
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<SeededUser> {
  const page = await (await openContext()).newPage();
  const name = uniqueUserName(prefix);
  await loginAs(page, name);
  const me = await okJson<{ id: string }>(
    await page.request.get("/api/me"),
    200,
    "GET /api/me",
  );
  return { page, name, userId: me.id };
}

type SetupDraft = { groupId: string; draftId: string; members: SeededUser[] };

// A playgroup of the admin of `page` (logged in here) with `members` other
// members, and a draft in setup. With `cubeCards`, that many cards of the
// fixture cube are imported.
async function seedSetupDraft(options: {
  page: Page;
  openContext: () => Promise<BrowserContext>;
  prefix: string;
  members?: number;
  cubeCards?: number;
}): Promise<SetupDraft> {
  const { page, openContext, prefix } = options;
  await loginAs(page, uniqueUserName(`${prefix}_admin`));
  const group = await okJson<{ id: string }>(
    await page.request.post("/api/groups", {
      data: { name: `Playgroup ${crypto.randomUUID().slice(0, 8)}` },
    }),
    201,
    "POST group",
  );
  const members: SeededUser[] = [];
  if ((options.members ?? 0) > 0) {
    const invite = await okJson<{ token: string }>(
      await page.request.post(
        `/api/groups/${encodeURIComponent(group.id)}/invites`,
      ),
      201,
      "POST invite",
    );
    for (let i = 0; i < (options.members ?? 0); i += 1) {
      const member = await newPerson(openContext, `${prefix}_m${i + 1}`);
      await okJson<unknown>(
        await member.page.request.post(
          `/api/invites/${encodeURIComponent(invite.token)}/join`,
        ),
        200,
        "POST invite join",
      );
      members.push(member);
    }
  }
  const draft = await okJson<{ id: string }>(
    await page.request.post(
      `/api/groups/${encodeURIComponent(group.id)}/drafts`,
    ),
    201,
    "POST draft",
  );
  if (options.cubeCards !== undefined) {
    await importFixtureCube(page, draft.id, options.cubeCards);
  }
  return { groupId: group.id, draftId: draft.id, members };
}

function pathOf(url: string): string {
  return new URL(url).pathname;
}

function isNamePatch(request: Request, draftId: string): boolean {
  return (
    request.method() === "PATCH" &&
    pathOf(request.url()) === draftApiPath(draftId)
  );
}

function patchBody(request: Request): Record<string, unknown> {
  return JSON.parse(request.postData() ?? "null") as Record<string, unknown>;
}

// ---- Locators -----------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function title(page: Page): Locator {
  return mainOf(page).getByRole("heading", { level: 1 });
}

function nameField(page: Page): Locator {
  return mainOf(page).getByRole("textbox", {
    name: "Nome del draft",
    exact: true,
  });
}

function saveButton(page: Page): Locator {
  return mainOf(page).getByRole("button", { name: "Salva", exact: true });
}

function cubeHeading(page: Page): Locator {
  return mainOf(page).getByRole("heading", { name: "Cubo", exact: true });
}

function lobbyHeading(page: Page): Locator {
  return mainOf(page).getByRole("heading", { name: "Iscritti", exact: true });
}

function menuButton(page: Page): Locator {
  return page.getByRole("button", { name: "Menu", exact: true });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

async function topOf(target: Locator, label: string): Promise<number> {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box?.y ?? 0;
}

async function heightOf(target: Locator, label: string): Promise<number> {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box?.height ?? 0;
}

async function openDraft(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(title(page)).toBeVisible();
}

async function expectNoHorizontalScroll(
  page: Page,
  label: string,
): Promise<void> {
  const width = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(width, `${label}: no horizontal scroll`).toBeLessThanOrEqual(
    PHONE_WIDTH,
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

// A name of 60 characters without spaces.
function longName(): string {
  return `Lunghissimo${crypto.randomUUID().replaceAll("-", "")}`.padEnd(
    MAX_NAME_LENGTH,
    "x",
  );
}

// Saves `name` with «Salva» and waits for the PATCH; returns its body.
async function saveWithButton(
  page: Page,
  draftId: string,
  name: string,
): Promise<Record<string, unknown>> {
  await expect(nameField(page)).toBeVisible();
  await nameField(page).fill(name);
  const sent = page.waitForRequest((r) => isNamePatch(r, draftId));
  const answered = page.waitForResponse((r) =>
    isNamePatch(r.request(), draftId),
  );
  await saveButton(page).click();
  const request = await sent;
  expect((await answered).status()).toBe(200);
  return patchBody(request);
}

// ---- AC8 ------------------------------------------------------------------------

test.describe("M10-T14 the name field for the admin", () => {
  test("M10-T14-AC8: in setup the admin sees «Nome del draft» above «Cubo», maxlength 60, the cube name as placeholder, and «Salva»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_field",
    });
    // Before the import: the field is there already.
    await openDraft(page, setup.draftId);
    await expect(nameField(page)).toBeVisible();
    await expect(nameField(page)).toHaveAttribute("maxlength", "60");
    await expect(saveButton(page)).toBeVisible();
    await expect(title(page)).toHaveText(NO_CUBE_TITLE);

    // After the import the placeholder is the cube name.
    await importFixtureCube(page, setup.draftId, SMALL_CUBE_CARDS);
    const view = await getDraftViaApi(page, setup.draftId);
    expect(view.cube.name).toBe(FIXTURE_CUBE_NAME);
    await openDraft(page, setup.draftId);
    await expect(nameField(page)).toHaveAttribute(
      "placeholder",
      FIXTURE_CUBE_NAME,
    );
    await expect(nameField(page)).toHaveValue("");
    await expect(cubeHeading(page)).toBeVisible();
    expect(await topOf(nameField(page), "the field")).toBeLessThan(
      await topOf(cubeHeading(page), "«Cubo»"),
    );
    expect(await topOf(saveButton(page), "«Salva»")).toBeLessThan(
      await topOf(cubeHeading(page), "«Cubo»"),
    );
    // Not more than 60 characters can be typed.
    await nameField(page).fill("");
    await nameField(page).pressSequentially("y".repeat(MAX_NAME_LENGTH + 5));
    await expect(nameField(page)).toHaveValue("y".repeat(MAX_NAME_LENGTH));
  });

  test("M10-T14-AC8: in the lobby the field is above the lobby panel and above «Cubo»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      members: 0,
      packSize: 5,
      prefix: "m10t14_lobbyfield",
    });
    await openDraft(page, lobby.draftId);
    await expect(nameField(page)).toBeVisible();
    await expect(nameField(page)).toHaveAttribute("maxlength", "60");
    await expect(nameField(page)).toHaveAttribute(
      "placeholder",
      FIXTURE_CUBE_NAME,
    );
    await expect(lobbyHeading(page)).toBeVisible();
    await expect(cubeHeading(page)).toBeVisible();
    const fieldTop = await topOf(nameField(page), "the field");
    expect(fieldTop).toBeLessThan(
      await topOf(lobbyHeading(page), "«Iscritti»"),
    );
    expect(fieldTop).toBeLessThan(await topOf(cubeHeading(page), "«Cubo»"));
  });

  test("M10-T14-AC8: «Salva» and Enter send a PATCH; the title changes at once and after a reload", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_save",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await openDraft(page, setup.draftId);
    await expect(title(page)).toHaveText(FIXTURE_CUBE_NAME);

    const first = await saveWithButton(page, setup.draftId, "Draft del lunedì");
    expect(first.name).toBe("Draft del lunedì");
    await expect(title(page)).toHaveText("Draft del lunedì");

    // Enter in the field.
    await nameField(page).fill("Draft del martedì");
    const sent = page.waitForRequest((r) => isNamePatch(r, setup.draftId));
    const answered = page.waitForResponse((r) =>
      isNamePatch(r.request(), setup.draftId),
    );
    await nameField(page).press("Enter");
    expect(patchBody(await sent).name).toBe("Draft del martedì");
    expect((await answered).status()).toBe(200);
    await expect(title(page)).toHaveText("Draft del martedì");
    // Enter did not reload the page.
    expect(pathOf(page.url())).toBe(`/d/${setup.draftId}`);

    await page.reload();
    await expect(title(page)).toHaveText("Draft del martedì");
    expect((await getDraftViaApi(page, setup.draftId)).name).toBe(
      "Draft del martedì",
    );
  });

  test("M10-T14-AC8: with the field empty the title is the cube name, or «Nuovo draft» without a cube", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const withCube = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_empty",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await openDraft(page, withCube.draftId);
    await saveWithButton(page, withCube.draftId, "Draft da togliere");
    await expect(title(page)).toHaveText("Draft da togliere");
    const cleared = await saveWithButton(page, withCube.draftId, "");
    expect([null, ""]).toContain(cleared.name);
    await expect(title(page)).toHaveText(FIXTURE_CUBE_NAME);
    await page.reload();
    await expect(title(page)).toHaveText(FIXTURE_CUBE_NAME);
    expect((await getDraftViaApi(page, withCube.draftId)).name).toBeNull();

    // A draft without a cube in the same playgroup.
    const bare = await okJson<{ id: string }>(
      await page.request.post(
        `/api/groups/${encodeURIComponent(withCube.groupId)}/drafts`,
      ),
      201,
      "POST draft",
    );
    await openDraft(page, bare.id);
    await expect(title(page)).toHaveText(NO_CUBE_TITLE);
    await saveWithButton(page, bare.id, "Senza cubo");
    await expect(title(page)).toHaveText("Senza cubo");
    await saveWithButton(page, bare.id, "   ");
    await expect(title(page)).toHaveText(NO_CUBE_TITLE);
  });

  test("M10-T14-AC8: an error shows «Nome non salvato. Riprova.» and keeps the text", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_error",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await openDraft(page, setup.draftId);
    await page.route(`**${draftApiPath(setup.draftId)}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });
    await expect(nameField(page)).toBeVisible();
    await nameField(page).fill("Nome che non passa");
    await saveButton(page).click();
    await expect(
      mainOf(page).getByText(SAVE_ERROR, { exact: true }),
    ).toBeVisible();
    await expect(nameField(page)).toHaveValue("Nome che non passa");
    await expect(title(page)).toHaveText(FIXTURE_CUBE_NAME);
    await expect(saveButton(page)).toBeEnabled();

    // Enter fails the same way.
    await nameField(page).press("Enter");
    await expect(
      mainOf(page).getByText(SAVE_ERROR, { exact: true }),
    ).toBeVisible();
    await expect(nameField(page)).toHaveValue("Nome che non passa");
    expect((await getDraftViaApi(page, setup.draftId)).name).toBeNull();
  });

  test("M10-T14-AC8: «Salva» is disabled while the PATCH is on its way", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_busy",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await openDraft(page, setup.draftId);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let patches = 0;
    await page.route(`**${draftApiPath(setup.draftId)}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      patches += 1;
      await held;
      await route.continue();
    });
    await expect(nameField(page)).toBeVisible();
    await nameField(page).fill("Draft lento");
    await saveButton(page).click();
    await expect(saveButton(page)).toBeDisabled();
    // Another tap and Enter send nothing more.
    await saveButton(page).click({ force: true });
    await nameField(page).press("Enter");
    release();
    await expect(title(page)).toHaveText("Draft lento");
    await expect(saveButton(page)).toBeEnabled();
    expect(patches).toBe(1);
  });

  test("M10-T14-AC8: the refresh on the return to the foreground keeps the text being typed", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_typing",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await nameViaApi(page, setup.draftId, "Nome salvato");
    await openDraft(page, setup.draftId);
    await expect(title(page)).toHaveText("Nome salvato");

    await nameField(page).fill("Sto scriv");
    // The name changes on the server meanwhile: the refresh must not
    // overwrite the field.
    await nameViaApi(page, setup.draftId, "Cambiato altrove");
    const refreshed = page.waitForResponse(
      (r) =>
        r.request().method() === "GET" &&
        pathOf(r.url()) === draftApiPath(setup.draftId),
    );
    await returnToForeground(page);
    expect((await refreshed).status()).toBe(200);
    await expect(title(page)).toHaveText("Cambiato altrove");
    await expect(nameField(page)).toHaveValue("Sto scriv");
    await nameField(page).pressSequentially("endo");
    await expect(nameField(page)).toHaveValue("Sto scrivendo");
  });
});

// ---- AC9 ------------------------------------------------------------------------

async function playToDone(
  players: readonly Page[],
  draftId: string,
): Promise<void> {
  const watcher = players[0];
  if (watcher === undefined) {
    throw new Error("no players");
  }
  for (let sweep = 0; ; sweep += 1) {
    expect(sweep, "sweeps").toBeLessThan(40);
    if ((await getTableViaApi(watcher, draftId)).status === "done") {
      return;
    }
    for (const player of players) {
      if ((await getPackViaApi(player, draftId)).pack !== null) {
        await pickViaApi(player, draftId);
      }
    }
  }
}

test.describe("M10-T14 the name for the members", () => {
  test("M10-T14-AC9: a member who is not the admin sees the name as title and no field, in setup and in the lobby", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_member",
      members: 1,
      cubeCards: SMALL_CUBE_CARDS,
    });
    const member = setup.members[0];
    if (member === undefined) {
      throw new Error("no member");
    }
    await nameViaApi(page, setup.draftId, "Draft degli amici");
    await openDraft(member.page, setup.draftId);
    await expect(title(member.page)).toHaveText("Draft degli amici");
    await expect(nameField(member.page)).toHaveCount(0);
    await expect(saveButton(member.page)).toHaveCount(0);

    const lobby = await seedLobbyDraft({
      page: await (await openContext()).newPage(),
      openContext,
      members: 1,
      packSize: 5,
      prefix: "m10t14_mlobby",
    });
    const lobbyMember = lobby.members[0];
    if (lobbyMember === undefined) {
      throw new Error("no member");
    }
    await nameViaApi(lobby.admin.page, lobby.draftId, "Lobby degli amici");
    await openDraft(lobbyMember.page, lobby.draftId);
    await expect(title(lobbyMember.page)).toHaveText("Lobby degli amici");
    await expect(lobbyHeading(lobbyMember.page)).toBeVisible();
    await expect(nameField(lobbyMember.page)).toHaveCount(0);
    // The admin does see it.
    await openDraft(lobby.admin.page, lobby.draftId);
    await expect(nameField(lobby.admin.page)).toBeVisible();
  });

  test("M10-T14-AC9: after the start nobody sees the field; the name is the title on the table and on the finished draft", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      members: 1,
      joinedMembers: 1,
      packSize: 5,
      prefix: "m10t14_started",
    });
    const member = lobby.members[0];
    if (member === undefined) {
      throw new Error("no member");
    }
    await nameViaApi(page, lobby.draftId, "Draft del venerdì");
    await startDraftViaApi(page, lobby.draftId);

    for (const person of [page, member.page]) {
      await openDraft(person, lobby.draftId);
      await expect(title(person)).toHaveText("Draft del venerdì");
      await expect(nameField(person)).toHaveCount(0);
      await expect(saveButton(person)).toHaveCount(0);
    }

    await playToDone([page, member.page], lobby.draftId);
    for (const person of [page, member.page]) {
      await openDraft(person, lobby.draftId);
      expect((await getDraftViaApi(person, lobby.draftId)).status).toBe("done");
      await expect(title(person)).toHaveText("Draft del venerdì");
      await expect(nameField(person)).toHaveCount(0);
    }
  });
});

// ---- AC10 -----------------------------------------------------------------------

test.describe("M10-T14 «Nuovo draft»", () => {
  test("M10-T14-AC10: one tap on «Nuovo draft» sends one POST with no body and opens /d/<id> with the field at the top", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m10t14_new"));
    const group = await okJson<{ id: string; name: string }>(
      await page.request.post("/api/groups", {
        data: { name: `Playgroup ${crypto.randomUUID().slice(0, 8)}` },
      }),
      201,
      "POST group",
    );
    const createPath = `/api/groups/${encodeURIComponent(group.id)}/drafts`;
    await page.goto(`/g/${group.id}`);
    await expect(
      mainOf(page).getByRole("heading", { level: 1, name: group.name }),
    ).toBeVisible();

    const posts: Request[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && pathOf(request.url()) === createPath) {
        posts.push(request);
      }
    });
    await mainOf(page)
      .getByRole("button", { name: "Nuovo draft", exact: true })
      .click();
    await page.waitForURL((url) => UUID_DRAFT_PATH.test(url.pathname));
    await expect(nameField(page)).toBeVisible();
    await expect(saveButton(page)).toBeVisible();
    await expect(nameField(page)).toHaveValue("");
    await expect(title(page)).toHaveText(NO_CUBE_TITLE);
    expect(await topOf(nameField(page), "the field")).toBeLessThan(
      await topOf(cubeHeading(page), "«Cubo»"),
    );

    expect(posts).toHaveLength(1);
    const [post] = posts;
    expect(post?.postData() ?? "").toBe("");
    const draftId = pathOf(page.url()).slice("/d/".length);
    expect((await getDraftViaApi(page, draftId)).name).toBeNull();
  });
});

// ---- AC11 -----------------------------------------------------------------------

function homeDraftItem(page: Page, draftId: string): Locator {
  return page
    .getByRole("region", { name: "I tuoi draft" })
    .getByRole("listitem")
    .filter({ has: page.locator(`a[href^="/d/${draftId}"]`) });
}

function menuDraftRow(page: Page, draftId: string): Locator {
  return menuDialog(page).locator(
    `a[href="/d/${draftId}"], a[href^="/d/${draftId}/"]`,
  );
}

function groupDraftRow(page: Page, draftId: string): Locator {
  return mainOf(page).locator(`a[href="/d/${draftId}"]`);
}

async function expectWraps(target: Locator, label: string): Promise<void> {
  await expect(target, label).toBeVisible();
  const box = await target.boundingBox();
  expect(box, label).not.toBeNull();
  expect(
    Math.round((box?.x ?? 0) + (box?.width ?? 0)),
    label,
  ).toBeLessThanOrEqual(PHONE_WIDTH);
  expect(await lineCount(target), `${label}: wraps`).toBeGreaterThanOrEqual(2);
}

test.describe("M10-T14 the name in the lists", () => {
  test("M10-T14-AC11: the home, the menu and the playgroup page show the draft name, else the cube name; long names wrap", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TWO_DRAFTS_TIMEOUT_MS);
    const named = await seedLobbyDraft({
      page,
      openContext,
      members: 0,
      packSize: 5,
      prefix: "m10t14_lists",
    });
    const name = longName();
    expect(name).toHaveLength(MAX_NAME_LENGTH);
    await nameViaApi(page, named.draftId, name);
    // A second draft of the same playgroup without a name; the admin joins.
    const unnamed = await okJson<{ id: string }>(
      await page.request.post(
        `/api/groups/${encodeURIComponent(named.groupId)}/drafts`,
      ),
      201,
      "POST draft",
    );
    await importFixtureCube(page, unnamed.id, SMALL_CUBE_CARDS);
    await okJson<unknown>(
      await page.request.patch(draftApiPath(unnamed.id), {
        data: { packsPerPlayer: 1, packSize: 5 },
      }),
      200,
      "PATCH config",
    );
    await okJson<unknown>(
      await page.request.patch(draftApiPath(unnamed.id), {
        data: { status: "lobby" },
      }),
      200,
      "PATCH lobby",
    );
    await joinDraftViaApi(page, unnamed.id);

    // Home «I tuoi draft».
    await page.goto("/");
    const homeNamed = homeDraftItem(page, named.draftId);
    await expect(homeNamed).toContainText(name);
    await expect(homeNamed).not.toContainText(FIXTURE_CUBE_NAME);
    await expect(homeDraftItem(page, unnamed.id)).toContainText(
      FIXTURE_CUBE_NAME,
    );
    await expectWraps(
      homeNamed.getByText(name, { exact: true }),
      "home: long name",
    );
    await expectNoHorizontalScroll(page, "home");

    // Menu «Draft in corso».
    await menuButton(page).click();
    await expect(menuDialog(page)).toBeVisible();
    const menuNamed = menuDraftRow(page, named.draftId);
    await expect(menuNamed).toContainText(name);
    await expect(menuNamed).not.toContainText(FIXTURE_CUBE_NAME);
    await expect(menuDraftRow(page, unnamed.id)).toContainText(
      FIXTURE_CUBE_NAME,
    );
    await expectWraps(
      menuNamed.getByText(name, { exact: true }),
      "menu: long name",
    );
    await expectNoHorizontalScroll(page, "menu");
    await page.keyboard.press("Escape");
    await expect(menuDialog(page)).toBeHidden();

    // Playgroup page.
    await page.goto(`/g/${named.groupId}`);
    const groupNamed = groupDraftRow(page, named.draftId);
    await expect(groupNamed).toContainText(name);
    await expect(groupNamed).not.toContainText(FIXTURE_CUBE_NAME);
    await expect(groupDraftRow(page, unnamed.id)).toContainText(
      FIXTURE_CUBE_NAME,
    );
    await expectWraps(
      groupNamed.getByText(name, { exact: true }),
      "playgroup page: long name",
    );
    await expectNoHorizontalScroll(page, "playgroup page");

    // The draft page with the long name.
    await openDraft(page, named.draftId);
    await expect(title(page)).toHaveText(name);
    await expectWraps(title(page), "draft page: long title");
    await expectNoHorizontalScroll(page, "draft page");
  });

  test("M10-T14-AC11: at 390×844 no horizontal scroll; the field and «Salva» are at least 44 px tall", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(ONE_DRAFT_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t14_layout",
      cubeCards: SMALL_CUBE_CARDS,
    });
    await openDraft(page, setup.draftId);
    await expect(nameField(page)).toBeVisible();
    expect(await heightOf(nameField(page), "the field")).toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
    expect(await heightOf(saveButton(page), "«Salva»")).toBeGreaterThanOrEqual(
      TOUCH_MIN,
    );
    for (const target of [nameField(page), saveButton(page)]) {
      const box = await target.boundingBox();
      expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBeLessThanOrEqual(
        PHONE_WIDTH,
      );
    }
    await expectNoHorizontalScroll(page, "setup");

    // With a long name typed and an error shown.
    await page.route(`**${draftApiPath(setup.draftId)}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      await route.fulfill({ status: 500, body: "{}" });
    });
    await nameField(page).fill(longName());
    await saveButton(page).click();
    await expect(
      mainOf(page).getByText(SAVE_ERROR, { exact: true }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page, "setup with an error");
  });
});
