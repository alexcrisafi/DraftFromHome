import type { BrowserContext, Locator, Page, Request } from "@playwright/test";
import {
  FIXTURE_CUBE_ID,
  NOT_FOUND_SCRYFALL_ID,
  PRIVATE_CUBE_ID,
} from "../../../fakes/src/fixtures/cards.ts";
import { buildCubeJson } from "../../../fakes/src/fixtures/cubecobra.ts";
import {
  expect,
  importFixtureCube,
  loginAs,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M3-T4, Playwright project "dev": the setup screen of a
// draft (requirements: Configurazione del draft, Interfaccia; design: Import
// del cubo; A-009, A-019, D-023, D-024, D-036, D-037, D-038, D-039, D-047,
// D-048, D-050, DEV-005).
// CubeCobra is the fake on the same origin (/__fakes/cubecobra), Scryfall is
// the fake behind the Worker: no request leaves localhost.
//
// UI contract (texts in Italian):
// - Group page: a «Nuovo draft» button creates a draft and opens
//   /d/<uuid>; every draft row links to /d/<id>.
// - Draft page /d/<id>, admin, status setup or lobby:
//   - an input labelled «Link del cubo CubeCobra» and an «Importa» button,
//     which reads «Sincronizza» once the cube is imported;
//   - during the import <progress aria-label="Import del cubo"> and the text
//     «Lotto x di y»; at the end «N carte trovate» (N = cube.cardCount);
//   - data-testid="not-found-cards" with the name of every not found card,
//     kept in localStorage (D-039);
//   - a private or unknown cube (CubeCobra 404): role="alert" that explains
//     how to make the cube «non in elenco»;
//   - at least 100 ms between two POST /import calls (D-037);
//   - two <select> fields labelled, in this DOM order, «Formato» (only
//     «Pick 1» and «Pick 2», D-047) and «Carte per pacchetto» (only the
//     sizes of D-048 for the format: Pick 1 11, 12, 14, 15, 16; Pick 2 12,
//     14, 16); no «Giocatori»: the players are the joined members (D-050);
//     after them an element that is NOT a <select> (for example <output>)
//     with the accessible name «Pacchetti per giocatore» and the text
//     «<packs> pacchetti · <packs x size> carte a testa» (middle dot
//     U+00B7), e.g. «3 pacchetti · 45 carte a testa»;
//   - a new draft shows «Pick 1», 15 (A-019, D-048);
//   - every change is ONE PATCH at once: a format change sends picksPerPass
//     with the format default (Pick 1: packSize 15, packsPerPlayer 3; Pick
//     2: packSize 14, packsPerPlayer 3); a pack size change sends packSize
//     and its packsPerPlayer (11, 12 -> 4; 14, 15, 16 -> 3);
//   - a draft configured outside D-048 through the API is shown as it is,
//     with no correcting PATCH (D-048);
//   - with too few cards for the joined members (at least 2, D-050) a text
//     with «mancano N carte» (N = cubeCheck.missing); an «Apri iscrizioni»
//     button (PATCH status lobby).
// - After the start (status running): no «Importa», no «Sincronizza», no
//   configuration fields.

const DRAFT_PATH =
  /\/d\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CUBE_LINK_LABEL = "Link del cubo CubeCobra";
const PROGRESS_LABEL = "Import del cubo";
const BATCH_TEXT = /Lotto \d+ di \d+/;
const NOT_FOUND_TESTID = "not-found-cards";
// The two configuration <select>, in DOM order (D-050: no «Giocatori»).
const CONFIG_SELECT_LABELS = ["Formato", "Carte per pacchetto"] as const;
// D-048: the packs per player are shown, not chosen.
const PACKS_LABEL = "Pacchetti per giocatore";
const CONFIG_LABELS = [...CONFIG_SELECT_LABELS, PACKS_LABEL] as const;
// D-048: the pack sizes offered for each format.
const PICK1_PACK_SIZES = [11, 12, 14, 15, 16];
const PICK2_PACK_SIZES = [12, 14, 16];
// D-037: the browser waits at least 100 ms between two import calls.
const IMPORT_GAP_MS = 100;
// The gap is measured on the request start times that Chromium's network
// stack records, while the app waits with a browser timer. The two use
// different clocks with coarse resolution, so a timer of exactly 100 ms can
// show up a few ms short. 5 ms of slack absorbs that, and still fails a
// browser that does not wait (back-to-back calls are a few ms apart).
const IMPORT_GAP_SLACK_MS = 5;

type DraftStatus = "setup" | "lobby" | "running" | "done";

type DraftView = {
  id: string;
  groupId: string;
  adminUserId: string;
  status: DraftStatus;
  config: {
    // D-050: null until the start.
    players: number | null;
    packsPerPlayer: number;
    packSize: number;
    picksPerPass: number;
  };
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    cardCount: number;
  };
  cubeCheck: {
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
};

type NotFoundCard = { cardIdx: number; scryfallId: string; name: string };

type ImportResponse = {
  status: "pending" | "done";
  batchesLeft: number;
  foundCards: number;
  notFound: NotFoundCard[];
};

type ImportStartBody = {
  cubecobraId: string;
  cubeName: string;
  cards: unknown[];
};

function uniqueGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

function cubeLink(cubeId: string): string {
  return `https://cubecobra.com/cube/list/${cubeId}`;
}

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function cardsFoundText(count: number): RegExp {
  return new RegExp(`(^|\\D)${count} carte trovate`);
}

// ---- API through the page session -----------------------------------------

async function createGroupViaApi(page: Page): Promise<{ id: string }> {
  const res = await page.request.post("/api/groups", {
    data: { name: uniqueGroupName() },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as { id: string };
}

async function createDraftViaApi(page: Page, groupId: string): Promise<string> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
  );
  expect(res.status()).toBe(201);
  return ((await res.json()) as DraftView).id;
}

async function getDraftViaApi(page: Page, draftId: string): Promise<DraftView> {
  const res = await page.request.get(`/api/drafts/${draftId}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as DraftView;
}

async function patchDraftViaApi(
  page: Page,
  draftId: string,
  data: Record<string, unknown>,
): Promise<DraftView> {
  const res = await page.request.patch(`/api/drafts/${draftId}`, { data });
  expect(res.status(), JSON.stringify(data)).toBe(200);
  return (await res.json()) as DraftView;
}

async function postDraftAction(
  page: Page,
  draftId: string,
  action: "join" | "start",
): Promise<void> {
  const res = await page.request.post(`/api/drafts/${draftId}/${action}`);
  expect(res.status(), `${action}: ${await res.text()}`).toBe(200);
}

// A second member of the group, logged in in its own context.
async function addMember(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  groupId: string,
): Promise<Page> {
  const invite = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };

  const member = await (await openContext()).newPage();
  await loginAs(member, uniqueUserName("m3t4_member"));
  const joined = await member.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(joined.status()).toBe(200);
  return member;
}

// ---- Page helpers -----------------------------------------------------------

function isImportRequest(request: Request, draftId: string): boolean {
  return (
    request.method() === "POST" &&
    pathnameOf(request.url()) === `/api/drafts/${draftId}/import`
  );
}

function isStartCall(request: Request): boolean {
  const body: unknown = request.postDataJSON();
  return typeof body === "object" && body !== null && "cards" in body;
}

// Resolves with the import answer that says "done".
function waitForImportDone(page: Page, draftId: string): Promise<unknown> {
  return page.waitForResponse(
    async (response) => {
      if (!isImportRequest(response.request(), draftId)) {
        return false;
      }
      try {
        const body = (await response.json()) as ImportResponse;
        return body.status === "done";
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
}

function cubeLinkInput(page: Page): Locator {
  return page.getByLabel(CUBE_LINK_LABEL, { exact: true });
}

function importButton(page: Page): Locator {
  return page.getByRole("button", { name: "Importa", exact: true });
}

function syncButton(page: Page): Locator {
  return page.getByRole("button", { name: "Sincronizza", exact: true });
}

// A configuration field by its label: a <select>, or the «Pacchetti per
// giocatore» text (any element with that accessible name).
function configField(page: Page, label: string): Locator {
  return page.getByLabel(label, { exact: true });
}

// «3 pacchetti · 45 carte a testa».
function packsText(packs: number, packSize: number): string {
  return `${packs} pacchetti · ${packs * packSize} carte a testa`;
}

async function openDraftPage(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(cubeLinkInput(page)).toBeVisible();
}

// Pastes the link, clicks «Importa» and waits for the end of the import.
async function importFromPage(
  page: Page,
  draftId: string,
  cubeId = FIXTURE_CUBE_ID,
): Promise<number> {
  const done = waitForImportDone(page, draftId);
  await cubeLinkInput(page).fill(cubeLink(cubeId));
  await importButton(page).click();
  await done;
  const { cube } = await getDraftViaApi(page, draftId);
  await expect(
    page.getByText(cardsFoundText(cube.cardCount)).first(),
  ).toBeVisible();
  return cube.cardCount;
}

// The values of the options of a <select>, as numbers.
async function optionValues(select: Locator): Promise<number[]> {
  const values = await select.evaluate((element) =>
    Array.from(
      (element as unknown as { options: ArrayLike<{ value: string }> }).options,
      (option) => option.value,
    ),
  );
  return values.map(Number);
}

// True when `first` comes before `second` in the document.
async function precedes(first: Locator, second: Locator): Promise<boolean> {
  const other = await second.elementHandle();
  expect(other).not.toBeNull();
  return first.evaluate(
    (element, next) =>
      ((
        element as unknown as {
          compareDocumentPosition(node: unknown): number;
        }
      ).compareDocumentPosition(next) &
        // Node.DOCUMENT_POSITION_FOLLOWING
        4) !==
      0,
    other,
  );
}

function waitForPatch(page: Page, draftId: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      pathnameOf(response.url()) === `/api/drafts/${draftId}`,
  );
}

// A logged-in admin with a group and a draft in setup, on the draft page.
async function adminOnNewDraft(
  page: Page,
  prefix: string,
): Promise<{ groupId: string; draftId: string }> {
  await loginAs(page, uniqueUserName(prefix));
  const group = await createGroupViaApi(page);
  const draftId = await createDraftViaApi(page, group.id);
  await openDraftPage(page, draftId);
  return { groupId: group.id, draftId };
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M3-T4 import of the cube", () => {
  test("M3-T4-AC1: the admin pastes the link, sees the import progress and the card count", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m3t4_ac1"));
    const group = await createGroupViaApi(page);

    // «Nuovo draft» on the group page opens the new draft.
    await page.goto(`/g/${group.id}`);
    await page
      .getByRole("button", { name: "Nuovo draft", exact: true })
      .click();
    await expect(page).toHaveURL(DRAFT_PATH);
    const draftId = pathnameOf(page.url()).split("/").at(-1) ?? "";
    const created = await getDraftViaApi(page, draftId);
    expect(created.groupId).toBe(group.id);
    expect(created.status).toBe("setup");

    // Hold the first follow-up call until the progress has been seen, so
    // the check does not depend on how fast the import runs.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    await page.route(`**/api/drafts/${draftId}/import`, async (route) => {
      if (!held && !isStartCall(route.request())) {
        held = true;
        await released;
      }
      await route.fallback();
    });

    const startCall = page.waitForRequest(
      (request) => isImportRequest(request, draftId) && isStartCall(request),
    );
    const cubeJson = page.waitForResponse(
      (response) =>
        pathnameOf(response.url()) ===
        `/__fakes/cubecobra/cube/api/cubeJSON/${FIXTURE_CUBE_ID}`,
    );
    const done = waitForImportDone(page, draftId);

    await expect(importButton(page)).toBeVisible();
    await cubeLinkInput(page).fill(cubeLink(FIXTURE_CUBE_ID));
    await importButton(page).click();

    expect((await cubeJson).status()).toBe(200);
    const body = (await startCall).postDataJSON() as ImportStartBody;
    expect(body.cubecobraId).toBe(FIXTURE_CUBE_ID);
    expect(body.cards).toHaveLength(buildCubeJson().cards.mainboard.length);

    await expect(
      page.getByRole("progressbar", { name: PROGRESS_LABEL, exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(`progress[aria-label="${PROGRESS_LABEL}"]`),
    ).toBeVisible();
    await expect(page.getByText(BATCH_TEXT).first()).toBeVisible();
    await page.screenshot({
      path: "test-results/m3-t4-ac1-progress.png",
      fullPage: true,
    });
    release();

    await done;
    const view = await getDraftViaApi(page, draftId);
    // 540 rows in the fixture mainboard, one of them not found (D-024).
    expect(view.cube.cardCount).toBe(539);
    expect(view.cube.cubecobraId).toBe(FIXTURE_CUBE_ID);
    await expect(
      page.getByText(cardsFoundText(view.cube.cardCount)).first(),
    ).toBeVisible();
    await page.screenshot({
      path: "test-results/m3-t4-ac1-imported.png",
      fullPage: true,
    });

    // The draft row on the group page links to the draft.
    await page.goto(`/g/${group.id}`);
    await expect(page.locator(`a[href="/d/${draftId}"]`)).toBeVisible();
  });

  test("M3-T4-AC1: import calls are at least 100 ms apart", async ({
    page,
  }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac1_gap");

    const finished: Request[] = [];
    page.on("requestfinished", (request) => {
      if (isImportRequest(request, draftId)) {
        finished.push(request);
      }
    });

    await importFromPage(page, draftId);

    // One start call and 8 batches of 75 for the 540 rows of the fixture.
    expect(finished.length).toBeGreaterThanOrEqual(3);
    const starts = finished
      .map((request) => request.timing().startTime)
      .sort((a, b) => a - b);
    for (const start of starts) {
      expect(start).toBeGreaterThan(0);
    }
    const gaps = starts.slice(1).map((start, i) => start - (starts[i] ?? 0));
    for (const gap of gaps) {
      expect(gap, `gaps ${gaps.join(", ")}`).toBeGreaterThanOrEqual(
        IMPORT_GAP_MS - IMPORT_GAP_SLACK_MS,
      );
    }
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M3-T4 private cube", () => {
  test("M3-T4-AC2: a private cube (404) explains how to make it «non in elenco»", async ({
    page,
  }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac2");

    const importCalls: string[] = [];
    page.on("request", (request) => {
      if (isImportRequest(request, draftId)) {
        importCalls.push(request.url());
      }
    });
    const cubeJson = page.waitForResponse(
      (response) =>
        pathnameOf(response.url()) ===
        `/__fakes/cubecobra/cube/api/cubeJSON/${PRIVATE_CUBE_ID}`,
    );

    await cubeLinkInput(page).fill(cubeLink(PRIVATE_CUBE_ID));
    await importButton(page).click();

    expect((await cubeJson).status()).toBe(404);
    await expect(
      page.getByRole("alert").filter({ hasText: "non in elenco" }),
    ).toBeVisible();
    expect(importCalls).toEqual([]);
    const view = await getDraftViaApi(page, draftId);
    expect(view.cube.cubecobraId).toBeNull();
  });
});

// ---- AC3 ------------------------------------------------------------------

// Imports from the page and returns the not found cards of all the answers.
async function importCollectingNotFound(
  page: Page,
  draftId: string,
): Promise<NotFoundCard[]> {
  const answers: Promise<ImportResponse>[] = [];
  page.on("response", (response) => {
    if (isImportRequest(response.request(), draftId)) {
      answers.push(response.json() as Promise<ImportResponse>);
    }
  });
  await importFromPage(page, draftId);
  return (await Promise.all(answers)).flatMap((answer) => answer.notFound);
}

test.describe("M3-T4 not found cards", () => {
  test("M3-T4-AC3: not found cards are listed", async ({ page }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac3");

    const notFound = await importCollectingNotFound(page, draftId);
    expect(notFound.map((card) => card.scryfallId)).toContain(
      NOT_FOUND_SCRYFALL_ID,
    );

    const list = page.getByTestId(NOT_FOUND_TESTID);
    await expect(list).toBeVisible();
    for (const card of notFound) {
      await expect(list).toContainText(card.name);
    }
  });

  test("M3-T4-AC3: the not found list is still there after a reload (D-039)", async ({
    page,
  }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac3_reload");

    const notFound = await importCollectingNotFound(page, draftId);
    expect(notFound.length).toBeGreaterThan(0);

    await openDraftPage(page, draftId);
    const list = page.getByTestId(NOT_FOUND_TESTID);
    await expect(list).toBeVisible();
    for (const card of notFound) {
      await expect(list).toContainText(card.name);
    }
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M3-T4 sync", () => {
  test("M3-T4-AC4: «Sincronizza» repeats the import", async ({ page }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac4_sync");
    const firstCount = await importFromPage(page, draftId);

    await expect(syncButton(page)).toBeVisible();
    await expect(importButton(page)).toHaveCount(0);

    const startCall = page.waitForRequest(
      (request) => isImportRequest(request, draftId) && isStartCall(request),
    );
    const done = waitForImportDone(page, draftId);
    await syncButton(page).click();

    const body = (await startCall).postDataJSON() as ImportStartBody;
    expect(body.cubecobraId).toBe(FIXTURE_CUBE_ID);
    expect(body.cards).toHaveLength(buildCubeJson().cards.mainboard.length);
    await done;

    const view = await getDraftViaApi(page, draftId);
    expect(view.cube.syncedAt).not.toBeNull();
    expect(view.cube.cardCount).toBe(firstCount);
    await expect(
      page.getByText(cardsFoundText(view.cube.cardCount)).first(),
    ).toBeVisible();
    await expect(syncButton(page)).toBeVisible();

    // An imported cube reads «Sincronizza» after a reload too.
    await openDraftPage(page, draftId);
    await expect(syncButton(page)).toBeVisible();
    await expect(importButton(page)).toHaveCount(0);
  });

  test("M3-T4-AC4: after the start there is no «Sincronizza»", async ({
    page,
    openContext,
  }) => {
    const { groupId, draftId } = await adminOnNewDraft(page, "m3t4_ac4_start");
    await importFromPage(page, draftId);

    // «Apri iscrizioni» opens the lobby.
    await openDraftPage(page, draftId);
    const opened = waitForPatch(page, draftId);
    await page
      .getByRole("button", { name: "Apri iscrizioni", exact: true })
      .click();
    const openedResponse = await opened;
    expect(openedResponse.status()).toBe(200);
    expect(openedResponse.request().postDataJSON()).toMatchObject({
      status: "lobby",
    });
    expect((await getDraftViaApi(page, draftId)).status).toBe("lobby");

    const member = await addMember(page, openContext, groupId);
    await postDraftAction(page, draftId, "join");
    await postDraftAction(member, draftId, "join");

    // Control: in the lobby the admin still has «Sincronizza».
    await openDraftPage(page, draftId);
    await expect(syncButton(page)).toBeVisible();

    await postDraftAction(page, draftId, "start");
    expect((await getDraftViaApi(page, draftId)).status).toBe("running");

    const loaded = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}`,
    );
    await page.goto(`/d/${draftId}`);
    expect((await loaded).status()).toBe(200);
    await expect(page.getByText("Caricamento…")).toHaveCount(0);

    await expect(syncButton(page)).toHaveCount(0);
    await expect(importButton(page)).toHaveCount(0);
    await expect(cubeLinkInput(page)).toHaveCount(0);
    // No configuration field (D-048: «Pacchetti per giocatore» is found by
    // its accessible name, not as a select; D-050: no «Giocatori» either).
    for (const label of [...CONFIG_LABELS, "Giocatori"]) {
      await expect(configField(page, label)).toHaveCount(0);
    }
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M3-T4 not enough cards", () => {
  test("M3-T4-AC5: «carte insufficienti» shows how many cards are missing", async ({
    page,
  }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac5");
    // A small cube: only the first 60 cards of the fixture list.
    await importFixtureCube(page, draftId, 60);
    const imported = await getDraftViaApi(page, draftId);
    const found = imported.cube.cardCount;
    expect(found).toBeGreaterThan(0);
    // Default 3 x 15 for 2 players (D-050: at least 2 before the start): 90
    // cards, more than the cube has.
    expect(imported.cubeCheck.missing).toBe(2 * 3 * 15 - found);

    const patches: Request[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        pathnameOf(request.url()) === `/api/drafts/${draftId}`
      ) {
        patches.push(request);
      }
    });

    await openDraftPage(page, draftId);
    await expect(
      page.getByText(new RegExp(`mancano ${2 * 3 * 15 - found} carte`)).first(),
    ).toBeVisible();

    // The D-048 choices of the page never need more than 4 x 12 = 48 cards a
    // player, so a bigger shortfall is set through the API, which keeps the
    // A-009 limits: 2 x 5 x 20 = 200 cards, pick 1.
    const oversized = { packsPerPlayer: 5, packSize: 20, picksPerPass: 1 };
    await patchDraftViaApi(page, draftId, oversized);
    const before = patches.length;

    await openDraftPage(page, draftId);
    const view = await getDraftViaApi(page, draftId);
    expect(view.config).toEqual({ players: null, ...oversized });
    expect(view.cubeCheck.missing).toBe(2 * 5 * 20 - found);
    const missingText = new RegExp(`mancano ${view.cubeCheck.missing} carte`);
    await expect(page.getByText(missingText).first()).toBeVisible();

    // The same after another reload. The page shows the draft as it is and
    // does not correct it (D-048).
    await openDraftPage(page, draftId);
    await expect(page.getByText(missingText).first()).toBeVisible();
    expect(patches.slice(before).map((request) => request.postData())).toEqual(
      [],
    );
    expect((await getDraftViaApi(page, draftId)).config).toEqual({
      players: null,
      ...oversized,
    });
  });
});

