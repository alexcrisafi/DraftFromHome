import type { Locator, Page } from "@playwright/test";
import {
  CARD_IMAGE_HEIGHT,
  CARD_IMAGE_WIDTH,
  expect,
  getPackViaApi,
  getPoolViaApi,
  getTableViaApi,
  pickViaApi,
  returnToForeground,
  seedDoneDraft,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";
import { expectedManaCostLabel } from "./mana-label";

// Acceptance tests for D-049 (M4-T4-AC7, AC8, AC9 and M4-T3-AC7),
// Playwright project "dev": the cards picked so far, during the draft
// (requirements: Schermata del pick; design: API dell'app, /pool; A-023,
// D-024, D-049). The drafts are seeded and played through the API
// (fixtures.ts). Card images of cards.scryfall.io are served by the local
// 488×680 image (routeCardImages): no request leaves localhost.
//
// UI contract (texts in Italian):
// - pick screen /d/<id>/pick: a button «Le mie carte (N)», with
//   N = (seatPickNo − 1) × picksPerPass, the cards picked so far;
// - table /d/<id> while the draft runs, for a player only: the same button,
//   with N = «carte prese» (info.cardsTaken of GET /table), both with a pack
//   to pick and while waiting (no «Scegli le carte», the own seat
//   [data-seat] unlit: D-063). A member who does not play has no button. At
//   the end the button is gone and the link «Le tue carte» stays;
// - the button opens, on the same page, a modal dialog (native <dialog>,
//   showModal) with accessible name «Le mie carte». Its data comes only from
//   GET /api/drafts/<id>/pool (never /pools);
// - the cards are in sections ordered as the pool (A-023): «Bianco», «Blu»,
//   «Nero», «Rosso», «Verde», «Multicolore», «Incolore», «Terre», each
//   section a heading with the group name; inside a group cmc ascending
//   (null = 0), then name (code-unit order);
// - a toggle group with aria-label «Vista» and two buttons with aria-pressed:
//   «Immagini» (the default: a grid of card images, alt = card name, lazy)
//   and «Lista» (compact rows [data-testid="pool-card"] with the name in
//   [data-testid="card-name"] and the mana cost, no type, no image);
// - images follow M4-T4-AC6: only cards.scryfall.io, object-fit contain or
//   488×680 proportions, nothing over them, no filter or fade; without a
//   usable image the card shows as text (name, cost, type);
// - 0 cards: the text «Nessuna carta scelta finora.»;
// - the X «Chiudi le mie carte» (D-073) and Esc close the dialog. Back on
//   the pick screen the same view
//   (overview or single card, D-053), the same card and the same selection
//   are there; nothing is sent. While the dialog is open the arrow keys do
//   not move the card behind it;
// - the pick screen opens on the overview (D-053): one <button
//   data-selected="true|false"> per card; a tap on an unselected card
//   selects it and the overview stays, a tap on a selected card opens it
//   alone in [data-testid="card-frame"] (D-061). There the button is
//   «Deseleziona» on a selected card and «Seleziona» on an unselected one.

const IMAGE_HOST = "cards.scryfall.io";
const PHONE_WIDTH = 390;
const CARD_RATIO = CARD_IMAGE_WIDTH / CARD_IMAGE_HEIGHT;
const RATIO_TOLERANCE = 0.03;
const EMPTY_TEXT = "Nessuna carta scelta finora.";

// ---- Expected order (A-023) -------------------------------------------------

const GROUPS = [
  "Bianco",
  "Blu",
  "Nero",
  "Rosso",
  "Verde",
  "Multicolore",
  "Incolore",
  "Terre",
] as const;
type Group = (typeof GROUPS)[number];

const SINGLE_COLOR_GROUP: Readonly<Record<string, Group>> = {
  W: "Bianco",
  U: "Blu",
  B: "Nero",
  R: "Rosso",
  G: "Verde",
};

function groupOf(card: PackCardView): Group {
  const frontType = (card.typeLine ?? "").split(" // ")[0] ?? "";
  if (frontType.includes("Land")) {
    return "Terre";
  }
  if (card.colors.length === 1) {
    const group = SINGLE_COLOR_GROUP[card.colors[0] ?? ""];
    if (group === undefined) {
      throw new Error(`unknown colour ${String(card.colors[0])}`);
    }
    return group;
  }
  return card.colors.length > 1 ? "Multicolore" : "Incolore";
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function compareInGroup(a: PackCardView, b: PackCardView): number {
  const byCost = (a.cmc ?? 0) - (b.cmc ?? 0);
  return byCost !== 0 ? byCost : compareCodeUnits(a.name, b.name);
}

type ExpectedGroup = { group: Group; cards: PackCardView[] };

function expectedGroups(cards: readonly PackCardView[]): ExpectedGroup[] {
  return GROUPS.flatMap((group) => {
    const inGroup = cards
      .filter((card) => groupOf(card) === group)
      .sort(compareInGroup);
    return inGroup.length === 0 ? [] : [{ group, cards: inGroup }];
  });
}

function sortedPool(cards: readonly PackCardView[]): PackCardView[] {
  return expectedGroups(cards).flatMap((group) => group.cards);
}

// ---- Helpers ----------------------------------------------------------------

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function firstOf<T>(items: readonly T[], what: string): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error(`no ${what}`);
  }
  return item;
}

