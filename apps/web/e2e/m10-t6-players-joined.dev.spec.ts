import type { Locator, Page, Request } from "@playwright/test";
import {
  expect,
  getPlayersViaApi,
  importFixtureCube,
  joinDraftViaApi,
  leaveDraftViaApi,
  loginAs,
  seedLobbyDraft,
  test,
  uniqueUserName,
  type SeededMember,
} from "./fixtures";

// Acceptance tests for M10-T6 AC1, AC10, AC11, AC12, AC15, Playwright
// project "dev" (390 x 844): the players are the joined members, not a
// setting (D-050; requirements: Configurazione del draft; design: Motore
// del draft > Avvio; A-046, A-047, D-023, D-048, DEV-013). The drafts are
// seeded through the API with the fixture cube (539 found cards): no request
// leaves localhost.
//
// UI contract (texts in Italian):
// - Configuration (admin, setup and lobby): two <select>, «Formato» then
//   «Carte per pacchetto», then the text «3 pacchetti · 45 carte a testa»
//   («Pacchetti per giocatore»). No «Giocatori».
// - Cube check in the configuration section (heading «Configurazione»): for
//   the joined members now, at least 2 (in setup: 2); when short, «mancano
//   M carte». When the cube is not enough for 8: «Il cubo basta fino a K
//   giocatori: con 8 mancano M carte.»
// - Lobby: «N iscritti (min 2, max 8)» («1 iscritto (min 2, max 8)»). The
//   admin's «Avvia draft» is enabled only with 2..8 joined and a cube
//   enough for them; otherwise disabled with «Servono almeno 2 iscritti.»
//   or «Con N iscritti mancano M carte nel cubo.» With 8 joined, a member
//   who has not joined sees «Partecipa» disabled and «Il draft è al
//   completo.»

const PHONE_WIDTH = 390;
const FIXTURE_FOUND = 539;
const PACKS_LABEL = "Pacchetti per giocatore";
// D-048: the pack sizes offered for each format.
const PICK1_PACK_SIZES = [11, 12, 14, 15, 16];
const PICK2_PACK_SIZES = [12, 14, 16];
const NOT_ENOUGH_JOINED = "Servono almeno 2 iscritti.";
const FULL_TEXT = "Il draft è al completo.";

