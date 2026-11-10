import type {
  BrowserContext,
  Locator,
  Page,
  Request,
  Route,
} from "@playwright/test";
import {
  expect,
  getPackViaApi,
  getTableViaApi,
  importFixtureCube,
  joinDraftViaApi,
  loginAs,
  pickViaApi,
  startDraftViaApi,
  test,
  uniqueUserName,
  type SeededUser,
} from "./fixtures";

// Acceptance tests for M10-T20 part b (UI side of AC1, AC2, AC6),
// Playwright project "dev": «Elimina draft» (D-077, A-072, DEV-019). The
// server side (DELETE /api/drafts/:id) is covered by the worker tests.
// Drafts are seeded through the API (fixtures.ts): no request leaves
// localhost.
//
// UI contract (texts in Italian), draft page /d/<id>:
// - Component DeleteDraftDialog, mounted on the draft page only when the
//   user is the admin of the draft, in every status (setup, lobby, running,
//   done). A joined player or a plain member of the playgroup never sees it.
// - A button «Elimina draft» (at least 44 px tall) opens a native <dialog>
//   with showModal(). The dialog's accessible name is its title (h2 via
//   aria-labelledby): «Eliminare il draft X?», X = draftTitle(name,
//   cubeName); with neither, «Eliminare il draft?» (A-072, never «Nuovo
//   draft»).
// - Text: «Spariscono per tutti i pick e le carte prese. Non si può
//   annullare.»
// - A text field with the label «Scrivi delete per confermare», attributes
//   autocapitalize="none", autocorrect="off", spellcheck="false",
//   autocomplete="off", focused when the dialog opens.
// - Buttons «Annulla» and «Elimina». «Elimina» is disabled unless the field
//   is exactly "delete" (isDeleteConfirmed from src/delete-draft.ts), and
//   while the DELETE is on its way. Its background is --color-error
//   (#b00020 = rgb(176, 0, 32)), white text (class .button-danger).
// - Esc and «Annulla» close the dialog and send no DELETE.
// - «Elimina» sends DELETE /api/drafts/<id> (no body). On 204 or 404 the
//   app goes to /g/<groupId> (history replace). Any other failure keeps the
//   dialog open and shows «Draft non eliminato. Riprova.» with role="alert".
// - At 390×844 no horizontal scroll (page and dialog), «Elimina draft»,
//   «Annulla», «Elimina» and the field at least 44 px tall.

const PHONE_WIDTH = 390;
const TOUCH_MIN = 44;
const DESTRUCTIVE_BACKGROUND = "rgb(176, 0, 32)";
const FIXTURE_CUBE_NAME = "Fixture Cube";
const SMALL_CUBE_CARDS = 20;
const OPEN_BUTTON = "Elimina draft";
const CONFIRM_BUTTON = "Elimina";
const CANCEL_BUTTON = "Annulla";
const FIELD_LABEL = "Scrivi delete per confermare";
const WARNING =
  "Spariscono per tutti i pick e le carte prese. Non si può annullare.";
const DELETE_ERROR = "Draft non eliminato. Riprova.";
const STATUS_TEXT = {
  setup: "In preparazione",
  lobby: "In attesa dei giocatori",
  running: "In corso",
  done: "Finito",
} as const;
type Status = keyof typeof STATUS_TEXT;
const LONG_TIMEOUT_MS = 180_000;

// ---- Routes (never unrouted, see m10-t9-pick-timer) ---------------------------

let closing = false;
const running = new Set<Promise<void>>();
// Held responses still waiting at the end of a test are released first.
const releasers: (() => void)[] = [];

test.beforeEach(() => {
  closing = false;
});

test.afterEach(async () => {
  closing = true;
  for (const release of releasers.splice(0)) {
    release();
  }
  while (running.size > 0) {
    await Promise.allSettled([...running]);
  }
});

async function routeOn(
  page: Page,
  url: (url: URL) => boolean,
  handler: (route: Route) => Promise<void>,
): Promise<void> {
  await page.route(url, async (route) => {
    if (closing) {
      await route.fallback();
      return;
    }
    const run = handler(route);
    running.add(run);
    try {
      await run;
    } finally {
      running.delete(run);
    }
  });
}

function draftApiPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