// `sweeps` times, every seat with a pack picks once, in seat order. With 2
// players each seat makes one decision per sweep.
async function pickSweeps(run: RunningDraft, sweeps: number): Promise<void> {
  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    for (const player of run.players) {
      const current = await getPackViaApi(player.page, run.draftId);
      if (current.pack !== null) {
        await pickViaApi(player.page, run.draftId);
      }
    }
  }
}

// N of the pick screen: (seatPickNo − 1) × picksPerPass.
async function pickedSoFar(page: Page, draftId: string): Promise<number> {
  const body = await getPackViaApi(page, draftId);
  if (body.pack === null) {
    throw new Error("the seat has no pack");
  }
  return (body.seatPickNo - 1) * body.pack.picksPerPass;
}

type RequestSpy = {
  // GET /api/drafts/<id>/pool
  pool: string[];
  // any request to /api/drafts/<id>/pools
  pools: string[];
  // POST /api/drafts/<id>/picks
  picks: string[];
};

function spyRequests(page: Page, draftId: string): RequestSpy {
  const spy: RequestSpy = { pool: [], pools: [], picks: [] };
  const base = `/api/drafts/${draftId}`;
  page.on("request", (request) => {
    const path = pathnameOf(request.url());
    if (path === `${base}/pool` && request.method() === "GET") {
      spy.pool.push(request.url());
    } else if (path === `${base}/pools`) {
      spy.pools.push(`${request.method()} ${request.url()}`);
    } else if (path === `${base}/picks` && request.method() === "POST") {
      spy.picks.push(request.url());
    }
  });
  return spy;
}

// ---- Locators ---------------------------------------------------------------

function button(scope: Page | Locator, name: string | RegExp): Locator {
  return scope.getByRole("button", {
    name,
    exact: typeof name === "string",
  });
}

const myCardsButton = (page: Page, count: number) =>
  button(page, `Le mie carte (${count})`);
const anyMyCardsButton = (page: Page) => button(page, /^Le mie carte\b/);

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Le mie carte", exact: true });
}

function viewGroup(dialog: Locator): Locator {
  return dialog.getByRole("group", { name: "Vista", exact: true });
}

const imagesToggle = (dialog: Locator) => button(viewGroup(dialog), "Immagini");
const listToggle = (dialog: Locator) => button(viewGroup(dialog), "Lista");
const closeButton = (dialog: Locator) => button(dialog, "Chiudi le mie carte");

function dialogImages(dialog: Locator): Locator {
  return dialog.locator("img");
}

function listRows(dialog: Locator): Locator {
  return dialog.getByTestId("pool-card");
}

const groupHeadingNames: ReadonlySet<string> = new Set(GROUPS);

// The texts of the group headings in the dialog, in DOM order.
async function shownGroupHeadings(dialog: Locator): Promise<string[]> {
  const texts = await dialog.getByRole("heading").allTextContents();
  return texts
    .map((text) => text.trim())
    .filter((text) => groupHeadingNames.has(text));
}

async function textsOf(locator: Locator): Promise<string[]> {
  return (await locator.allTextContents()).map((text) => text.trim());
}

async function altsOf(images: Locator): Promise<string[]> {
  return images.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("alt") ?? ""),
  );
}