type DraftView = {
  id: string;
  status: "setup" | "lobby" | "running" | "done";
  config: {
    players: number | null;
    packsPerPlayer: number;
    packSize: number;
    picksPerPass: number;
  };
  cube: { syncedAt: number | null; cardCount: number };
  cubeCheck: {
    players: number;
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  maxPlayers: number;
};

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function button(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

function field(page: Page, label: string): Locator {
  return page.getByLabel(label, { exact: true });
}

// The configuration section of the admin (heading «Configurazione»).
function configSection(page: Page): Locator {
  return page.locator("section").filter({
    has: page.getByRole("heading", { name: "Configurazione", exact: true }),
  });
}

// «N iscritti (min 2, max 8)», «1 iscritto (min 2, max 8)».
function joinedCounter(page: Page, joined: number): Locator {
  const noun = joined === 1 ? "iscritto" : "iscritti";
  return page.getByText(
    new RegExp(`(^|\\D)${joined} ${noun} \\(min 2, max 8\\)`),
  );
}

// «Il cubo basta fino a K giocatori: con 8 mancano M carte.»
function eightWarning(page: Page, upTo: number, missing: number): Locator {
  return page.getByText(
    `Il cubo basta fino a ${upTo} giocatori: con 8 mancano ${missing} carte.`,
  );
}

function anyEightWarning(page: Page): Locator {
  return page.getByText(/Il cubo basta fino a \d+ giocatori/);
}

function missingText(page: Page, missing: number): Locator {
  return page.getByText(new RegExp(`(^|\\D)mancano ${missing} carte`));
}

function shortForJoined(page: Page, joined: number, missing: number): Locator {
  return page.getByText(
    `Con ${joined} iscritti mancano ${missing} carte nel cubo.`,
  );
}

function packsText(packs: number, packSize: number): string {
  return `${packs} pacchetti · ${packs * packSize} carte a testa`;
}

async function getDraftViaApi(page: Page, draftId: string): Promise<DraftView> {
  const res = await page.request.get(`/api/drafts/${draftId}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as DraftView;
}

async function patchViaApi(
  page: Page,
  draftId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const res = await page.request.patch(`/api/drafts/${draftId}`, { data });
  expect(res.status(), `${JSON.stringify(data)}: ${await res.text()}`).toBe(
    200,
  );
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate(() => {
    const root = (
      globalThis as unknown as {
        document: {
          documentElement: { scrollWidth: number; clientWidth: number };
        };
      }
    ).document.documentElement;
    return { scroll: root.scrollWidth, client: root.clientWidth };
  });
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  expect(widths.scroll).toBeLessThanOrEqual(PHONE_WIDTH);
}

async function optionValues(select: Locator): Promise<number[]> {
  const values = await select.evaluate((element) =>
    Array.from(
      (element as unknown as { options: ArrayLike<{ value: string }> }).options,
      (option) => option.value,
    ),
  );
  return values.map(Number);
}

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

// A logged-in admin with a group and a draft in setup, with the fixture cube
// imported through the API (the first `cardCount` cards, or all).
async function adminWithSetupDraft(
  page: Page,
  prefix: string,
  cardCount?: number,
): Promise<string> {
  await loginAs(page, uniqueUserName(prefix));
  const group = await page.request.post("/api/groups", {
    data: { name: `Gruppo ${crypto.randomUUID().slice(0, 8)}` },
  });
  expect(group.status()).toBe(201);
  const { id: groupId } = (await group.json()) as { id: string };
  const draft = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
  );
  expect(draft.status()).toBe(201);
  const { id: draftId } = (await draft.json()) as { id: string };
  await importFixtureCube(page, draftId, cardCount);
  return draftId;
}

async function openDraft(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(page.getByText("Caricamento…")).toHaveCount(0);
}

async function openConfig(page: Page, draftId: string): Promise<void> {
  await openDraft(page, draftId);
  await expect(field(page, "Formato")).toBeVisible();
}

function at<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) {
    throw new Error(`missing item ${String(i)}`);
  }
  return item;
}

function recordPatches(page: Page, draftId: string): Request[] {
  const patches: Request[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      pathnameOf(request.url()) === `/api/drafts/${draftId}`
    ) {
      patches.push(request);
    }
  });
  return patches;
}

// The visible configuration of the admin: format, pack size and packs text.
async function readConfig(
  page: Page,
): Promise<{ format: string; packSize: string; packs: string }> {
  const format = await field(page, "Formato")
    .locator("option:checked")
    .innerText();
  const packSize = await field(page, "Carte per pacchetto").inputValue();
  const packs = (await field(page, PACKS_LABEL).innerText()).trim();
  return { format: format.trim(), packSize, packs };
}

// ---- AC1, AC15 (configuration) ---------------------------------------------

test.describe("M10-T6 configuration without players", () => {
  test("M10-T6-AC1: the configuration has «Formato» and «Carte per pacchetto», then «3 pacchetti · 45 carte a testa», and no «Giocatori»", async ({
    page,
  }) => {
    const draftId = await adminWithSetupDraft(page, "m10t6_ac1");
    await openConfig(page, draftId);

    await expect(field(page, "Giocatori")).toHaveCount(0);
    await expect(page.getByText("Giocatori", { exact: true })).toHaveCount(0);
    const format = field(page, "Formato");
    const packSize = field(page, "Carte per pacchetto");
    const packs = field(page, PACKS_LABEL);
    await expect(page.locator("select")).toHaveCount(2);
    for (const select of [format, packSize]) {
      await expect(select).toBeVisible();
      await expect(select).toHaveJSProperty("tagName", "SELECT");
    }
    await expect(packs).toBeVisible();
    await expect(packs).not.toHaveJSProperty("tagName", "SELECT");
    expect(await precedes(format, packSize), "format before size").toBe(true);
    expect(await precedes(packSize, packs), "size before packs").toBe(true);

    // A new draft: Pick 1, 15 x 3 (A-019); the choices of D-023, D-048.
    await expect(format.locator("option")).toHaveText(["Pick 1", "Pick 2"]);
    await expect(format.locator("option:checked")).toHaveText("Pick 1");
    await expect(packSize).toHaveValue("15");
    expect(await optionValues(packSize)).toEqual(PICK1_PACK_SIZES);
    await expect(packs).toHaveText(packsText(3, 15));
    await page.screenshot({
      path: "test-results/m10-t6-ac1-config.png",
      fullPage: true,
    });

    // «Pick 2» goes to its default, 14 x 3.
    const patched = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}`,
    );
    await format.selectOption({ label: "Pick 2" });
    const response = await patched;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({
      picksPerPass: 2,
      packSize: 14,
      packsPerPlayer: 3,
    });
    await expect(packSize).toHaveValue("14");
    expect(await optionValues(packSize)).toEqual(PICK2_PACK_SIZES);
    await expect(packs).toHaveText(packsText(3, 14));
    const view = await getDraftViaApi(page, draftId);
    expect(view.config).toEqual({
      players: null,
      packsPerPlayer: 3,
      packSize: 14,
      picksPerPass: 2,
    });
  });

  test("M10-T6-AC15: no horizontal scroll at 390 x 844 in the configuration", async ({
    page,
  }) => {
    const draftId = await adminWithSetupDraft(page, "m10t6_ac15_setup");
    // The longest texts: the warning for 8 next to the configuration.
    await patchViaApi(page, draftId, {
      packsPerPlayer: 5,
      packSize: 20,
      picksPerPass: 1,
    });
    await openConfig(page, draftId);
    await expect(anyEightWarning(page)).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: "test-results/m10-t6-ac15-setup.png",
      fullPage: true,
    });
  });
});