// The draft resource itself, not /join, /pack, … (a DELETE /join is "leave").
function isDraftUrl(draftId: string): (url: URL) => boolean {
  return (url) => url.pathname === draftApiPath(draftId);
}

function isDraftDelete(request: Request, draftId: string): boolean {
  return (
    request.method() === "DELETE" && isDraftUrl(draftId)(new URL(request.url()))
  );
}

// Records every DELETE /api/drafts/<id> the page sends.
function recordDeletes(page: Page, draftId: string): Request[] {
  const seen: Request[] = [];
  page.on("request", (request) => {
    if (isDraftDelete(request, draftId)) {
      seen.push(request);
    }
  });
  return seen;
}

// ---- Seed -----------------------------------------------------------------------

async function okJson<T>(
  response: { status(): number; text(): Promise<string> },
  status: number,
  what: string,
): Promise<T> {
  const text = await response.text();
  expect(response.status(), `${what}: ${text}`).toBe(status);
  return (text === "" ? null : JSON.parse(text)) as T;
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
// members and a draft in setup, without a cube unless `cubeCards` is given.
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

// Small configuration (2 players × 1 pack × 5 cards) and the lobby.
async function openLobbyViaApi(page: Page, draftId: string): Promise<void> {
  await okJson<unknown>(
    await page.request.patch(draftApiPath(draftId), {
      data: { packsPerPlayer: 1, packSize: 5, picksPerPass: 1 },
    }),
    200,
    "PATCH config",
  );
  await okJson<unknown>(
    await page.request.patch(draftApiPath(draftId), {
      data: { status: "lobby" },
    }),
    200,
    "PATCH lobby",
  );
}

async function nameViaApi(
  page: Page,
  draftId: string,
  name: string,
): Promise<void> {
  await okJson<unknown>(
    await page.request.patch(draftApiPath(draftId), { data: { name } }),
    200,
    "PATCH name",
  );
}

// A lobby draft with a small cube, the admin joined.
async function seedLobby(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<SetupDraft> {
  const setup = await seedSetupDraft({
    page,
    openContext,
    prefix,
    cubeCards: SMALL_CUBE_CARDS,
  });
  await openLobbyViaApi(page, setup.draftId);
  await joinDraftViaApi(page, setup.draftId);
  return setup;
}

async function playToEnd(pages: Page[], draftId: string): Promise<void> {
  const watcher = pages[0];
  if (watcher === undefined) {
    throw new Error("playToEnd: no players");
  }
  for (let sweep = 0; sweep < 20; sweep += 1) {
    if ((await getTableViaApi(watcher, draftId)).status === "done") {
      return;
    }
    for (const player of pages) {
      if ((await getPackViaApi(player, draftId)).pack !== null) {
        await pickViaApi(player, draftId);
      }
    }
  }
  throw new Error("playToEnd: the draft did not finish");
}

// ---- Locators -------------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function statusBadge(page: Page, status: Status): Locator {
  return mainOf(page).getByText(STATUS_TEXT[status], { exact: true });
}

function openButton(page: Page): Locator {
  return page.getByRole("button", { name: OPEN_BUTTON, exact: true });
}

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog");
}

function confirmField(dialog: Locator): Locator {
  return dialog.getByRole("textbox", { name: FIELD_LABEL, exact: true });
}

function confirmButton(dialog: Locator): Locator {
  return dialog.getByRole("button", { name: CONFIRM_BUTTON, exact: true });
}

function cancelButton(dialog: Locator): Locator {
  return dialog.getByRole("button", { name: CANCEL_BUTTON, exact: true });
}

async function openDraft(
  page: Page,
  draftId: string,
  status: Status,
): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(mainOf(page).getByRole("heading", { level: 1 })).toBeVisible();
  if (status === "running" || status === "done") {
    // With the table there is no status chip any more (D-089, M10-T31-AC8).
    await expect(page.locator('[aria-label="Tavolo"]')).toBeVisible();
  } else {
    await expect(statusBadge(page, status)).toBeVisible();
  }
}

