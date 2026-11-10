import type { BrowserContext, Locator, Page, Response } from "@playwright/test";
import {
  expect,
  getTableViaApi,
  returnToForeground,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M4-T5, Playwright project "dev": a whole draft played
// end to end through the UI by 3 users (dev-login), each on their own phone
// page (requirements: Draft; design: Motore del draft, API dell'app; A-011,
// D-023, D-040, D-041). The draft is seeded and started through the API
// (fixtures.ts); every pick goes through the pick screen. The card images
// of cards.scryfall.io are served by a local image: no request leaves
// localhost.
//
// The test visits the players in turn. On each visit the player's table
// (/d/<id>) is refreshed by a return to the foreground (D-041), never by
// waiting 30 s, and must show what GET /table says: «Scegli le carte» with
// packs in the queue, without it the own seat unlit (D-063), «Il draft è
// finito» at the end. With packs in the queue the player opens the pick
// screen through the link, selects the first n cards (n = picks_per_pass):
// one tap on each card in the overview, which stays (D-061); then it
// confirms, opens the next pack with «Apri il prossimo pacchetto» (D-059,
// M10-T9-AC25), and goes on until the app leaves the pick page by itself:
// to the table with nothing in the queue, to the own list (/d/<id>/pool)
// at the end of the draft (M10-T25-AC1, AC2, D-082). The loop ends when
// every table shows the end.
//
// UI contract used (see m4-t3-table and m4-t4-pick):
// - table: seats `[aria-label="Tavolo"] [data-seat]` with data-lit, the
//   info line «Pick p di P» (D-063, M10-T13-AC1, D-075; gone at the end,
//   M10-T25-AC4), the link «Scegli le carte», at the end the table centre
//   «Il draft è finito!» and the link «Le tue carte»;
// - pick: the overview grid `main button[data-selected]` (the default; a
//   tap selects an unselected card), the single view
//   `[data-testid="card-frame"] img` (never opened here), «Selezionate k di
//   n», «Conferma» (POST /picks {seatPickNo, cardIdxs}), the heading «In
//   attesa del prossimo pacchetto» (a direct entry with no pack; a finished
//   draft goes to the table, M10-T25-AC4), a link back to the table: the back link «← Tavolo», accessible name «Torna al tavolo»
//   (D-073, A-069).

// A whole draft through the UI takes minutes, not seconds.
const FULL_DRAFT_TIMEOUT_MS = 10 * 60_000;
// Visits beyond 3 × the decisions: one empty round of visits at the end.
const EXTRA_VISITS = 6;

const DONE_TEXT = /^Il draft è finito!$/;
const WAITING_PICK_TEXT = "In attesa del prossimo pacchetto";

type FullDraftConfig = {
  label: string;
  players: number;
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
};

type Decision = { seatPickNo: number; cardIdxs: number[] };

type FullDraftResult = {
  run: RunningDraft;
  // Every confirmed pick of a player, by seat, in order.
  decisions: Map<number, Decision[]>;
  visits: number;
};

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function decisionsPerPlayer(config: FullDraftConfig): number {
  return (config.packsPerPlayer * config.packSize) / config.picksPerPass;
}

function cardsPerPlayer(config: FullDraftConfig): number {
  return config.packsPerPlayer * config.packSize;
}

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function decisionsOf(
  decisions: Map<number, Decision[]>,
  seatNo: number,
): Decision[] {
  let list = decisions.get(seatNo);
  if (list === undefined) {
    list = [];
    decisions.set(seatNo, list);
  }
  return list;
}

function countDecisions(decisions: Map<number, Decision[]>): number {
  let total = 0;
  for (const list of decisions.values()) {
    total += list.length;
  }
  return total;
}

// ---- Locators ---------------------------------------------------------------

function seatsOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"] [data-seat]');
}

function seatOf(page: Page, seatNo: number): Locator {
  return page.locator(`[aria-label="Tavolo"] [data-seat="${seatNo}"]`);
}

// The info line of a player (D-063, M10-T13-AC1, D-075).
const infoLine = (page: Page) => page.getByText(/^Pick \d+ di \d+$/);

const pickLink = (page: Page) =>
  page.getByRole("link", { name: "Scegli le carte", exact: true });
const tableDoneText = (page: Page) => page.getByText(DONE_TEXT);
const backToTableLink = (page: Page) =>
  page.getByRole("link", { name: "Torna al tavolo", exact: true });

const frameOf = (page: Page) => page.getByTestId("card-frame");
const frameImage = (page: Page) => frameOf(page).locator("img");
const gridItems = (page: Page) =>
  page.locator("main button[data-selected]").filter({ visible: true });
