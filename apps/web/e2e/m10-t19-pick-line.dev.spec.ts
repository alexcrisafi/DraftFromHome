import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  expect,
  getTableViaApi,
  pickViaApi,
  returnToForeground,
  seedDoneDraft,
  seedRunningDraft,
  test,
  type InfoBarView,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M10-T19, Playwright project "dev": the pack only in
// the centre of the table (D-075, which changes M10-T13-AC1). The drafts are
// seeded and played through the API (fixtures.ts): no request leaves
// localhost. The small locators and helpers are the ones of
// m10-t13-table-essentials (a spec file cannot be imported without
// registering its tests).
//
// UI contract (texts in Italian), draft page /d/<id>:
// - Players only: one <p> under the table with exactly «Pick p di P» from
//   me.info of GET /table (decisions with pick 2, A-011; «Pick M di M» at
//   the barrier and at the end, A-017). No «Pacchetto r di R» in the line.
// - The table centre (inside the element with aria-label «Tavolo») reads
//   «Pacchetto r di R» while the draft runs and «Il draft è finito!» at the
//   end, when the line under the table is gone (M10-T25-AC4).
//   It is the only «Pacchetto r di R» on the page.
// - A member who does not play has no line.

const PICK_TEXT = /\bPick \d+ di \d+/;
const PACK_TEXT = /Pacchetto \d+ di \d+/;

// ---- Locators ---------------------------------------------------------------

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatsOf(page: Page): Locator {
  return tableOf(page).locator("[data-seat]");
}

// The line under the table: the paragraph that says the pick. Matched by
// «Pick p di P» only, so that a line with more text is found and fails on
// its text, not on its absence.
function pickLineOf(page: Page): Locator {
  return page.locator("p").filter({ hasText: PICK_TEXT });
}

function centreLabelOf(page: Page): Locator {
  return tableOf(page).getByText(/^(Pacchetto \d+ di \d+|Il draft è finito!)$/);
}

// ---- Helpers ----------------------------------------------------------------

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function lineFor(info: InfoBarView): string {
  return `Pick ${info.pick} di ${info.totalPicks}`;
}

function myInfo(table: TableBody): InfoBarView {
  if (table.me === null) {
    throw new Error("the viewer has no seat in GET /table");
  }
  return table.me.info;
}

async function openTable(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(seatsOf(page).first()).toBeVisible();
}

async function boxOf(locator: Locator): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element without a box");
  }
  return box;
}

async function seedPlayers(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  players: number,
  options: {
    packsPerPlayer?: number;
    packSize?: number;
    picksPerPass?: number;
    adminPlays?: boolean;
  } = {},
): Promise<RunningDraft> {
  return seedRunningDraft({
    page,
    openContext,
    prefix,
    players,
    packsPerPlayer: options.packsPerPlayer ?? 2,
    packSize: options.packSize ?? 5,
    picksPerPass: options.picksPerPass ?? 1,
    ...(options.adminPlays === undefined
      ? {}
      : { adminPlays: options.adminPlays }),
  });
}