async function openDialog(page: Page): Promise<Locator> {
  // Expect first: a missing button fails in 5 s, not at the test timeout.
  await expect(openButton(page)).toBeVisible();
  await openButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function heightOf(target: Locator, label: string): Promise<number> {
  const box = await target.boundingBox();
  expect(box, `bounding box of ${label}`).not.toBeNull();
  return box?.height ?? 0;
}

async function expectFitsPhoneWidth(page: Page, what: string): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, `page scrollWidth, ${what}`).toBeLessThanOrEqual(PHONE_WIDTH);
  }
  const dialog = await page.evaluate<[number, number] | null>(
    "(() => { const d = document.querySelector('dialog[open]'); return d === null ? null : [d.scrollWidth, d.clientWidth]; })()",
  );
  if (dialog !== null) {
    const [scrollWidth, clientWidth] = dialog;
    expect(scrollWidth, `dialog scrollWidth, ${what}`).toBeLessThanOrEqual(
      clientWidth,
    );
    expect(clientWidth, `dialog width, ${what}`).toBeLessThanOrEqual(
      PHONE_WIDTH,
    );
  }
}

async function expectAdminOnly(
  admin: Page,
  others: { page: Page; who: string }[],
  draftId: string,
  status: Status,
): Promise<void> {
  await openDraft(admin, draftId, status);
  await expect(openButton(admin), `admin, ${status}`).toBeVisible();
  for (const other of others) {
    await openDraft(other.page, draftId, status);
    await expect(openButton(other.page), `${other.who}, ${status}`).toHaveCount(
      0,
    );
  }
}

// ---- AC1 ---------------------------------------------------------------------------

test.describe("M10-T20 «Elimina draft» only for the admin", () => {
  test("M10-T20-AC1: the admin sees «Elimina draft» in setup, lobby, running and done; a joined player and a plain member never do", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t20_ac1",
      members: 2,
      cubeCards: SMALL_CUBE_CARDS,
    });
    const [player, member] = setup.members;
    if (player === undefined || member === undefined) {
      throw new Error("two members expected");
    }
    const others = [
      { page: player.page, who: "joined player" },
      { page: member.page, who: "plain member" },
    ];

    await expectAdminOnly(page, others, setup.draftId, "setup");

    await openLobbyViaApi(page, setup.draftId);
    await joinDraftViaApi(page, setup.draftId);
    await joinDraftViaApi(player.page, setup.draftId);
    await expectAdminOnly(page, others, setup.draftId, "lobby");

    await startDraftViaApi(page, setup.draftId);
    await expectAdminOnly(page, others, setup.draftId, "running");

    await playToEnd([page, player.page], setup.draftId);
    await expectAdminOnly(page, others, setup.draftId, "done");
  });
});

// ---- AC2 ---------------------------------------------------------------------------