const pickWaiting = (page: Page) =>
  page.getByRole("heading", { name: WAITING_PICK_TEXT });
const pickDone = (page: Page) => page.getByRole("heading", { name: DONE_TEXT });
const confirmButton = (page: Page) =>
  page.getByRole("button", { name: "Conferma", exact: true });
// D-059 (M10-T9-AC25): after a confirm with packs in the queue.
const nextPackButton = (page: Page) =>
  page.getByRole("button", { name: "Apri il prossimo pacchetto", exact: true });

function selectedText(page: Page, k: number, n: number): Locator {
  return page.getByText(new RegExp(`Selezionate ${k} di ${n}(?!\\d)`)).first();
}

// ---- Table ------------------------------------------------------------------

function isTableResponse(draftId: string): (response: Response) => boolean {
  const tablePath = `/api/drafts/${draftId}/table`;
  return (response) =>
    response.request().method() === "GET" &&
    pathnameOf(response.url()) === tablePath &&
    response.status() === 200;
}

// Refreshes the player's table (a return to the foreground when the page is
// already there, D-041) and checks that the page shows what GET /table says.
async function refreshTable(page: Page, draftId: string): Promise<TableBody> {
  const answered = page.waitForResponse(isTableResponse(draftId));
  if (pathnameOf(page.url()) === `/d/${draftId}`) {
    await returnToForeground(page);
  } else {
    await page.goto(`/d/${draftId}`);
  }
  const table = (await (await answered).json()) as TableBody;
  await expect(seatsOf(page).first()).toBeVisible();
  if (table.me === null) {
    throw new Error("the player has no seat in GET /table");
  }
  if (table.status === "done") {
    await expect(tableDoneText(page)).toBeVisible();
    await expect(pickLink(page)).toHaveCount(0);
  } else if (table.me.info.packsInQueue > 0) {
    await expect(pickLink(page)).toBeVisible();
  } else {
    // Nothing to pick (D-063): no link and the own seat unlit.
    await expect(seatOf(page, table.me.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(pickLink(page)).toHaveCount(0);
  }
  return table;
}

// ---- Pick -------------------------------------------------------------------

function isPicksResponse(draftId: string): (response: Response) => boolean {
  const picksPath = `/api/drafts/${draftId}/picks`;
  return (response) =>
    response.request().method() === "POST" &&
    pathnameOf(response.url()) === picksPath;
}

// From the table: opens the pick screen, picks the first n cards of every
// pack that comes, until the screen waits or the draft ends; then goes back
// to the table. Returns the confirmed picks.
async function playVisit(
  page: Page,
  draftId: string,
  n: number,
  maxPicks: number,
): Promise<Decision[]> {
  const made: Decision[] = [];
  await pickLink(page).click();
  await page.waitForURL(`**/d/${draftId}/pick`);

  for (;;) {
    await expect(
      gridItems(page).first().or(pickWaiting(page)).or(pickDone(page)).first(),
    ).toBeVisible();
    if (
      (await pickWaiting(page).isVisible()) ||
      (await pickDone(page).isVisible())
    ) {
      break;
    }
    if (made.length >= maxPicks) {
      throw new Error(
        `the pick screen still shows a pack after ${made.length} picks in one visit`,
      );
    }

    // A new pack: nothing selected, the confirm disabled.
    await expect(selectedText(page, 0, n)).toBeVisible();
    await expect(confirmButton(page)).toBeDisabled();
    for (let i = 0; i < n; i += 1) {
      await gridItems(page).nth(i).click();
      // Still the overview, the card selected (D-061).
      await expect(frameOf(page)).toHaveCount(0);
      await expect(gridItems(page).nth(i)).toHaveAttribute(
        "data-selected",
        "true",
      );
    }
    await expect(selectedText(page, n, n)).toBeVisible();
    await expect(confirmButton(page)).toBeEnabled();

    const answered = page.waitForResponse(isPicksResponse(draftId));
    await confirmButton(page).click();
    const response = await answered;
    const body = response.request().postDataJSON() as Decision;
    expect(body.cardIdxs, "cardIdxs of POST /picks").toHaveLength(n);
    expect(new Set(body.cardIdxs).size, "distinct cardIdxs in one pick").toBe(
      n,
    );
    expect(response.status(), `POST /picks: ${await response.text()}`).toBe(
      200,
    );
    made.push({ seatPickNo: body.seatPickNo, cardIdxs: [...body.cardIdxs] });

    // After the confirm: «Apri il prossimo pacchetto» (D-059, M10-T9-AC25),
    // or the app leaves the pick page: to the table with nothing in the
    // queue, to the own list at the end (M10-T25-AC1, AC2); never the old
    // pack with n cards selected.
    const pickPath = `/d/${draftId}/pick`;
    await expect
      .poll(
        async () =>
          pathnameOf(page.url()) !== pickPath ||
          (await nextPackButton(page).isVisible()),
        { message: "next pack button, or away from the pick page" },
      )
      .toBe(true);
    if (pathnameOf(page.url()) !== pickPath) {
      expect([`/d/${draftId}`, `/d/${draftId}/pool`]).toContain(
        pathnameOf(page.url()),
      );
      return made;
    }
    await nextPackButton(page).click();
    await expect(selectedText(page, 0, n)).toBeVisible();
  }

  await backToTableLink(page).click();
  await page.waitForURL(`**/d/${draftId}`);
  await expect(seatsOf(page).first()).toBeVisible();
  return made;
}

// ---- The whole draft --------------------------------------------------------

async function playFullDraft(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  config: FullDraftConfig,
): Promise<FullDraftResult> {
  const run = await seedRunningDraft({
    page,
    openContext,
    prefix: `m4t5_${config.label}`,
    players: config.players,
    packsPerPlayer: config.packsPerPlayer,
    packSize: config.packSize,
    picksPerPass: config.picksPerPass,
  });
  expect(run.players).toHaveLength(config.players);

  const perPlayer = decisionsPerPlayer(config);
  const totalDecisions = config.players * perPlayer;
  const maxVisits = 3 * totalDecisions + EXTRA_VISITS;
  const decisions = new Map<number, Decision[]>();
  const finished = new Set<number>();
  const watcher = playerAt(run, 0);
  let midShot = false;
  let visits = 0;

  for (const player of run.players) {
    await player.page.goto(`/d/${run.draftId}`);
    await expect(seatsOf(player.page).first()).toBeVisible();
  }

  for (let turn = 0; finished.size < run.players.length; turn += 1) {
    const player = playerAt(run, turn % run.players.length);
    if (finished.has(player.seatNo)) {
      continue;
    }
    if (visits >= maxVisits) {
      throw new Error(
        `the draft did not finish after ${visits} visits (limit ${maxVisits}): ` +
          `${countDecisions(decisions)} of ${totalDecisions} picks made, ` +
          `${finished.size} of ${run.players.length} tables show the end`,
      );
    }
    visits += 1;

    const table = await refreshTable(player.page, run.draftId);
    if (
      !midShot &&
      player.seatNo === watcher.seatNo &&
      table.status === "running" &&
      countDecisions(decisions) * 2 >= totalDecisions
    ) {
      midShot = true;
      await player.page.screenshot({
        path: `test-results/m4-t5-${config.label}-mid-table.png`,
        fullPage: true,
      });
    }
    if (table.status === "done") {
      finished.add(player.seatNo);
      continue;
    }
    if (table.me !== null && table.me.info.packsInQueue > 0) {
      const made = await playVisit(
        player.page,
        run.draftId,
        config.picksPerPass,
        perPlayer,
      );
      decisionsOf(decisions, player.seatNo).push(...made);
    }
  }

  return { run, decisions, visits };
}

// AC1 / AC2: every pick of every player went through the UI with n cards.
function expectEveryPickHasN(
  result: FullDraftResult,
  config: FullDraftConfig,
): void {
  // M10-T26-AC2 (A-078): the last decision of every pack (its last n cards)
  // is forced and made by the server: never through the UI.
  const perPlayer = decisionsPerPlayer(config);
  const perRound = config.packSize / config.picksPerPass;
  const manual = Array.from({ length: perPlayer }, (_, i) => i + 1).filter(
    (seatPickNo) => seatPickNo % perRound !== 0,
  );
  for (const player of result.run.players) {
    const list = result.decisions.get(player.seatNo) ?? [];
    expect(list, `picks of seat ${player.seatNo}`).toHaveLength(manual.length);
    expect(
      list.map((decision) => decision.seatPickNo),
      `seatPickNo of seat ${player.seatNo}`,
    ).toEqual(manual);
    for (const decision of list) {
      expect(decision.cardIdxs).toHaveLength(config.picksPerPass);
    }
  }
}

// AC3: status done, packs × size cards for every player, all distinct, and
// every table shows the end.
async function expectDraftDone(
  result: FullDraftResult,
  config: FullDraftConfig,
): Promise<void> {
  const { run } = result;
  const cards = cardsPerPlayer(config);

  const draftResponse = await playerAt(run, 0).page.request.get(
    `/api/drafts/${encodeURIComponent(run.draftId)}`,
  );
  expect(draftResponse.status(), await draftResponse.text()).toBe(200);
  const draft = (await draftResponse.json()) as { status: string };
  expect(draft.status).toBe("done");

  for (const player of run.players) {
    const table = await getTableViaApi(player.page, run.draftId);
    expect(table.status).toBe("done");
    expect(table.seats).toHaveLength(config.players);
    for (const seat of table.seats) {
      expect(seat.cardsTaken, `cards of seat ${seat.seatNo}`).toBe(cards);
      expect(seat.queueLength).toBe(0);
    }
    expect(table.me?.seatNo).toBe(player.seatNo);
    expect(table.me?.info.cardsTaken).toBe(cards);
  }

  // The cards picked through the UI: all but the forced last n cards of
  // each pack (M10-T26-AC2), no card taken twice. The pools are still full
  // (cardsTaken above).
  const manualCards = cards - config.packsPerPlayer * config.picksPerPass;
  const all: number[] = [];
  for (const player of run.players) {
    const picked = (result.decisions.get(player.seatNo) ?? []).flatMap(
      (decision) => decision.cardIdxs,
    );
    expect(picked, `cards picked by seat ${player.seatNo}`).toHaveLength(
      manualCards,
    );
    all.push(...picked);
  }
  expect(all).toHaveLength(config.players * manualCards);
  expect(new Set(all).size, "distinct cards across all players").toBe(
    all.length,
  );

  // Every table shows the end and the way to the cards; no pick line at
  // the end (M10-T25-AC4).
  for (const player of run.players) {
    await player.page.goto(`/d/${run.draftId}`);
    await expect(seatsOf(player.page).first()).toBeVisible();
    await expect(tableDoneText(player.page)).toBeVisible();
    await expect(pickLink(player.page)).toHaveCount(0);
    await expect(infoLine(player.page)).toHaveCount(0);
    await expect(
      player.page.getByRole("link", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
  }
  const watcher = playerAt(run, 0).page;
  await watcher.screenshot({
    path: `test-results/m4-t5-${config.label}-final-table.png`,
    fullPage: true,
  });

  // The pick page of the finished draft goes to the table (M10-T25-AC4).
  await watcher.goto(`/d/${run.draftId}/pick`);
  await expect
    .poll(() => pathnameOf(watcher.url()), { message: "on the table" })
    .toBe(`/d/${run.draftId}`);
  await expect(pickDone(watcher)).toHaveCount(0);
  await expect(frameImage(watcher)).toHaveCount(0);
  await expect(gridItems(watcher)).toHaveCount(0);
}

// ---- Tests ------------------------------------------------------------------

const PICK_1: FullDraftConfig = {
  label: "pick1",
  players: 3,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};

const PICK_2: FullDraftConfig = {
  label: "pick2",
  players: 3,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

test.describe("M4-T5 full draft", () => {
  test("M4-T5-AC1, M4-T5-AC3: 3 users complete a draft with pick 1 and 2 packs of 5 cards; at the end the draft is done and every player has 10 cards (pick 1)", async ({
    page,
    openContext,
  }) => {
    test.slow();
    test.setTimeout(FULL_DRAFT_TIMEOUT_MS);
    expect(cardsPerPlayer(PICK_1)).toBe(10);

    const result =
      await test.step("M4-T5-AC1: play the whole draft through the UI", async () => {
        const played = await playFullDraft(page, openContext, PICK_1);
        expectEveryPickHasN(played, PICK_1);
        return played;
      });
    await test.step("M4-T5-AC3: the draft is done and every player has 10 cards", async () => {
      await expectDraftDone(result, PICK_1);
    });
  });

  test("M4-T5-AC2, M4-T5-AC3: 3 users complete a draft with pick 2 and 2 packs of 6 cards; every pick is 2 cards; at the end the draft is done and every player has 12 cards (pick 2)", async ({
    page,
    openContext,
  }) => {
    test.slow();
    test.setTimeout(FULL_DRAFT_TIMEOUT_MS);
    expect(cardsPerPlayer(PICK_2)).toBe(12);

    const result =
      await test.step("M4-T5-AC2: play the whole draft through the UI, 2 cards per pick", async () => {
        const played = await playFullDraft(page, openContext, PICK_2);
        expectEveryPickHasN(played, PICK_2);
        return played;
      });
    await test.step("M4-T5-AC3: the draft is done and every player has 12 cards", async () => {
      await expectDraftDone(result, PICK_2);
    });
  });
});