// ---- AC6 ------------------------------------------------------------------

test.describe("M3-T4 configuration", () => {
  test("M3-T4-AC6: config order is format → pack size, no players, the choices follow D-023 and D-048", async ({
    page,
  }) => {
    const { draftId } = await adminOnNewDraft(page, "m3t4_ac6");

    // Every PATCH of the draft, to count them.
    const patches: Request[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "PATCH" &&
        pathnameOf(request.url()) === `/api/drafts/${draftId}`
      ) {
        patches.push(request);
      }
    });

    const format = configField(page, "Formato");
    const packSize = configField(page, "Carte per pacchetto");
    const packs = configField(page, PACKS_LABEL);

    // Two <select> in this DOM order, then the packs text, not a select.
    const selects = CONFIG_SELECT_LABELS.map((label) =>
      configField(page, label),
    );
    for (const select of selects) {
      await expect(select).toBeVisible();
      await expect(select).toHaveJSProperty("tagName", "SELECT");
    }
    // D-050: the number of players is not chosen.
    await expect(configField(page, "Giocatori")).toHaveCount(0);
    await expect(page.locator("select")).toHaveCount(selects.length);
    await expect(packs).toHaveCount(1);
    await expect(packs).toBeVisible();
    await expect(packs).not.toHaveJSProperty("tagName", "SELECT");
    const fields = [...selects, packs];
    for (let i = 1; i < fields.length; i += 1) {
      const [before, after] = [fields[i - 1], fields[i]];
      if (before === undefined || after === undefined) {
        throw new Error("missing field");
      }
      expect(
        await precedes(before, after),
        `${CONFIG_LABELS[i - 1]} before ${CONFIG_LABELS[i]}`,
      ).toBe(true);
    }

    // A new draft: Pick 1, 15 x 3 (A-019, D-048, D-050).
    await expect(format.locator("option:checked")).toHaveText("Pick 1");
    await expect(packSize).toHaveValue("15");
    await expect(packs).toContainText(packsText(3, 15));

    // D-047 formats; D-048 pack sizes.
    await expect(format.locator("option")).toHaveText(["Pick 1", "Pick 2"]);
    await expect(format.locator("option", { hasText: "Pick 3" })).toHaveCount(
      0,
    );
    expect(await optionValues(packSize)).toEqual(PICK1_PACK_SIZES);
    await page.screenshot({
      path: "test-results/m3-t4-ac6-pick1.png",
      fullPage: true,
    });

    // One action, one PATCH with exactly `body`; then the page shows it.
    async function change(
      action: () => Promise<unknown>,
      body: Record<string, number>,
    ): Promise<void> {
      const before = patches.length;
      const patched = waitForPatch(page, draftId);
      await action();
      const response = await patched;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual(body);
      expect(patches.length - before, JSON.stringify(body)).toBe(1);
    }

    // «Pick 2» goes to its default, 14 x 3 = 42.
    await change(() => format.selectOption({ label: "Pick 2" }), {
      picksPerPass: 2,
      packSize: 14,
      packsPerPlayer: 3,
    });
    await expect(packSize).toHaveValue("14");
    expect(await optionValues(packSize)).toEqual(PICK2_PACK_SIZES);
    await expect(packs).toContainText(packsText(3, 14));
    let view = await getDraftViaApi(page, draftId);
    expect(view.config).toEqual({
      players: null,
      packsPerPlayer: 3,
      packSize: 14,
      picksPerPass: 2,
    });
    await page.screenshot({
      path: "test-results/m3-t4-ac6-pick2.png",
      fullPage: true,
    });

    // 16 cards with Pick 2: 16 x 3 = 48.
    await change(() => packSize.selectOption("16"), {
      packSize: 16,
      packsPerPlayer: 3,
    });
    await expect(packSize).toHaveValue("16");
    await expect(packs).toContainText(packsText(3, 16));

    // Back to «Pick 1»: its default, 15 x 3 = 45, not the 16 cards kept.
    await change(() => format.selectOption({ label: "Pick 1" }), {
      picksPerPass: 1,
      packSize: 15,
      packsPerPlayer: 3,
    });
    await expect(packSize).toHaveValue("15");
    expect(await optionValues(packSize)).toEqual(PICK1_PACK_SIZES);
    await expect(packs).toContainText(packsText(3, 15));

    // 11 cards: 4 packs, 44 cards.
    await change(() => packSize.selectOption("11"), {
      packSize: 11,
      packsPerPlayer: 4,
    });
    await expect(packSize).toHaveValue("11");
    await expect(packs).toContainText(packsText(4, 11));
    view = await getDraftViaApi(page, draftId);
    expect(view.config).toEqual({
      players: null,
      packsPerPlayer: 4,
      packSize: 11,
      picksPerPass: 1,
    });

    // The saved configuration comes back after a reload, with no PATCH.
    await openDraftPage(page, draftId);
    await expect(format.locator("option:checked")).toHaveText("Pick 1");
    await expect(packSize).toHaveValue("11");
    expect(await optionValues(packSize)).toEqual(PICK1_PACK_SIZES);
    await expect(packs).toContainText(packsText(4, 11));
    await expect(configField(page, "Giocatori")).toHaveCount(0);
    await page.screenshot({
      path: "test-results/m3-t4-ac6-reload.png",
      fullPage: true,
    });
    expect(patches).toHaveLength(4);
  });
});