test.describe("M10-T20 the confirmation dialog", () => {
  test("M10-T20-AC2: the dialog title is «Eliminare il draft X?» with the draft name, else the cube name, else «Eliminare il draft?» (A-072)", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const setup = await seedSetupDraft({
      page,
      openContext,
      prefix: "m10t20_title",
    });

    // No name, no cube.
    await openDraft(page, setup.draftId, "setup");
    let dialog = await openDialog(page);
    await expect(dialog).toHaveAccessibleName("Eliminare il draft?");
    await expect(
      dialog.getByRole("heading", { name: "Eliminare il draft?", exact: true }),
    ).toBeVisible();
    await expect(dialog).not.toContainText("Nuovo draft");

    // The cube name.
    await importFixtureCube(page, setup.draftId, SMALL_CUBE_CARDS);
    await openDraft(page, setup.draftId, "setup");
    dialog = await openDialog(page);
    await expect(dialog).toHaveAccessibleName(
      `Eliminare il draft ${FIXTURE_CUBE_NAME}?`,
    );

    // The draft name.
    const name = `Draft ${crypto.randomUUID().slice(0, 8)}`;
    await nameViaApi(page, setup.draftId, name);
    await openDraft(page, setup.draftId, "setup");
    dialog = await openDialog(page);
    await expect(dialog).toHaveAccessibleName(`Eliminare il draft ${name}?`);
    await expect(
      dialog.getByRole("heading", {
        name: `Eliminare il draft ${name}?`,
        exact: true,
      }),
    ).toBeVisible();
  });

  test("M10-T20-AC2: the dialog shows the warning, the field «Scrivi delete per confermare» (no autocapitalize/autocorrect/spellcheck, focused), «Annulla» and «Elimina»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_texts");
    await openDraft(page, lobby.draftId, "lobby");
    const dialog = await openDialog(page);

    await expect(dialog.getByText(WARNING, { exact: true })).toBeVisible();
    const field = confirmField(dialog);
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("autocapitalize", "none");
    await expect(field).toHaveAttribute("autocorrect", "off");
    await expect(field).toHaveAttribute("spellcheck", "false");
    await expect(field).toHaveAttribute("autocomplete", "off");
    await expect(cancelButton(dialog)).toBeVisible();
    await expect(confirmButton(dialog)).toBeVisible();
    await expect(confirmButton(dialog)).toBeDisabled();
  });

  test("M10-T20-AC2: «Elimina» is disabled for '', 'Delete', 'delete ', 'dele' and enabled only for exactly 'delete'", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_word");
    const deletes = recordDeletes(page, lobby.draftId);
    await openDraft(page, lobby.draftId, "lobby");
    const dialog = await openDialog(page);
    const field = confirmField(dialog);

    for (const text of ["", "Delete", "delete ", "dele", "DELETE", " delete"]) {
      await field.fill(text);
      await expect(
        confirmButton(dialog),
        `«Elimina» with ${JSON.stringify(text)}`,
      ).toBeDisabled();
    }
    await field.fill("delete");
    await expect(confirmButton(dialog)).toBeEnabled();
    await field.fill("delet");
    await expect(confirmButton(dialog)).toBeDisabled();
    // Typed key by key, as on the phone keyboard.
    await field.fill("");
    await field.pressSequentially("delete");
    await expect(confirmButton(dialog)).toBeEnabled();
    expect(deletes, "no DELETE sent while typing").toHaveLength(0);
  });

  test("M10-T20-AC2: Esc and «Annulla» close the dialog without deleting the draft", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_cancel");
    const deletes = recordDeletes(page, lobby.draftId);
    await openDraft(page, lobby.draftId, "lobby");

    // Esc, with the word already typed.
    let dialog = await openDialog(page);
    await confirmField(dialog).fill("delete");
    await expect(confirmButton(dialog)).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialogOf(page)).toBeHidden();
    await expect(openButton(page)).toBeVisible();

    // «Annulla», with the word already typed.
    dialog = await openDialog(page);
    await confirmField(dialog).fill("delete");
    await cancelButton(dialog).click();
    await expect(dialogOf(page)).toBeHidden();
    await expect(openButton(page)).toBeVisible();

    expect(new URL(page.url()).pathname).toBe(`/d/${lobby.draftId}`);
    expect(deletes, "no DELETE request").toHaveLength(0);
    await okJson<unknown>(
      await page.request.get(draftApiPath(lobby.draftId)),
      200,
      "GET draft after cancel",
    );
  });
});

// ---- AC6 ---------------------------------------------------------------------------