// ---- AC10 ---------------------------------------------------------------------

test.describe("M10-T6 cube check in the configuration", () => {
  test("M10-T6-AC10: in setup the check is for 2 players, with a warning when the cube is not enough for 8", async ({
    page,
  }) => {
    const draftId = await adminWithSetupDraft(page, "m10t6_ac10_setup");
    const section = configSection(page);

    // Default 15 x 3: 2 x 45 = 90 cards needed, 539 found; 8 x 45 = 360 is
    // enough too, so no warning.
    await openConfig(page, draftId);
    await expect(section).toBeVisible();
    await expect(section).toContainText(/(^|\D)90(\D|$)/);
    await expect(page.getByText(/mancano \d+ carte/)).toHaveCount(0);
    await expect(anyEightWarning(page)).toHaveCount(0);

    // 20 x 5 through the API (A-009 limits): 200 cards for 2 is enough, 800
    // for 8 is not: the cube is enough for 5, 261 short with 8.
    await patchViaApi(page, draftId, {
      packsPerPlayer: 5,
      packSize: 20,
      picksPerPass: 1,
    });
    const view = await getDraftViaApi(page, draftId);
    expect(view.cubeCheck).toMatchObject({ players: 2, enough: true });
    expect(view.maxPlayers).toBe(5);
    await openConfig(page, draftId);
    await expect(eightWarning(page, 5, 8 * 100 - FIXTURE_FOUND)).toBeVisible();
    await expect(section).toContainText(/(^|\D)200(\D|$)/);
    // The only «mancano» is the one of the warning: 2 players are fine.
    await expect(page.getByText(/mancano \d+ carte/)).toHaveCount(1);
    await page.screenshot({
      path: "test-results/m10-t6-ac10-warning.png",
      fullPage: true,
    });
  });

  test("M10-T6-AC10: a cube not enough for 2 players says how many cards are missing", async ({
    page,
  }) => {
    // The first 60 cards of the fixture list.
    const draftId = await adminWithSetupDraft(page, "m10t6_ac10_small", 60);
    const found = (await getDraftViaApi(page, draftId)).cube.cardCount;
    expect(found).toBeLessThan(90);
    await openConfig(page, draftId);
    // Default 15 x 3 for 2 players: 90 cards.
    await expect(missingText(page, 90 - found).first()).toBeVisible();
    await page.screenshot({
      path: "test-results/m10-t6-ac10-small.png",
      fullPage: true,
    });
  });

  test("M10-T6-AC10: in the lobby the check follows the joined members", async ({
    page,
    openContext,
  }) => {
    // 20 x 5 = 100 cards a player: enough for 5 of the 539 found.
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac10_lobby",
      packsPerPlayer: 5,
      packSize: 20,
      members: 5,
      joinedMembers: 1,
    });
    const { draftId } = lobby;

    await openConfig(page, draftId);
    await expect(joinedCounter(page, 2)).toBeVisible();
    await expect(eightWarning(page, 5, 261)).toBeVisible();
    await expect(page.getByText(/mancano \d+ carte/)).toHaveCount(1);

    // 6 joined: 600 cards needed, 61 missing.
    for (const member of lobby.members.slice(1)) {
      await joinDraftViaApi(member.page, draftId);
    }
    await openConfig(page, draftId);
    await expect(joinedCounter(page, 6)).toBeVisible();
    await expect(configSection(page)).toContainText(/mancano 61 carte/);
    const view = await getDraftViaApi(page, draftId);
    expect(view.cubeCheck).toEqual({
      players: 6,
      required: 600,
      available: FIXTURE_FOUND,
      missing: 61,
      enough: false,
    });
    await page.screenshot({
      path: "test-results/m10-t6-ac10-lobby.png",
      fullPage: true,
    });
  });
});