// The line is exactly «Pick k di M» (and the value of GET /table); the
// pack is only in the table centre, with the given text.
async function expectLineAndCentre(
  page: Page,
  draftId: string,
  line: string,
  centre: string,
): Promise<void> {
  const pickLine = pickLineOf(page);
  await expect(pickLine).toHaveCount(1);
  await expect(pickLine).toBeVisible();
  await expect(pickLine).toHaveText(line);
  await expect(pickLine).toHaveText(
    lineFor(myInfo(await getTableViaApi(page, draftId))),
  );
  await expect(pickLine).not.toContainText("Pacchetto");
  await expect(centreLabelOf(page)).toHaveText(centre);
  // The centre is the only place with «Pacchetto r di R».
  await expect(page.getByText(PACK_TEXT)).toHaveCount(
    centre === "Il draft è finito!" ? 0 : 1,
  );
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T19 pick line", () => {
  test("M10-T19-AC1: under the table a player reads only «Pick 1 di 5»; «Pacchetto 1 di 2» stays in the table centre; the line follows the table", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t19_ac1", 3);
    const view = playerAt(run, 0).page;

    await openTable(view, run.draftId);
    await expectLineAndCentre(
      view,
      run.draftId,
      "Pick 1 di 5",
      "Pacchetto 1 di 2",
    );
    // Under the table.
    const tableBox = await boxOf(tableOf(view));
    const lineBox = await boxOf(pickLineOf(view));
    expect(lineBox.y).toBeGreaterThanOrEqual(tableBox.y + tableBox.height - 1);
    await view.screenshot({
      path: "test-results/m10-t19-ac1-line.png",
      fullPage: true,
    });

    // A pick: the line follows the table without a reload.
    await pickViaApi(view, run.draftId);
    await returnToForeground(view);
    await expect(pickLineOf(view)).toHaveText("Pick 2 di 5");
    await expectLineAndCentre(
      view,
      run.draftId,
      "Pick 2 di 5",
      "Pacchetto 1 di 2",
    );
  });

  test("M10-T19-AC1: in round 2 the line restarts at «Pick 1 di 5» and only the centre says «Pacchetto 2 di 2»", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t19_ac1_r2", 2);
    const first = playerAt(run, 0);
    const second = playerAt(run, 1);
    // Four sweeps empty the packs of round 1: the server takes each last
    // card (forced pick, D-083, A-078).
    for (let sweep = 0; sweep < 4; sweep += 1) {
      await pickViaApi(first.page, run.draftId);
      await pickViaApi(second.page, run.draftId);
    }
    const table = await getTableViaApi(first.page, run.draftId);
    expect(table.status).toBe("running");
    expect(table.round).toBe(2);

    await openTable(first.page, run.draftId);
    await expectLineAndCentre(
      first.page,
      run.draftId,
      "Pick 1 di 5",
      "Pacchetto 2 di 2",
    );
  });

  test("M10-T19-AC1: with pick 2 the line counts the decisions («Pick 1 di 3», then «Pick 2 di 3» for 6 cards)", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t19_ac1_p2", 3, {
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;

    await openTable(view, run.draftId);
    await expectLineAndCentre(
      view,
      run.draftId,
      "Pick 1 di 3",
      "Pacchetto 1 di 1",
    );
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    await expectLineAndCentre(
      view,
      run.draftId,
      "Pick 2 di 3",
      "Pacchetto 1 di 1",
    );
  });

  test("M10-T19-AC1: at the barrier the line reads «Pick 5 di 5» and the centre «Pacchetto 1 di 2»", async ({
    page,
    openContext,
  }) => {
    // Three seats: with two, every last card is a forced pick (D-083,
    // A-078) and the round ends at once, with nobody at the barrier.
    const run = await seedPlayers(page, openContext, "m10t19_ac1_bar", 3);
    const first = playerAt(run, 0);
    // Round 1 passes to seat + 1. The first seat picks whenever it holds a
    // pack, the third feeds it, the second picks least: after these manual
    // picks the server takes the last card for the first seat (forced pick),
    // which then has all its picks of the round and waits for the second
    // seat (the barrier).
    for (const index of [0, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2]) {
      await pickViaApi(playerAt(run, index).page, run.draftId);
    }
    const table = await getTableViaApi(first.page, run.draftId);
    expect(table.status).toBe("running");
    expect(table.round).toBe(1);
    const info = myInfo(table);
    expect(info.packsInQueue).toBe(0);
    expect(info.pick).toBe(info.totalPicks);

    await openTable(first.page, run.draftId);
    await expectLineAndCentre(
      first.page,
      run.draftId,
      "Pick 5 di 5",
      "Pacchetto 1 di 2",
    );
  });

  // M10-T25-AC4: at the end no line and the centre «Il draft è finito!».
  test("M10-T19-AC1: at the end of the draft there is no pick line and the centre reads «Il draft è finito!» (M10-T25-AC4)", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t19_ac1_done",
    });
    const view = playerAt(run, 0).page;
    const table = await getTableViaApi(view, run.draftId);
    expect(table.status).toBe("done");

    await openTable(view, run.draftId);
    await expect(pickLineOf(view)).toHaveCount(0);
    await expect(view.getByText(PICK_TEXT)).toHaveCount(0);
    await expect(centreLabelOf(view)).toHaveText("Il draft è finito!");
    await expect(view.getByText(PACK_TEXT)).toHaveCount(0);
    // The sentence is said once, in the centre: no paragraph below.
    await expect(view.getByText(/^Il draft è finito/)).toHaveCount(1);
  });

  test("M10-T19-AC1: a member who does not play has no line; the centre still reads «Pacchetto 1 di 2»", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t19_ac1_np", 2, {
      adminPlays: false,
    });
    await openTable(page, run.draftId);
    await expect(seatsOf(page)).toHaveCount(run.players.length);
    await expect(
      page.getByText(/^Non giochi in questo draft\.?$/),
    ).toBeVisible();
    await expect(pickLineOf(page)).toHaveCount(0);
    await expect(page.getByText(PICK_TEXT)).toHaveCount(0);
    await expect(centreLabelOf(page)).toHaveText("Pacchetto 1 di 2");
    await expect(page.getByText(PACK_TEXT)).toHaveCount(1);
  });
});