// Pick screen: the frame of the current card (single view).
function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function frameImage(page: Page): Locator {
  return frameOf(page).locator("img");
}

// Pick screen: the cards of the overview grid, in pack order (D-053).
function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

async function gridName(page: Page, index: number): Promise<string> {
  const alt = await gridItems(page)
    .nth(index)
    .locator("img")
    .getAttribute("alt");
  if (alt === null || alt === "") {
    throw new Error(`grid card ${index} without alt`);
  }
  return alt;
}

function counter(page: Page, i: number, total: number): Locator {
  return page.getByText(new RegExp(`^${i} / ${total}$`));
}

function selectedText(page: Page, k: number, n: number): Locator {
  return page.getByText(new RegExp(`Selezionate ${k} di ${n}(?!\\d)`)).first();
}

const selectToggle = (page: Page) => button(page, /^(Seleziona|Deseleziona)$/);
const nextCard = (page: Page) => button(page, "Carta successiva");
const previousCard = (page: Page) => button(page, "Carta precedente");
const confirmButton = (page: Page) => button(page, "Conferma");

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(gridItems(page).first()).toBeVisible();
}

// From the overview: one tap on an unselected card selects it; the overview
// stays (D-061).
async function selectFromGrid(page: Page, index: number): Promise<void> {
  await expect(gridItems(page).nth(index)).toHaveAttribute(
    "data-selected",
    "false",
  );
  await gridItems(page).nth(index).click();
  await expect(frameOf(page)).toHaveCount(0);
  await expect(gridItems(page).nth(index)).toHaveAttribute(
    "data-selected",
    "true",
  );
}

async function openTable(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(page.locator('[aria-label="Tavolo"]')).toBeVisible();
}

// ---- Geometry and style -----------------------------------------------------

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element without a box");
  }
  return box;
}