test.describe("M10-T20 after the deletion, phone layout", () => {
  test("M10-T20-AC6: «Elimina» deletes the draft and goes back to /g/<groupId>, where the draft is no longer listed", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_done");
    const name = `Da eliminare ${crypto.randomUUID().slice(0, 8)}`;
    await nameViaApi(page, lobby.draftId, name);
    const deletes = recordDeletes(page, lobby.draftId);

    // Listed before.
    await page.goto(`/g/${lobby.groupId}`);
    await expect(
      mainOf(page).locator(`a[href="/d/${lobby.draftId}"]`),
    ).toBeVisible();

    await openDraft(page, lobby.draftId, "lobby");
    const dialog = await openDialog(page);
    await confirmField(dialog).fill("delete");
    const answered = page.waitForResponse((response) =>
      isDraftDelete(response.request(), lobby.draftId),
    );
    await confirmButton(dialog).click();
    expect((await answered).status()).toBe(204);

    await expect(page).toHaveURL(
      (url) => url.pathname === `/g/${lobby.groupId}`,
    );
    await expect(
      mainOf(page).getByRole("heading", { name: "Draft", exact: true }),
    ).toBeVisible();
    await expect(
      mainOf(page).locator(`a[href="/d/${lobby.draftId}"]`),
    ).toHaveCount(0);
    await expect(mainOf(page)).not.toContainText(name);
    expect(deletes, "exactly one DELETE").toHaveLength(1);
    expect(deletes[0]?.postData() ?? null, "DELETE without a body").toBeNull();
    await okJson<unknown>(
      await page.request.get(draftApiPath(lobby.draftId)),
      404,
      "GET draft after delete",
    );
  });

  test("M10-T20-AC6: a draft already deleted (404) also goes back to /g/<groupId>", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_gone");
    await openDraft(page, lobby.draftId, "lobby");
    const dialog = await openDialog(page);
    await confirmField(dialog).fill("delete");

    // Deleted meanwhile (another tab of the admin).
    await okJson<unknown>(
      await page.request.delete(draftApiPath(lobby.draftId)),
      204,
      "DELETE draft from elsewhere",
    );
    const answered = page.waitForResponse((response) =>
      isDraftDelete(response.request(), lobby.draftId),
    );
    await confirmButton(dialog).click();
    expect((await answered).status()).toBe(404);
    await expect(page).toHaveURL(
      (url) => url.pathname === `/g/${lobby.groupId}`,
    );
    await expect(page.getByText(DELETE_ERROR, { exact: true })).toHaveCount(0);
  });

  test("M10-T20-AC6: a failed DELETE keeps the dialog open with «Draft non eliminato. Riprova.» (role alert); «Elimina» is disabled while sending", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_fail");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
      releasers.push(resolve);
    });
    await routeOn(page, isDraftUrl(lobby.draftId), async (route) => {
      if (route.request().method() !== "DELETE") {
        await route.fallback();
        return;
      }
      await held;
      await route.fulfill({
        status: 500,
        json: { error: { code: "internal_error" } },
      });
    });
    const deletes = recordDeletes(page, lobby.draftId);

    await openDraft(page, lobby.draftId, "lobby");
    const dialog = await openDialog(page);
    await confirmField(dialog).fill("delete");
    await confirmButton(dialog).click();
    await expect.poll(() => deletes.length).toBe(1);
    await expect(confirmButton(dialog)).toBeDisabled();
    // A second tap while sending sends nothing.
    await confirmButton(dialog).click({ force: true });
    release();

    const alert = dialog.getByRole("alert");
    await expect(alert).toHaveText(DELETE_ERROR);
    await expect(dialog).toBeVisible();
    await expect(confirmField(dialog)).toHaveValue("delete");
    await expect(confirmButton(dialog)).toBeEnabled();
    expect(new URL(page.url()).pathname).toBe(`/d/${lobby.draftId}`);
    expect(deletes).toHaveLength(1);
    await expectFitsPhoneWidth(page, "with the error");
  });

  test("M10-T20-AC6: at 390×844 no horizontal scroll, «Elimina draft», «Annulla», «Elimina» and the field ≥ 44 px, «Elimina» destructive red", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(LONG_TIMEOUT_MS);
    const lobby = await seedLobby(page, openContext, "m10t20_layout");
    // A long name without spaces in the title.
    await nameViaApi(
      page,
      lobby.draftId,
      `Lunghissimo${crypto.randomUUID().replaceAll("-", "")}`.padEnd(60, "x"),
    );
    await openDraft(page, lobby.draftId, "lobby");
    expect(page.viewportSize()).toEqual({ width: PHONE_WIDTH, height: 844 });

    await expect(openButton(page)).toBeVisible();
    expect(
      await heightOf(openButton(page), OPEN_BUTTON),
    ).toBeGreaterThanOrEqual(TOUCH_MIN);
    await expectFitsPhoneWidth(page, "draft page");

    const dialog = await openDialog(page);
    await expectFitsPhoneWidth(page, "dialog open");
    expect(
      await heightOf(confirmField(dialog), FIELD_LABEL),
    ).toBeGreaterThanOrEqual(TOUCH_MIN);
    expect(
      await heightOf(cancelButton(dialog), CANCEL_BUTTON),
    ).toBeGreaterThanOrEqual(TOUCH_MIN);
    expect(
      await heightOf(confirmButton(dialog), CONFIRM_BUTTON),
    ).toBeGreaterThanOrEqual(TOUCH_MIN);

    await confirmField(dialog).fill("delete");
    await expect(confirmButton(dialog)).toBeEnabled();
    await expect(confirmButton(dialog)).toHaveCSS(
      "background-color",
      DESTRUCTIVE_BACKGROUND,
    );
    await expect(confirmButton(dialog)).toHaveCSS(
      "color",
      "rgb(255, 255, 255)",
    );
    await expectFitsPhoneWidth(page, "dialog with the word typed");
  });
});