// ---- AC11, AC15 (lobby) ----------------------------------------------------

test.describe("M10-T6 lobby", () => {
  test("M10-T6-AC11: with fewer than 2 joined «Avvia draft» is disabled with «Servono almeno 2 iscritti.»; with 2 it starts", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac11_few",
      members: 1,
      joinedMembers: 0,
    });
    const { draftId } = lobby;
    const member = at(lobby.members, 0);

    await openDraft(page, draftId);
    await expect(joinedCounter(page, 1)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await expect(page.getByText(NOT_ENOUGH_JOINED)).toBeVisible();
    await page.screenshot({
      path: "test-results/m10-t6-ac11-one.png",
      fullPage: true,
    });

    // The admin leaves: 0 joined.
    await button(page, "Ritirati").click();
    await expect(joinedCounter(page, 0)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await expect(page.getByText(NOT_ENOUGH_JOINED)).toBeVisible();

    // The member and the admin join: 2, the cube is enough, it starts.
    await joinDraftViaApi(member.page, draftId);
    await button(page, "Partecipa").click();
    await expect(joinedCounter(page, 2)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();
    await expect(page.getByText(NOT_ENOUGH_JOINED)).toHaveCount(0);

    const started = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}/start`,
    );
    await button(page, "Avvia draft").click();
    expect((await started).status()).toBe(200);
    const players = await getPlayersViaApi(page, draftId);
    expect(players.map((p) => p.seatNo).sort()).toEqual([0, 1]);
    expect((await getDraftViaApi(page, draftId)).config.players).toBe(2);
  });

  test("M10-T6-AC11: with a cube short for the joined «Avvia draft» says «Con N iscritti mancano M carte nel cubo.»", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac11_short",
      packsPerPlayer: 5,
      packSize: 20,
      members: 5,
      joinedMembers: 5,
    });
    const { draftId } = lobby;

    // 6 joined x 100 = 600 cards, 539 found.
    await openDraft(page, draftId);
    await expect(joinedCounter(page, 6)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await expect(shortForJoined(page, 6, 61)).toBeVisible();
    await page.screenshot({
      path: "test-results/m10-t6-ac11-short.png",
      fullPage: true,
    });

    // One leaves: 5 x 100 = 500, enough.
    await leaveDraftViaApi(at(lobby.members, 4).page, draftId);
    await openDraft(page, draftId);
    await expect(joinedCounter(page, 5)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();
    await expect(
      page.getByText(/iscritti mancano \d+ carte nel cubo/),
    ).toHaveCount(0);
    const started = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}/start`,
    );
    await button(page, "Avvia draft").click();
    expect((await started).status()).toBe(200);
    expect((await getDraftViaApi(page, draftId)).config.players).toBe(5);
  });

  // D-041: after a 409 the lobby shows why and loads the players again. The
  // admin's page still shows 2 joined when the member leaves through the
  // API; the server refuses the start.
  test("M10-T6-AC11: a start refused because a player left shows the reason and the fresh count", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac11_left",
      members: 1,
      joinedMembers: 1,
    });
    const { draftId } = lobby;
    const member = at(lobby.members, 0);

    await openDraft(page, draftId);
    await expect(joinedCounter(page, 2)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();

    // The member leaves; the admin's page is not reloaded (the poll runs
    // every 30 seconds, D-041), so it still shows 2 and the button on.
    await leaveDraftViaApi(member.page, draftId);
    await expect(joinedCounter(page, 2)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();

    const started = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}/start`,
    );
    await button(page, "Avvia draft").click();
    const response = await started;
    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "wrong_player_count",
      joined: 1,
      min: 2,
      max: 8,
    });

    await expect(page.getByRole("alert")).toHaveText(
      "Servono da 2 a 8 iscritti: ora sono 1.",
    );
    await expect(joinedCounter(page, 1)).toBeVisible();
    await expect(joinedCounter(page, 2)).toHaveCount(0);
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await page.screenshot({
      path: "test-results/m10-t6-ac11-refused.png",
      fullPage: true,
    });

    expect((await getDraftViaApi(page, draftId)).status).toBe("lobby");
  });

  test("M10-T6-AC11 M10-T6-AC12: with 8 joined a member who has not joined sees «Partecipa» disabled; the configuration is the same with 2 and 8", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(120_000);
    // 15 x 3: 8 x 45 = 360 of 539, enough for 8.
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac11_full",
      packsPerPlayer: 3,
      packSize: 15,
      members: 8,
      joinedMembers: 1,
    });
    const { draftId } = lobby;
    const patches = recordPatches(page, draftId);

    // 2 joined.
    await openConfig(page, draftId);
    await expect(joinedCounter(page, 2)).toBeVisible();
    const configAt2 = await readConfig(page);
    expect(configAt2).toEqual({
      format: "Pick 1",
      packSize: "15",
      packs: packsText(3, 15),
    });
    const viewAt2 = await getDraftViaApi(page, draftId);
    expect(viewAt2.cubeCheck).toMatchObject({ players: 2, required: 90 });

    // 8 joined: the admin and 7 members; the 8th member is left out.
    const outside: SeededMember = at(lobby.members, 7);
    for (const member of lobby.members.slice(1, 7)) {
      await joinDraftViaApi(member.page, draftId);
    }
    await openConfig(page, draftId);
    await expect(joinedCounter(page, 8)).toBeVisible();
    // AC12: same format, pack size and packs text; only the cube check
    // changes.
    expect(await readConfig(page)).toEqual(configAt2);
    const viewAt8 = await getDraftViaApi(page, draftId);
    expect(viewAt8.config).toEqual(viewAt2.config);
    expect(viewAt8.cubeCheck).toEqual({
      players: 8,
      required: 360,
      available: FIXTURE_FOUND,
      missing: 0,
      enough: true,
    });
    expect(patches.map((request) => request.postData())).toEqual([]);
    await expect(button(page, "Avvia draft")).toBeEnabled();
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: "test-results/m10-t6-ac11-eight-admin.png",
      fullPage: true,
    });

    // AC11: the member outside sees the lobby full.
    await openDraft(outside.page, draftId);
    await expect(joinedCounter(outside.page, 8)).toBeVisible();
    await expect(button(outside.page, "Partecipa")).toBeVisible();
    await expect(button(outside.page, "Partecipa")).toBeDisabled();
    await expect(outside.page.getByText(FULL_TEXT)).toBeVisible();
    // A joined member does not see it.
    const inside = at(lobby.members, 0);
    await openDraft(inside.page, draftId);
    await expect(joinedCounter(inside.page, 8)).toBeVisible();
    await expect(button(inside.page, "Ritirati")).toBeVisible();
    await expect(inside.page.getByText(FULL_TEXT)).toHaveCount(0);
    await outside.page.screenshot({
      path: "test-results/m10-t6-ac11-eight-member.png",
      fullPage: true,
    });
  });

  test("M10-T6-AC15: no horizontal scroll at 390 x 844 in the lobby, for the admin and a member", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t6_ac15_lobby",
      packsPerPlayer: 5,
      packSize: 20,
      members: 5,
      joinedMembers: 5,
    });
    const { draftId } = lobby;

    // The admin: lobby, configuration, the warning for 8 and the reason
    // «Avvia draft» is off.
    await openDraft(page, draftId);
    await expect(joinedCounter(page, 6)).toBeVisible();
    await expect(shortForJoined(page, 6, 61)).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: "test-results/m10-t6-ac15-lobby-admin.png",
      fullPage: true,
    });

    const member = at(lobby.members, 0);
    await openDraft(member.page, draftId);
    await expect(joinedCounter(member.page, 6)).toBeVisible();
    await expectNoHorizontalScroll(member.page);
    await member.page.screenshot({
      path: "test-results/m10-t6-ac15-lobby-member.png",
      fullPage: true,
    });
  });
});
