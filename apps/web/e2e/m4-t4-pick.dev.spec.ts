import type { Locator, Page, Request } from "@playwright/test";
import {
  CARD_IMAGE_HEIGHT,
  CARD_IMAGE_WIDTH,
  expect,
  getPackViaApi,
  pickViaApi,
  returnToForeground,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M4-T4, Playwright project "dev": the pick screen
// (requirements: Interfaccia > Schermata del pick; design: Import del cubo >
// Immagini, API dell'app; A-011, A-021, D-021, D-023, D-024, D-040, D-041).
// The drafts are seeded and played through the API (fixtures.ts). The card
// images of cards.scryfall.io are served by a local 488×680 image
// (routeCardImages): no request leaves localhost.
//
// UI contract (texts in Italian), page /d/<id>/pick for a player:
// - a header with «Pacchetto r · Pick p» (p counts decisions, A-011) and
//   «Selezionate k di n» (n = picks_per_pass);
// - single view (the default): exactly one card <img> (alt = card name)
//   inside [data-testid="card-frame"], buttons «Carta precedente» and
//   «Carta successiva», a counter «i / N». A horizontal swipe on the frame
//   (more than 50 px) changes card: to the left the next one, to the right
//   the previous one. The swipe is a real touch (touch and pointer events);
//   the frame must leave horizontal moves to the app (touch-action: pan-y
//   or none);
// - a button «Vista d'insieme» shows a grid with every card image of the
//   pack; «Una carta alla volta» goes back. Tapping a card of the grid opens
//   it in the single view;
// - a toggle button «Seleziona» / «Selezionata» with aria-pressed. With n
//   cards selected the toggle of an unselected card is disabled;
// - «Conferma» is enabled only with exactly n cards selected. It sends
//   POST /picks {seatPickNo, cardIdxs}. After it the screen shows the next
//   pack (new pick number, nothing selected) or «In attesa del prossimo
//   pacchetto»;
// - a 409 answer reloads the pack silently: no role="alert";
// - the page reloads the pack when it returns to the foreground (D-041);
// - images only from cards.scryfall.io (imageUrl of the API), object-fit:
//   contain, frame with the 488×680 proportions, nothing drawn over the
//   image, no filter and no opacity below 1 (design: Immagini, D-024).

const IMAGE_HOST = "cards.scryfall.io";
const CARD_RATIO = CARD_IMAGE_WIDTH / CARD_IMAGE_HEIGHT;
const RATIO_TOLERANCE = 0.03;
const SWIPE_PX = 150;
const WAITING_TEXT = "In attesa del prossimo pacchetto";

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

// The upstream seat of seat 0 in round 1 (packs pass to seat + 1).
function upstreamOfFirst(run: RunningDraft): SeededPlayer {
  return playerAt(run, run.players.length - 1);
}

async function packCards(page: Page, draftId: string): Promise<PackCardView[]> {
  const body = await getPackViaApi(page, draftId);
  if (body.pack === null) {
    throw new Error("the seat has no pack");
  }
  return body.pack.cards;
}

function nameAt(names: readonly string[], index: number): string {
  const name = names[index];
  if (name === undefined) {
    throw new Error(`no card name at ${index}`);
  }
  return name;
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

// ---- Locators ---------------------------------------------------------------

function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function frameImage(page: Page): Locator {
  return frameOf(page).locator("img");
}

function visibleCardImages(page: Page): Locator {
  return page.locator("main img").filter({ visible: true });
}

function headerText(page: Page, round: number, pick: number): Locator {
  return page
    .getByText(new RegExp(`Pacchetto ${round}\\s*·\\s*Pick ${pick}(?!\\d)`))
    .first();
}

function selectedText(page: Page, k: number, n: number): Locator {
  return page.getByText(new RegExp(`Selezionate ${k} di ${n}(?!\\d)`)).first();
}

function counter(page: Page, i: number, total: number): Locator {
  return page.getByText(new RegExp(`^${i} / ${total}$`));
}

function button(page: Page, name: string | RegExp): Locator {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

const nextButton = (page: Page) => button(page, "Carta successiva");
const previousButton = (page: Page) => button(page, "Carta precedente");
const overviewButton = (page: Page) => button(page, /^Vista d.insieme$/);
const singleButton = (page: Page) => button(page, "Una carta alla volta");
const selectToggle = (page: Page) => button(page, /^Seleziona(ta)?$/);
const confirmButton = (page: Page) => button(page, "Conferma");

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(frameImage(page)).toBeVisible();
}

async function currentName(page: Page): Promise<string> {
  await expect(frameImage(page)).toHaveCount(1);
  const alt = await frameImage(page).getAttribute("alt");
  if (alt === null || alt === "") {
    throw new Error("card image without alt");
  }
  return alt;
}

function picksRequest(page: Page, draftId: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      pathnameOf(request.url()) === `/api/drafts/${draftId}/picks`,
  );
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
type PageElement = {
  parentElement: PageElement | null;
  tagName: string;
  clientWidth: number;
};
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

// Width of the content box of <main>.
async function contentWidth(page: Page): Promise<number> {
  return page
    .locator("main")
    .first()
    .evaluate((element) => {
      const style = (globalThis as unknown as PageWindow).getComputedStyle(
        element,
      );
      return (
        (element as unknown as PageElement).clientWidth -
        parseFloat(style.getPropertyValue("padding-left")) -
        parseFloat(style.getPropertyValue("padding-right"))
      );
    });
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
  // Centred, so a sticky bar at the edge of the screen does not count.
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

// A real touch swipe (Chrome DevTools Protocol): touch and pointer events.
// dx < 0 moves the finger to the left.
async function swipe(page: Page, target: Locator, dx: number): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await boxOf(target);
  const y = box.y + box.height / 2;
  const startX = box.x + box.width / 2 - dx / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: startX, y }],
    });
    const steps = 8;
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: startX + (dx * step) / steps, y }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M4-T4 single card view", () => {
  test("M4-T4-AC1: the cards scroll one at a time, full width, with arrows and with swipes", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac1",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    const total = cards.length;
    expect(total).toBe(5);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(counter(view, 1, total)).toBeVisible();
    await expect(visibleCardImages(view)).toHaveCount(1);

    // Full screen: the drawn image takes at least 90% of the content width.
    const painted = paintedRect(await boxOf(frameImage(view)));
    expect(painted.width).toBeGreaterThanOrEqual(
      0.9 * (await contentWidth(view)),
    );
    await view.screenshot({
      path: "test-results/m4-t4-ac1-single.png",
      fullPage: true,
    });

    // The arrows go through every card of the pack, one at a time.
    const seen = [await currentName(view)];
    for (let i = 2; i <= total; i += 1) {
      await nextButton(view).click();
      await expect(counter(view, i, total)).toBeVisible();
      await expect(visibleCardImages(view)).toHaveCount(1);
      seen.push(await currentName(view));
    }
    expect(sorted(seen)).toEqual(sorted(cards.map((card) => card.name)));
    await previousButton(view).click();
    await expect(counter(view, total - 1, total)).toBeVisible();
    await expect(frameImage(view)).toHaveAttribute(
      "alt",
      nameAt(seen, total - 2),
    );

    // Swipe left: next card. Swipe right: previous card.
    await swipe(view, frameOf(view), -SWIPE_PX);
    await expect(counter(view, total, total)).toBeVisible();
    await expect(frameImage(view)).toHaveAttribute(
      "alt",
      nameAt(seen, total - 1),
    );
    await swipe(view, frameOf(view), SWIPE_PX);
    await expect(counter(view, total - 1, total)).toBeVisible();
    await swipe(view, frameOf(view), SWIPE_PX);
    await expect(counter(view, total - 2, total)).toBeVisible();
    await expect(frameImage(view)).toHaveAttribute(
      "alt",
      nameAt(seen, total - 3),
    );
    await expect(visibleCardImages(view)).toHaveCount(1);
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M4-T4 overview", () => {
  test("M4-T4-AC2: a button switches to the overview of the pack and back", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac2",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    const total = cards.length;

    await openPick(view, run.draftId);
    await expect(visibleCardImages(view)).toHaveCount(1);

    // Overview: every card of the pack at once.
    await overviewButton(view).click();
    await expect(visibleCardImages(view)).toHaveCount(total);
    const alts = await visibleCardImages(view).evaluateAll((images) =>
      images.map((image) => image.getAttribute("alt") ?? ""),
    );
    expect(sorted(alts)).toEqual(sorted(cards.map((card) => card.name)));
    await expect(singleButton(view)).toBeVisible();
    await view.screenshot({
      path: "test-results/m4-t4-ac2-overview.png",
      fullPage: true,
    });

    // Back to one card at a time.
    await singleButton(view).click();
    await expect(visibleCardImages(view)).toHaveCount(1);
    await expect(frameImage(view)).toBeVisible();
    await expect(overviewButton(view)).toBeVisible();

    // Tapping the third card of the overview opens it alone.
    await overviewButton(view).click();
    await expect(visibleCardImages(view)).toHaveCount(total);
    const third = visibleCardImages(view).nth(2);
    const thirdName = await third.getAttribute("alt");
    if (thirdName === null) {
      throw new Error("card image without alt");
    }
    await third.click();
    await expect(visibleCardImages(view)).toHaveCount(1);
    await expect(frameImage(view)).toHaveAttribute("alt", thirdName);
    await expect(counter(view, 3, total)).toBeVisible();
    await view.screenshot({
      path: "test-results/m4-t4-ac2-opened-from-overview.png",
      fullPage: true,
    });
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M4-T4 selection", () => {
  test("M4-T4-AC3: with pick 2 exactly 2 cards are selected before the confirm; the confirm is disabled otherwise", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac3",
      players: 2,
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    expect(cards).toHaveLength(6);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await expect(counter(view, 1, 6)).toBeVisible();

    // 0 selected: confirm disabled.
    await expect(selectedText(view, 0, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();
    await expect(selectToggle(view)).toHaveAccessibleName("Seleziona");
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "false");

    // 1 selected: still disabled.
    const first = await currentName(view);
    await selectToggle(view).click();
    await expect(selectToggle(view)).toHaveAccessibleName("Selezionata");
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "true");
    await expect(selectedText(view, 1, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();

    // 2 selected: enabled.
    await nextButton(view).click();
    await expect(counter(view, 2, 6)).toBeVisible();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "false");
    await selectToggle(view).click();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "true");
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    // A third card cannot be selected.
    await nextButton(view).click();
    await expect(counter(view, 3, 6)).toBeVisible();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "false");
    await expect(selectToggle(view)).toBeDisabled();
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await view.screenshot({
      path: "test-results/m4-t4-ac3-two-selected.png",
      fullPage: true,
    });

    // Unselecting the second card disables the confirm again.
    await previousButton(view).click();
    await expect(counter(view, 2, 6)).toBeVisible();
    await selectToggle(view).click();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "false");
    await expect(selectedText(view, 1, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();

    // The third card instead: 2 selected, the confirm sends both.
    await nextButton(view).click();
    await expect(counter(view, 3, 6)).toBeVisible();
    await expect(selectToggle(view)).toBeEnabled();
    const third = await currentName(view);
    await selectToggle(view).click();
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).click();
    const body = (await sent).postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body.seatPickNo).toBe(1);
    expect(body.cardIdxs).toHaveLength(2);
    const nameOf = new Map(cards.map((card) => [card.cardIdx, card.name]));
    expect(sorted(body.cardIdxs.map((idx) => nameOf.get(idx) ?? "?"))).toEqual(
      sorted([first, third]),
    );
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M4-T4 after the confirm", () => {
  test("M4-T4-AC4: after the confirm the next pack in the queue appears, with the new pick number and no selection", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac4_next",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    // The upstream seat picks first: two packs wait for the viewer.
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await expect(counter(view, 1, 5)).toBeVisible();
    await selectToggle(view).click();
    await expect(selectedText(view, 1, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).click();
    await sent;

    // The next pack: pick 2, 4 cards, nothing selected.
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(counter(view, 1, 4)).toBeVisible();
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "false");
    await expect(confirmButton(view)).toBeDisabled();
    await expect(view.getByText(WAITING_TEXT)).toHaveCount(0);
    const next = await packCards(view, run.draftId);
    expect(next).toHaveLength(4);
    expect(next.map((card) => card.name)).toContain(await currentName(view));
    await view.screenshot({
      path: "test-results/m4-t4-ac4-next-pack.png",
      fullPage: true,
    });
  });

  test("M4-T4-AC4: after the confirm with an empty queue the screen waits, and shows the next pack back in the foreground", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac4_wait",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await selectToggle(view).click();
    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).click();
    await sent;

    // Nothing in the queue: the waiting state, no card.
    await expect(view.getByText(WAITING_TEXT)).toBeVisible();
    await expect(visibleCardImages(view)).toHaveCount(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
    await view.screenshot({
      path: "test-results/m4-t4-ac4-waiting.png",
      fullPage: true,
    });

    // The upstream seat picks; the page shows the pack when it comes back.
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    await returnToForeground(view);
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(counter(view, 1, 4)).toBeVisible();
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(frameImage(view)).toBeVisible();
    await expect(view.getByText(WAITING_TEXT)).toHaveCount(0);
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M4-T4 stale pick", () => {
  test("M4-T4-AC5: a 409 answer reloads the pack without showing an error", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac5",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const player = playerAt(run, 0);
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);

    // The same player has the pick open in two tabs.
    const tabA = player.page;
    const tabB = await tabA.context().newPage();
    await openPick(tabA, run.draftId);
    await openPick(tabB, run.draftId);
    await expect(headerText(tabA, 1, 1)).toBeVisible();
    await expect(headerText(tabB, 1, 1)).toBeVisible();

    // Tab B confirms first.
    await selectToggle(tabB).click();
    const sentB = tabB.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(tabB).click();
    expect((await sentB).status()).toBe(200);
    await expect(headerText(tabB, 1, 2)).toBeVisible();

    // Tab A still shows pick 1 and confirms: 409, then a silent reload.
    await expect(headerText(tabA, 1, 1)).toBeVisible();
    await selectToggle(tabA).click();
    await expect(selectedText(tabA, 1, 1)).toBeVisible();
    const stale = tabA.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    const reloaded = tabA.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/pack`,
    );
    await confirmButton(tabA).click();
    expect((await stale).status()).toBe(409);
    expect((await reloaded).status()).toBe(200);

    await expect(headerText(tabA, 1, 2)).toBeVisible();
    await expect(counter(tabA, 1, 4)).toBeVisible();
    await expect(selectedText(tabA, 0, 1)).toBeVisible();
    await expect(selectToggle(tabA)).toHaveAttribute("aria-pressed", "false");
    await expect(tabA.getByRole("alert")).toHaveCount(0);
    await expect(tabA.getByText(/errore/i)).toHaveCount(0);
    await tabA.screenshot({
      path: "test-results/m4-t4-ac5-after-409.png",
      fullPage: true,
    });
  });
});

// ---- AC6 ------------------------------------------------------------------

async function expectCardImage(
  image: Locator,
  urls: ReadonlySet<string>,
): Promise<void> {
  const src = await image.getAttribute("src");
  expect(src === null ? "" : new URL(src).hostname).toBe(IMAGE_HOST);
  expect(urls.has(src ?? ""), `src ${src} comes from the API`).toBe(true);
  await expectNoFilterOrFade(image);
  await expectNothingOver(image);
}

test.describe("M4-T4 card images", () => {
  test("M4-T4-AC6: images come only from cards.scryfall.io, without crops or overlaps", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t4_ac6",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    const urls = new Set(
      cards.flatMap((card) =>
        [card.imageUrl, card.backImageUrl].filter(
          (url): url is string => url !== null,
        ),
      ),
    );
    const imageRequests: string[] = [];
    view.on("request", (request) => {
      if (request.resourceType() === "image") {
        imageRequests.push(request.url());
      }
    });

    await openPick(view, run.draftId);
    const image = frameImage(view);

    // The frame keeps the 488×680 proportions; the image is contained.
    const frameBox = await boxOf(frameOf(view));
    expect(
      Math.abs(frameBox.width / frameBox.height / CARD_RATIO - 1),
    ).toBeLessThanOrEqual(RATIO_TOLERANCE);
    expect(await computedStyle(image, "object-fit")).toBe("contain");

    // The whole card is on screen: nothing cut.
    await image.scrollIntoViewIfNeeded();
    const painted = paintedRect(await boxOf(image));
    const viewport = view.viewportSize();
    if (viewport === null) {
      throw new Error("no viewport");
    }
    expect(painted.x).toBeGreaterThanOrEqual(0);
    expect(painted.y).toBeGreaterThanOrEqual(0);
    expect(painted.x + painted.width).toBeLessThanOrEqual(viewport.width);
    expect(painted.y + painted.height).toBeLessThanOrEqual(viewport.height);

    await expectCardImage(image, urls);
    await view.screenshot({ path: "test-results/m4-t4-ac6-single.png" });

    // Selected: the outline goes around the card, never over it.
    await selectToggle(view).click();
    await expect(selectToggle(view)).toHaveAttribute("aria-pressed", "true");
    await expectCardImage(image, urls);
    await view.screenshot({
      path: "test-results/m4-t4-ac6-single-selected.png",
    });

    // The overview: every image keeps its proportions, nothing over it.
    await overviewButton(view).click();
    const grid = visibleCardImages(view);
    await expect(grid).toHaveCount(cards.length);
    for (let i = 0; i < cards.length; i += 1) {
      const item = grid.nth(i);
      const box = await boxOf(item);
      const fit = await computedStyle(item, "object-fit");
      if (fit !== "contain") {
        expect(
          Math.abs(box.width / box.height / CARD_RATIO - 1),
          `grid image ${i} proportions`,
        ).toBeLessThanOrEqual(RATIO_TOLERANCE);
      }
      await expectCardImage(item, urls);
    }
    await view.screenshot({
      path: "test-results/m4-t4-ac6-overview.png",
      fullPage: true,
    });

    // Every image the page loaded came from cards.scryfall.io.
    expect(imageRequests.length).toBeGreaterThan(0);
    for (const url of imageRequests) {
      expect(new URL(url).hostname, url).toBe(IMAGE_HOST);
    }
    const sources = await view
      .locator("img")
      .evaluateAll((images) =>
        images.map(
          (element) =>
            (element as unknown as { currentSrc: string }).currentSrc,
        ),
      );
    for (const source of sources) {
      expect(new URL(source).hostname, source).toBe(IMAGE_HOST);
    }
  });
});