// Where object-fit: contain (centred) draws a 488×680 image in the box.
function paintedRect(box: Box): Box {
  const width = Math.min(box.width, box.height * CARD_RATIO);
  const height = width / CARD_RATIO;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageStyle = { getPropertyValue(property: string): string };
type PageElement = { parentElement: PageElement | null; tagName: string };
type PageWindow = {
  getComputedStyle(target: unknown): PageStyle;
  document: { elementFromPoint(x: number, y: number): unknown };
};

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

// The image and every ancestor: no filter, opacity 1.
async function expectNoFilterOrFade(image: Locator): Promise<void> {
  const offenders = await image.evaluate((element) => {
    const view = globalThis as unknown as PageWindow;
    const found: string[] = [];
    let node: PageElement | null = element as unknown as PageElement;
    while (node !== null) {
      const style = view.getComputedStyle(node);
      const filter = style.getPropertyValue("filter");
      const opacity = style.getPropertyValue("opacity");
      if (filter !== "none" || opacity !== "1") {
        found.push(`${node.tagName} filter=${filter} opacity=${opacity}`);
      }
      node = node.parentElement;
    }
    return found;
  });
  expect(offenders, "filter or opacity on the image").toEqual([]);
}

// The top element at the corners and at the bottom centre of the drawn
// image (the artist and copyright line) is the image itself.
async function expectNothingOver(image: Locator): Promise<void> {
  await image.evaluate((element) => {
    (
      element as unknown as {
        scrollIntoView(options: { block: string; inline: string }): void;
      }
    ).scrollIntoView({ block: "center", inline: "center" });
  });
  const painted = paintedRect(await boxOf(image));
  const inset = 3;
  const left = painted.x + inset;
  const right = painted.x + painted.width - inset;
  const top = painted.y + inset;
  const bottom = painted.y + painted.height - inset;
  const points: [number, number][] = [
    [left, top],
    [right, top],
    [left, bottom],
    [right, bottom],
    [painted.x + painted.width / 2, bottom],
  ];
  const hits = await image.evaluate((element, at) => {
    const view = globalThis as unknown as PageWindow;
    return at.map(([x, y]) => view.document.elementFromPoint(x, y) === element);
  }, points);
  expect(hits, `top element at ${JSON.stringify(points)}`).toEqual(
    points.map(() => true),
  );
}

// M4-T4-AC6 on an image of the dialog. Lazy images may not be loaded yet:
// src and alt are checked, not the load state.
async function expectCardImage(
  image: Locator,
  card: PackCardView,
): Promise<void> {
  const src = await image.getAttribute("src");
  expect(src === null ? "" : new URL(src).hostname, `src of ${card.name}`).toBe(
    IMAGE_HOST,
  );
  expect(src, `src of ${card.name} comes from /pool`).toBe(card.imageUrl);
  await expect(image).toHaveAttribute("alt", card.name);
  if ((await computedStyle(image, "object-fit")) !== "contain") {
    const box = await boxOf(image);
    expect(
      Math.abs(box.width / box.height / CARD_RATIO - 1),
      `proportions of ${card.name}`,
    ).toBeLessThanOrEqual(RATIO_TOLERANCE);
  }
  await expectNoFilterOrFade(image);
  await expectNothingOver(image);
}

// No horizontal scroll at the phone width: the page and the open dialog.
async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, "page scrollWidth").toBeLessThanOrEqual(PHONE_WIDTH);
  }
  const dialog = await page.evaluate<[number, number] | null>(
    "(() => { const d = document.querySelector('dialog[open]'); return d === null ? null : [d.scrollWidth, d.clientWidth]; })()",
  );
  if (dialog !== null) {
    const [scrollWidth, clientWidth] = dialog;
    expect(scrollWidth, "dialog scrollWidth").toBeLessThanOrEqual(clientWidth);
    expect(clientWidth, "dialog width").toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// The grid shows the pool in the A-023 order.
async function expectSortedGrid(
  dialog: Locator,
  pool: readonly PackCardView[],
): Promise<void> {
  const expected = sortedPool(pool);
  await expect(dialogImages(dialog)).toHaveCount(expected.length);
  expect(await altsOf(dialogImages(dialog))).toEqual(
    expected.map((card) => card.name),
  );
  expect(await shownGroupHeadings(dialog)).toEqual(
    expectedGroups(pool).map((group) => group.group),
  );
}

// ---- M4-T4-AC7 --------------------------------------------------------------

test.describe("D-049 picked cards on the pick screen", () => {
  test("M4-T4-AC7: «Le mie carte (N)» counts the cards picked so far and opens them sorted by colour and cost", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_ac7",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    const spy = spyRequests(view, run.draftId);

    // Before the first pick: 0 cards.
    expect(await pickedSoFar(view, run.draftId)).toBe(0);
    await openPick(view, run.draftId);
    await expect(myCardsButton(view, 0)).toBeVisible();
    await myCardsButton(view, 0).click();
    const empty = dialogOf(view);
    await expect(empty).toBeVisible();
    await expect(empty.getByText(EMPTY_TEXT, { exact: true })).toBeVisible();
    await expect(dialogImages(empty)).toHaveCount(0);
    await expect(listRows(empty)).toHaveCount(0);
    await view.screenshot({ path: "test-results/d049-m4-t4-ac7-empty.png" });
    await closeButton(empty).click();
    await expect(empty).toBeHidden();

    // Three decisions of pick 2: 6 cards, the fourth pack in hand.
    await pickSweeps(run, 3);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(pool).toHaveLength(6);
    expect(await pickedSoFar(view, run.draftId)).toBe(6);

    await openPick(view, run.draftId);
    await expect(myCardsButton(view, 6)).toBeVisible();
    await myCardsButton(view, 6).click();
    const dialog = dialogOf(view);
    await expect(dialog).toBeVisible();
    // Same page: the dialog opens over the pick screen.
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);

    await expectSortedGrid(dialog, pool);
    await view.screenshot({
      path: "test-results/d049-m4-t4-ac7-grid.png",
      fullPage: true,
    });

    // Only GET /pool feeds the view, never /pools.
    expect(spy.pool.length, "GET /pool requests").toBeGreaterThan(0);
    expect(spy.pools, "requests to /pools").toEqual([]);
    expect(spy.picks, "POST /picks").toEqual([]);
  });

  // ---- M4-T4-AC8 ------------------------------------------------------------

  test("M4-T4-AC8: the picked cards show as a grid of images, switch to a compact list with name and cost and back, without horizontal scroll", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_ac8",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const spy = spyRequests(view, run.draftId);
    await pickSweeps(run, 3);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(pool).toHaveLength(6);
    const expected = sortedPool(pool);

    await openPick(view, run.draftId);
    await myCardsButton(view, 6).click();
    const dialog = dialogOf(view);
    await expect(dialog).toBeVisible();

    // Default: the grid of images.
    await expect(viewGroup(dialog)).toBeVisible();
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "true");
    await expect(listToggle(dialog)).toHaveAttribute("aria-pressed", "false");
    await expectSortedGrid(dialog, pool);
    for (const [i, card] of expected.entries()) {
      await expectCardImage(dialogImages(dialog).nth(i), card);
    }
    await expectFitsPhoneWidth(view);
    await view.screenshot({ path: "test-results/d049-m4-t4-ac8-grid.png" });

    // The list: one compact row per card, name and cost, no type, no image.
    await listToggle(dialog).click();
    await expect(listToggle(dialog)).toHaveAttribute("aria-pressed", "true");
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "false");
    await expect(listRows(dialog)).toHaveCount(expected.length);
    await expect(dialogImages(dialog)).toHaveCount(0);
    expect(await textsOf(listRows(dialog).getByTestId("card-name"))).toEqual(
      expected.map((card) => card.name),
    );
    expect(await shownGroupHeadings(dialog)).toEqual(
      expectedGroups(pool).map((group) => group.group),
    );
    for (const [i, card] of expected.entries()) {
      const row = listRows(dialog).nth(i);
      // The cost is shown with mana symbols (D-071, M10-T17-AC3): its
      // accessible name is the reading of manaCostLabel.
      if (card.manaCost !== null && card.manaCost !== "") {
        await expect(
          row.getByTestId("mana-cost"),
          `cost of ${card.name}`,
        ).toHaveAccessibleName(expectedManaCostLabel(card.manaCost));
      }
      if (card.typeLine !== null && card.typeLine !== "") {
        await expect(row, `type of ${card.name}`).not.toContainText(
          card.typeLine,
        );
      }
    }
    await expectFitsPhoneWidth(view);
    await view.screenshot({ path: "test-results/d049-m4-t4-ac8-list.png" });

    // And back to the images.
    await imagesToggle(dialog).click();
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "true");
    await expect(listToggle(dialog)).toHaveAttribute("aria-pressed", "false");
    await expect(listRows(dialog)).toHaveCount(0);
    await expectSortedGrid(dialog, pool);
    await expectFitsPhoneWidth(view);

    expect(spy.pools, "requests to /pools").toEqual([]);
    expect(spy.picks, "POST /picks").toEqual([]);
  });

  test("M4-T4-AC8: a picked card without a usable image shows as a text card", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_ac8_text",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    await pickSweeps(run, 2);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(pool).toHaveLength(4);
    const expected = sortedPool(pool);
    // The first card of the grid, so its lazy image is requested at once.
    const broken = firstOf(expected, "picked card");
    const brokenUrl = broken.imageUrl;
    if (brokenUrl === null) {
      throw new Error("fixture card without an image URL");
    }
    // A page route runs before the context routes: this image fails.
    await view.route(brokenUrl, (route) => route.abort("failed"));

    await openPick(view, run.draftId);
    await myCardsButton(view, 4).click();
    const dialog = dialogOf(view);
    await expect(dialog).toBeVisible();
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "true");

    // The broken card (every copy of it): no image, its name as text in
    // the same place. The other cards keep their images, in order.
    const others = expected.filter((card) => card.imageUrl !== brokenUrl);
    await expect(dialogImages(dialog)).toHaveCount(others.length);
    expect(await altsOf(dialogImages(dialog))).toEqual(
      others.map((card) => card.name),
    );
    await expect(
      dialog.getByText(broken.name, { exact: true }).first(),
    ).toBeVisible();
    await expectFitsPhoneWidth(view);
    await view.screenshot({
      path: "test-results/d049-m4-t4-ac8-text-card.png",
    });
  });

  // ---- M4-T4-AC9 ------------------------------------------------------------

  test("M4-T4-AC9: closing the picked cards (the X «Chiudi le mie carte» or Esc) goes back to the same view, card and selection, and sends no pick", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_ac9",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    await pickSweeps(run, 1);
    const spy = spyRequests(view, run.draftId);
    const current = await getPackViaApi(view, run.draftId);
    if (current.pack === null) {
      throw new Error("the seat has no pack");
    }
    const total = current.pack.cards.length;
    expect(total).toBe(8);

    // From the overview, select cards 2 and 3.
    await openPick(view, run.draftId);
    await expect(gridItems(view)).toHaveCount(total);
    const second = await gridName(view, 1);
    const third = await gridName(view, 2);
    await selectFromGrid(view, 1);
    await selectFromGrid(view, 2);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    const dialog = dialogOf(view);

    // The same overview: the same cards, 2 and 3 selected, no single frame.
    const expectSameOverview = async (): Promise<void> => {
      await expect(gridItems(view)).toHaveCount(total);
      await expect(frameOf(view)).toHaveCount(0);
      for (let i = 0; i < total; i += 1) {
        await expect(
          gridItems(view).nth(i),
          `data-selected of card ${i + 1}`,
        ).toHaveAttribute(
          "data-selected",
          i === 1 || i === 2 ? "true" : "false",
        );
      }
      expect(await gridName(view, 1)).toBe(second);
      expect(await gridName(view, 2)).toBe(third);
      await expect(selectedText(view, 2, 2)).toBeVisible();
      await expect(confirmButton(view)).toBeEnabled();
    };

    // Overview, the X «Chiudi le mie carte».
    await myCardsButton(view, 2).click();
    await expect(dialog).toBeVisible();
    await view.keyboard.press("ArrowRight");
    await view.keyboard.press("ArrowLeft");
    await closeButton(dialog).click();
    await expect(dialog).toBeHidden();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
    await expectSameOverview();

    // Overview, Esc.
    await myCardsButton(view, 2).click();
    await expect(dialog).toBeVisible();
    await view.keyboard.press("ArrowRight");
    await view.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
    await expectSameOverview();
    await view.screenshot({
      path: "test-results/d049-m4-t4-ac9-after-overview.png",
    });

    // The single view of card 3: a tap on the selected card opens it.
    await gridItems(view).nth(2).click();
    await expect(counter(view, 3, total)).toBeVisible();

    const expectSameCard = async (): Promise<void> => {
      await expect(frameImage(view)).toHaveCount(1);
      await expect(counter(view, 3, total)).toBeVisible();
      await expect(frameImage(view)).toHaveAttribute("alt", third);
      await expect(selectToggle(view)).toHaveAccessibleName("Deseleziona");
      await expect(selectedText(view, 2, 2)).toBeVisible();
      await expect(confirmButton(view)).toBeEnabled();
    };
    await expectSameCard();

    // Single view, the X «Chiudi le mie carte». The arrow keys while open do not move the card
    // behind.
    await myCardsButton(view, 2).click();
    await expect(dialog).toBeVisible();
    await view.keyboard.press("ArrowRight");
    await view.keyboard.press("ArrowRight");
    await view.keyboard.press("ArrowLeft");
    await view.keyboard.press("ArrowLeft");
    await view.keyboard.press("ArrowLeft");
    await closeButton(dialog).click();
    await expect(dialog).toBeHidden();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
    await expectSameCard();

    // Single view, Esc.
    await myCardsButton(view, 2).click();
    await expect(dialog).toBeVisible();
    await view.keyboard.press("ArrowRight");
    await view.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
    await expectSameCard();

    // The neighbours are still where they were: card 2 selected.
    await previousCard(view).click();
    await expect(counter(view, 2, total)).toBeVisible();
    await expect(frameImage(view)).toHaveAttribute("alt", second);
    await expect(selectToggle(view)).toHaveAccessibleName("Deseleziona");
    await nextCard(view).click();
    await expect(counter(view, 3, total)).toBeVisible();
    await view.screenshot({
      path: "test-results/d049-m4-t4-ac9-after-single.png",
    });

    // Nothing sent; the seat still has the same pick to make.
    expect(spy.picks, "POST /picks").toEqual([]);
    expect(spy.pools, "requests to /pools").toEqual([]);
    const after = await getPackViaApi(view, run.draftId);
    expect(after.pack === null ? null : after.seatPickNo).toBe(
      current.seatPickNo,
    );
  });
});

// ---- M4-T3-AC7 --------------------------------------------------------------

test.describe("D-049 picked cards on the table", () => {
  test("M4-T3-AC7: a player sees «Le mie carte (N)» on the table, N = cards taken, with a pack and while waiting; it opens the same view", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_t3ac7",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    const spy = spyRequests(view, run.draftId);
    // Seat 0 gets its packs from the last seat in round 1.
    const upstream = playerAt(run, run.players.length - 1);

    // A pack to pick, nothing taken yet.
    await openTable(view, run.draftId);
    let table = await getTableViaApi(view, run.draftId);
    expect(table.me?.info.cardsTaken).toBe(0);
    await expect(
      view.getByRole("link", { name: "Scegli le carte", exact: true }),
    ).toBeVisible();
    await expect(myCardsButton(view, 0)).toBeVisible();
    await myCardsButton(view, 0).click();
    const dialog = dialogOf(view);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(EMPTY_TEXT, { exact: true })).toBeVisible();
    await closeButton(dialog).click();
    await expect(dialog).toBeHidden();

    // Waiting: the seat picked, the upstream seat did not.
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    table = await getTableViaApi(view, run.draftId);
    expect(table.me?.info.packsInQueue).toBe(0);
    const taken = table.me?.info.cardsTaken ?? -1;
    expect(taken).toBe(1);
    // Waiting (D-063): no «Scegli le carte» and the own seat unlit.
    await expect(
      view.getByRole("link", { name: "Scegli le carte", exact: true }),
    ).toHaveCount(0);
    await expect(
      view.locator(`[aria-label="Tavolo"] [data-seat="${viewer.seatNo}"]`),
    ).toHaveAttribute("data-lit", "false");
    await expect(myCardsButton(view, taken)).toBeVisible();
    await myCardsButton(view, taken).click();
    await expect(dialog).toBeVisible();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}`);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(pool).toHaveLength(taken);
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "true");
    await expectSortedGrid(dialog, pool);
    await expectCardImage(
      dialogImages(dialog).first(),
      firstOf(sortedPool(pool), "card"),
    );
    await expectFitsPhoneWidth(view);
    await view.screenshot({ path: "test-results/d049-m4-t3-ac7-waiting.png" });
    await view.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // A pack again: the button stays, with the same count.
    await pickViaApi(upstream.page, run.draftId);
    await returnToForeground(view);
    await expect(
      view.getByRole("link", { name: "Scegli le carte", exact: true }),
    ).toBeVisible();
    table = await getTableViaApi(view, run.draftId);
    expect(table.me?.info.cardsTaken).toBe(1);
    await expect(myCardsButton(view, 1)).toBeVisible();
    await myCardsButton(view, 1).click();
    await expect(dialog).toBeVisible();
    await expectSortedGrid(dialog, pool);
    await closeButton(dialog).click();
    await expect(dialog).toBeHidden();
    await expectFitsPhoneWidth(view);

    expect(spy.pool.length, "GET /pool requests").toBeGreaterThan(0);
    expect(spy.pools, "requests to /pools").toEqual([]);
  });

  test("M4-T3-AC7: a member who does not play has no «Le mie carte» on the table", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d049_t3ac7_np",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
      adminPlays: false,
    });
    await pickSweeps(run, 1);
    const admin = run.admin.page;
    const spy = spyRequests(admin, run.draftId);

    await openTable(admin, run.draftId);
    await expect(
      admin.getByText(/^Non giochi in questo draft\.?$/),
    ).toBeVisible();
    await expect(anyMyCardsButton(admin)).toHaveCount(0);
    await expect(dialogOf(admin)).toHaveCount(0);
    expect(spy.pool, "GET /pool").toEqual([]);

    // A player of the same draft has it.
    const player = playerAt(run, 0).page;
    await openTable(player, run.draftId);
    const table = await getTableViaApi(player, run.draftId);
    await expect(
      myCardsButton(player, table.me?.info.cardsTaken ?? -1),
    ).toBeVisible();
  });

  test("M4-T3-AC7: at the end of the draft the button is gone and «Le tue carte» stays", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "d049_t3ac7_done",
    });
    const view = playerAt(run, 0).page;
    await openTable(view, run.draftId);
    await expect(view.getByText(/^Il draft è finito\.?$/)).toBeVisible();
    await expect(
      view.getByRole("link", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
    await expect(anyMyCardsButton(view)).toHaveCount(0);
  });
});
