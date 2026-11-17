import type { Locator, Page, Request } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  pickViaApi,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for D-053 (M4-T4-AC10 to AC13) and D-054 (M4-T3-AC8),
// Playwright project "dev": the pick screen opens on the overview, the
// selected card has a purple outline with a white gap, «Conferma» stays at
// the bottom, and the oval table is anthracite with an orange planeswalker
// symbol. The drafts are seeded and played through the API (fixtures.ts).
// Card images of cards.scryfall.io are served by the local 488×680 image
// (routeCardImages): no request leaves localhost.
//
// UI contract (texts in Italian), pick screen /d/<id>/pick:
// - the overview grid: one <button data-selected="true|false"> per card of
//   the pack, in pack order, with the card <img> (alt = card name) and
//   aria-label «Nome» or «Nome, selezionata». The single view is
//   [data-testid="card-frame"]; it is not in the DOM in the overview;
// - the screen always opens on the overview with nothing selected, also for
//   the next pack and after a 409 (AC10);
// - a tap on an unselected grid card selects it and the overview stays; a
//   tap on a selected one opens it alone (D-061). In the single view
//   «Seleziona» (unselected card) and «Deseleziona» (selected card), no
//   aria-pressed, select or unselect the card and go straight back to the
//   overview (AC11); the X «Chiudi la carta» (D-073) goes back without a
//   change;
// - the selected grid button has a solid outline of at least 3px in the
//   colour of --color-primary, an outline-offset of 2 to 6px, and a white
//   box-shadow ring (rgb(255, 255, 255), spread at least the offset) that
//   fills the gap between card and outline. Unselected buttons have no
//   outline and no ring. Two selected neighbours keep their outlines apart
//   (AC12);
// - «Conferma» sits in [data-testid="confirm-bar"], at the bottom of the
//   screen in both views, never covered; the last grid row ends above the
//   bar; the single view fits 390×844 without scrolling (AC13).
//
// Table /d/<id> (D-054):
// - [data-testid="table-oval"] has the theme table gradient (D-097 replaces
//   the anthracite), every stop opaque;
// - [data-testid="table-symbol"] is the planeswalker symbol at the centre of
//   the oval, orange: its computed `color` (the SVG uses currentColor) or
//   its `fill` has a hue between 15° and 45° and a saturation of at least
//   50%;
// - the texts on the oval («Pacchetto r di R» and the direction arrow) have
//   a contrast of at least 4.5:1 with the oval background.

const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;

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

function picksResponse(page: Page, draftId: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      pathnameOf(response.url()) === `/api/drafts/${draftId}/picks`,
  );
}

function picksRequest(page: Page, draftId: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      pathnameOf(request.url()) === `/api/drafts/${draftId}/picks`,
  );
}

// ---- Locators ---------------------------------------------------------------

function button(page: Page, name: string | RegExp): Locator {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

const selectToggle = (page: Page) => button(page, /^(Seleziona|Deseleziona)$/);
const confirmButton = (page: Page) => button(page, "Conferma");
// The X «Chiudi la carta» of the single view (D-073, M10-T15-AC16).
const backToOverview = (page: Page) => button(page, "Chiudi la carta");

function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function frameImage(page: Page): Locator {
  return frameOf(page).locator("img");
}

function confirmBar(page: Page): Locator {
  return page.getByTestId("confirm-bar");
}

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

function gridItem(page: Page, index: number): Locator {
  return gridItems(page).nth(index);
}

function headerText(page: Page, round: number, pick: number): Locator {
  return page
    .getByText(new RegExp(`Pacchetto ${round}\\s*·\\s*Pick ${pick}(?!\\d)`))
    .first();
}

function selectedText(page: Page, k: number, n: number): Locator {
  return page.getByText(new RegExp(`Selezionate ${k} di ${n}(?!\\d)`)).first();
}

async function gridName(page: Page, index: number): Promise<string> {
  const alt = await gridItem(page, index).locator("img").getAttribute("alt");
  if (alt === null || alt === "") {
    throw new Error(`grid card ${index} without alt`);
  }
  return alt;
}

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(gridItems(page).first()).toBeVisible();
}

// The overview of `names` (in pack order), no single frame, the cards at
// `selected` selected and the others not, with their aria-labels.
async function expectOverview(
  page: Page,
  names: readonly string[],
  selected: readonly number[],
): Promise<void> {
  await expect(gridItems(page)).toHaveCount(names.length);
  await expect(frameOf(page)).toHaveCount(0);
  for (const [i, name] of names.entries()) {
    const isSelected = selected.includes(i);
    await expect(
      gridItem(page, i),
      `data-selected of card ${i + 1}`,
    ).toHaveAttribute("data-selected", isSelected ? "true" : "false");
    await expect(gridItem(page, i)).toHaveAttribute(
      "aria-label",
      isSelected ? `${name}, selezionata` : name,
    );
  }
}

// From the overview: one tap on an unselected card selects it; the overview
// stays (D-061).
async function selectFromGrid(page: Page, index: number): Promise<void> {
  await expect(gridItem(page, index)).toHaveAttribute("data-selected", "false");
  await gridItem(page, index).click();
  await expect(frameOf(page)).toHaveCount(0);
  await expect(gridItem(page, index)).toHaveAttribute("data-selected", "true");
}

// From the overview: a tap on the selected card `index` opens it alone.
async function openSelected(page: Page, index: number): Promise<void> {
  await expect(gridItem(page, index)).toHaveAttribute("data-selected", "true");
  await gridItem(page, index).click();
  await expect(frameImage(page)).toBeVisible();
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

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageStyle = { getPropertyValue(property: string): string };
type PageNode = { contains(other: unknown): boolean };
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

// --color-primary as the browser computes a colour: "rgb(r, g, b)".
async function primaryColour(page: Page): Promise<string> {
  return page.evaluate<string>(
    "(() => { const probe = document.createElement('div'); probe.style.color = 'var(--color-primary)'; document.body.appendChild(probe); const colour = getComputedStyle(probe).color; probe.remove(); return colour; })()",
  );
}

type Rgba = { r: number; g: number; b: number; a: number };

function parseColour(text: string): Rgba | null {
  const match =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
      text.trim(),
    );
  if (match === null) {
    return null;
  }
  const alphaText = match[4];
  let a = 1;
  if (alphaText !== undefined) {
    a = alphaText.endsWith("%")
      ? parseFloat(alphaText) / 100
      : parseFloat(alphaText);
  }
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a,
  };
}

function requireColour(text: string, what: string): Rgba {
  const colour = parseColour(text);
  if (colour === null) {
    throw new Error(`${what}: not an rgb colour: ${text}`);
  }
  return colour;
}

// Hue in degrees and saturation (HSL) in 0..1.
function hueAndSaturation(colour: Rgba): { hue: number; saturation: number } {
  const r = colour.r / 255;
  const g = colour.g / 255;
  const b = colour.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) {
    return { hue: 0, saturation: 0 };
  }
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue: number;
  if (max === r) {
    hue = 60 * (((g - b) / delta) % 6);
  } else if (max === g) {
    hue = 60 * ((b - r) / delta + 2);
  } else {
    hue = 60 * ((r - g) / delta + 4);
  }
  return { hue: hue < 0 ? hue + 360 : hue, saturation };
}

function isOrange(colour: Rgba | null): boolean {
  if (colour === null || colour.a === 0) {
    return false;
  }
  const { hue, saturation } = hueAndSaturation(colour);
  return hue >= 15 && hue <= 45 && saturation >= 0.5;
}

// WCAG 2 relative luminance and contrast ratio.
function luminance(colour: Rgba): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(colour.r) +
    0.7152 * channel(colour.g) +
    0.0722 * channel(colour.b)
  );
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

type Shadow = {
  colour: Rgba | null;
  inset: boolean;
  lengths: number[];
};

// Splits a computed box-shadow ("rgb(…) 0px 0px 0px 3px, …") into shadows.
function parseShadows(text: string): Shadow[] {
  if (text.trim() === "none" || text.trim() === "") {
    return [];
  }
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    }
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => {
    const colourMatch = /rgba?\([^)]*\)/.exec(part);
    const rest = colourMatch === null ? part : part.replace(colourMatch[0], "");
    return {
      colour: colourMatch === null ? null : parseColour(colourMatch[0]),
      inset: /\binset\b/.test(rest),
      lengths: [...rest.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1])),
    };
  });
}

function isWhite(colour: Rgba | null): boolean {
  return (
    colour !== null &&
    colour.r === 255 &&
    colour.g === 255 &&
    colour.b === 255 &&
    colour.a === 1
  );
}

// The widest spread of a white, centred, outer box-shadow (0 without one).
function whiteRingWidth(boxShadow: string): number {
  let widest = 0;
  for (const shadow of parseShadows(boxShadow)) {
    const [x = 0, y = 0, , spread = 0] = shadow.lengths;
    if (isWhite(shadow.colour) && !shadow.inset && x === 0 && y === 0) {
      widest = Math.max(widest, spread);
    }
  }
  return widest;
}

type Outline = {
  style: string;
  width: number;
  colour: string;
  offset: number;
  boxShadow: string;
};

async function outlineOf(locator: Locator): Promise<Outline> {
  const [style, width, colour, offset, boxShadow] = await Promise.all([
    computedStyle(locator, "outline-style"),
    computedStyle(locator, "outline-width"),
    computedStyle(locator, "outline-color"),
    computedStyle(locator, "outline-offset"),
    computedStyle(locator, "box-shadow"),
  ]);
  return {
    style,
    width: parseFloat(width),
    colour,
    offset: parseFloat(offset),
    boxShadow,
  };
}

// Nothing focused: a focus ring must not count as a selection outline.
async function blurActive(page: Page): Promise<void> {
  await page.evaluate(
    "(() => { const active = document.activeElement; if (active && active !== document.body && typeof active.blur === 'function') { active.blur(); } })()",
  );
}

// The box lies inside the 390×844 viewport.
function expectInViewport(box: Box, what: string): void {
  expect(box.x, `${what}: left`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${what}: top`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what}: right`).toBeLessThanOrEqual(PHONE_WIDTH);
  expect(box.y + box.height, `${what}: bottom`).toBeLessThanOrEqual(
    PHONE_HEIGHT,
  );
}

// The top element at the centre of the locator is the element or inside it.
async function isUncovered(locator: Locator): Promise<boolean> {
  const box = await boxOf(locator);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return locator.evaluate(
    (element, at) => {
      const view = globalThis as unknown as PageWindow;
      const top = view.document.elementFromPoint(at.x, at.y);
      return top !== null && (element as unknown as PageNode).contains(top);
    },
    { x, y },
  );
}

// In the viewport and on top, without scrolling.
async function expectOnScreen(locator: Locator, what: string): Promise<void> {
  await expect(locator, what).toBeVisible();
  expectInViewport(await boxOf(locator), what);
  expect(await isUncovered(locator), `${what}: not covered`).toBe(true);
}

// «Conferma» on screen, in the bottom quarter, not covered.
async function expectConfirmAtBottom(page: Page, where: string): Promise<void> {
  const confirm = confirmBar(page).getByRole("button", {
    name: "Conferma",
    exact: true,
  });
  await expectOnScreen(confirm, `«Conferma» ${where}`);
  const box = await boxOf(confirm);
  expect(
    box.y + box.height / 2,
    `«Conferma» ${where}: in the bottom quarter`,
  ).toBeGreaterThanOrEqual(0.75 * PHONE_HEIGHT);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, "page scrollWidth").toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// Scrolls the page and every scrollable ancestor of the grid to the top or
// to the bottom (instantly).
async function scrollGrid(page: Page, to: "top" | "bottom"): Promise<void> {
  await page.evaluate(
    `(() => {
      const bottom = ${to === "bottom" ? "true" : "false"};
      const targets = [document.scrollingElement];
      let node = document.querySelector("main button[data-selected]");
      while (node) {
        if (node.scrollHeight > node.clientHeight) targets.push(node);
        node = node.parentElement;
      }
      for (const target of targets) {
        if (!target) continue;
        if (target.scrollTo) {
          target.scrollTo({ top: bottom ? target.scrollHeight : 0, behavior: "instant" });
        } else {
          target.scrollTop = bottom ? target.scrollHeight : 0;
        }
      }
    })()`,
  );
}

// ---- M4-T4-AC10 -------------------------------------------------------------

test.describe("D-053 the pick screen opens on the overview", () => {
  test("M4-T4-AC10: the pick screen opens on the overview, all the cards in a grid and nothing selected, also for the next pack", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d053_ac10",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    // The upstream seat picks first: a second pack waits in the queue.
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const cards = await packCards(view, run.draftId);
    expect(cards).toHaveLength(5);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    const names = cards.map((card) => card.name);
    await expectOverview(view, names, []);
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();
    await view.screenshot({ path: "test-results/d053-m4-t4-ac10-open.png" });

    // Selected, and confirmed from the single view of another card: the
    // selected card opened, then the next one with the arrow.
    await selectFromGrid(view, 0);
    await openSelected(view, 0);
    await button(view, "Carta successiva").click();
    await expect(view.getByText(/^2 \/ 5$/)).toBeVisible();
    await expect(selectToggle(view)).toHaveAccessibleName("Seleziona");
    await expect(confirmButton(view)).toBeEnabled();
    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).click();
    await sent;

    // D-059 (M10-T9-AC25): the next pack opens with «Apri il prossimo
    // pacchetto». Then the overview again, nothing selected.
    const nextPack = button(view, "Apri il prossimo pacchetto");
    await expect(nextPack).toBeVisible();
    await nextPack.click();
    await expect(headerText(view, 1, 2)).toBeVisible();
    const next = await packCards(view, run.draftId);
    expect(next).toHaveLength(4);
    await expectOverview(
      view,
      next.map((card) => card.name),
      [],
    );
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();
    await view.screenshot({
      path: "test-results/d053-m4-t4-ac10-next-pack.png",
    });
  });

  test("M4-T4-AC10 M10-T9-AC30: after a 409 the next pack waits behind «Apri il prossimo pacchetto»; the tap shows its overview with nothing selected", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d053_ac10_409",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const player = playerAt(run, 0);
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);

    // The same player in two tabs; tab B confirms first.
    const tabA = player.page;
    const tabB = await tabA.context().newPage();
    await openPick(tabA, run.draftId);
    await openPick(tabB, run.draftId);
    await selectFromGrid(tabB, 0);
    const answeredB = picksResponse(tabB, run.draftId);
    await confirmButton(tabB).click();
    expect((await answeredB).status()).toBe(200);

    // Tab A: a card selected, the single view of another one open (the
    // selected card opened, then two arrows), confirm.
    await selectFromGrid(tabA, 0);
    await openSelected(tabA, 0);
    await button(tabA, "Carta successiva").click();
    await button(tabA, "Carta successiva").click();
    await expect(tabA.getByText(/^3 \/ 5$/)).toBeVisible();
    await expect(confirmButton(tabA)).toBeEnabled();
    const stale = picksResponse(tabA, run.draftId);
    await confirmButton(tabA).click();
    expect((await stale).status()).toBe(409);

    // D-076 (M10-T9-AC30): pick 2 is not open yet, so the reload shows its
    // button: no grid, no single view, no error.
    const nextPack = button(tabA, "Apri il prossimo pacchetto");
    await expect(nextPack).toBeVisible();
    await expect(
      tabA.getByText("Hai un altro pacchetto (1 in coda).", { exact: true }),
    ).toBeVisible();
    await expect(tabA.locator("main button[data-selected]")).toHaveCount(0);
    await expect(tabA.getByTestId("card-frame")).toHaveCount(0);
    await expect(tabA.getByRole("alert")).toHaveCount(0);
    await nextPack.click();

    // The reloaded pack: the overview, nothing selected.
    await expect(headerText(tabA, 1, 2)).toBeVisible();
    const next = await packCards(tabA, run.draftId);
    await expectOverview(
      tabA,
      next.map((card) => card.name),
      [],
    );
    await expect(selectedText(tabA, 0, 1)).toBeVisible();
    await expect(tabA.getByRole("alert")).toHaveCount(0);
  });
});

// ---- M4-T4-AC11 -------------------------------------------------------------

test.describe("D-053 back to the overview after a selection", () => {
  test("M4-T4-AC11: «Seleziona» goes straight back to the overview, and so does «Deseleziona», which removes the selection", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d053_ac11",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    const names = cards.map((card) => card.name);

    await openPick(view, run.draftId);
    await expectOverview(view, names, []);

    // The first card selected and opened; the arrow to the second card.
    const second = await gridName(view, 1);
    await selectFromGrid(view, 0);
    await openSelected(view, 0);
    await button(view, "Carta successiva").click();
    await expect(frameImage(view)).toHaveAttribute("alt", second);

    // «Seleziona» on the second card: at once the overview, card 2 selected.
    await expect(selectToggle(view)).toHaveAccessibleName("Seleziona");
    await expect(selectToggle(view)).not.toHaveAttribute("aria-pressed");
    await selectToggle(view).click();
    await expectOverview(view, names, [1]);
    await expect(selectedText(view, 1, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();
    await view.screenshot({
      path: "test-results/d053-m4-t4-ac11-selected.png",
    });

    // «Deseleziona» on the same card: back to the overview, nothing selected.
    await openSelected(view, 1);
    await expect(frameImage(view)).toHaveAttribute("alt", second);
    await expect(selectToggle(view)).toHaveAccessibleName("Deseleziona");
    await expect(selectToggle(view)).not.toHaveAttribute("aria-pressed");
    await expect(button(view, "Selezionata")).toHaveCount(0);
    await selectToggle(view).click();
    await expectOverview(view, names, []);
    await expect(selectedText(view, 0, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();
  });
});

// ---- M4-T4-AC12 -------------------------------------------------------------

test.describe("D-053 the selected card in the overview", () => {
  test("M4-T4-AC12: the selected card has a --color-primary outline with a white gap; unselected cards have none; two selected neighbours do not touch", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d053_ac12",
      players: 2,
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const cards = await packCards(view, run.draftId);
    expect(cards).toHaveLength(6);

    await openPick(view, run.draftId);
    const primary = requireColour(await primaryColour(view), "--color-primary");

    // Nothing selected: no outline, no ring.
    await blurActive(view);
    for (let i = 0; i < cards.length; i += 1) {
      const outline = await outlineOf(gridItem(view, i));
      expect(
        outline.style === "none" || outline.width === 0,
        `card ${i + 1} without selection has no outline (${outline.style} ${outline.width}px)`,
      ).toBe(true);
      expect(
        whiteRingWidth(outline.boxShadow),
        `card ${i + 1} has no white ring`,
      ).toBe(0);
    }

    // Two neighbours of the same row selected.
    await selectFromGrid(view, 0);
    await selectFromGrid(view, 1);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await blurActive(view);

    const outlines: Outline[] = [];
    for (const index of [0, 1]) {
      const item = gridItem(view, index);
      await expect(item).toHaveAttribute("data-selected", "true");
      const outline = await outlineOf(item);
      outlines.push(outline);
      const what = `selected card ${index + 1}`;
      expect(outline.style, `${what}: outline style`).toBe("solid");
      expect(outline.width, `${what}: outline width`).toBeGreaterThanOrEqual(3);
      const colour = requireColour(outline.colour, `${what}: outline colour`);
      expect(
        { r: colour.r, g: colour.g, b: colour.b, a: colour.a },
        `${what}: outline colour is --color-primary`,
      ).toEqual({ r: primary.r, g: primary.g, b: primary.b, a: 1 });
      expect(outline.offset, `${what}: outline offset`).toBeGreaterThanOrEqual(
        2,
      );
      expect(outline.offset, `${what}: outline offset`).toBeLessThanOrEqual(6);
      expect(
        whiteRingWidth(outline.boxShadow),
        `${what}: white ring (box-shadow ${outline.boxShadow}) fills the offset`,
      ).toBeGreaterThanOrEqual(outline.offset);
    }

    // The other cards: no outline, no ring.
    for (let i = 2; i < cards.length; i += 1) {
      await expect(gridItem(view, i)).toHaveAttribute("data-selected", "false");
      const outline = await outlineOf(gridItem(view, i));
      expect(
        outline.style === "none" || outline.width === 0,
        `unselected card ${i + 1} has no outline (${outline.style} ${outline.width}px)`,
      ).toBe(true);
      expect(
        whiteRingWidth(outline.boxShadow),
        `unselected card ${i + 1} has no white ring`,
      ).toBe(0);
    }

    // The outlines of the two neighbours do not touch.
    const left = await boxOf(gridItem(view, 0));
    const right = await boxOf(gridItem(view, 1));
    expect(Math.abs(left.y - right.y), "same row").toBeLessThan(1);
    const space = right.x - (left.x + left.width);
    const reach = outlines.reduce(
      (sum, outline) => sum + outline.offset + outline.width,
      0,
    );
    expect(space, "space between the two selected cards").toBeGreaterThan(
      reach,
    );
    await view.screenshot({
      path: "test-results/d053-m4-t4-ac12-selected.png",
    });
  });
});

// ---- M4-T4-AC13 -------------------------------------------------------------

test.describe("D-053 «Conferma» always at the bottom", () => {
  test("M4-T4-AC13: with a 16-card pack at 390×844 «Conferma» stays on screen and uncovered at the top and at the bottom of the grid and in the single view", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d053_ac13",
      players: 2,
      packsPerPlayer: 1,
      packSize: 16,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    expect(view.viewportSize()).toEqual({
      width: PHONE_WIDTH,
      height: PHONE_HEIGHT,
    });
    const cards = await packCards(view, run.draftId);
    expect(cards).toHaveLength(16);

    await openPick(view, run.draftId);
    await expect(gridItems(view)).toHaveCount(16);
    await expect(
      confirmBar(view).getByRole("button", { name: "Conferma", exact: true }),
    ).toHaveCount(1);

    // Top of the grid.
    await scrollGrid(view, "top");
    await expectConfirmAtBottom(view, "at the top of the grid");
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/d053-m4-t4-ac13-top.png" });

    // Bottom of the grid: the last row ends above the bar.
    await scrollGrid(view, "bottom");
    await expectConfirmAtBottom(view, "at the bottom of the grid");
    const last = gridItem(view, 15);
    await expect
      .poll(
        async () => {
          const item = await boxOf(last);
          const bar = await boxOf(confirmBar(view));
          return item.y + item.height - bar.y;
        },
        { message: "the last grid row ends above the confirm bar" },
      )
      .toBeLessThanOrEqual(0);
    expect(await isUncovered(last), "the last card is not covered").toBe(true);
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/d053-m4-t4-ac13-bottom.png" });

    // The single view of card 16, without scrolling: a tap selects it, a
    // second tap opens it (D-061).
    await selectFromGrid(view, 15);
    await openSelected(view, 15);
    await expect(view.getByText(/^16 \/ 16$/)).toBeVisible();
    await expect(selectToggle(view)).toHaveAccessibleName("Deseleziona");
    await expectOnScreen(
      selectToggle(view),
      "«Deseleziona» in the single view",
    );
    await expectOnScreen(
      backToOverview(view),
      "the X «Chiudi la carta» in the single view",
    );
    await expect(confirmButton(view)).toBeEnabled();
    await expectConfirmAtBottom(view, "in the single view");
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/d053-m4-t4-ac13-single.png" });

    // Card 15, unselected: «Seleziona» on screen too.
    await button(view, "Carta precedente").click();
    await expect(view.getByText(/^15 \/ 16$/)).toBeVisible();
    await expect(selectToggle(view)).toHaveAccessibleName("Seleziona");
    await expectOnScreen(selectToggle(view), "«Seleziona» in the single view");
    await expectConfirmAtBottom(view, "in the single view of card 15");

    // Selected from there: «Conferma» enabled and still at the bottom.
    await selectToggle(view).click();
    await expect(frameOf(view)).toHaveCount(0);
    await expect(gridItem(view, 14)).toHaveAttribute("data-selected", "true");
    await expect(confirmButton(view)).toBeEnabled();
    await expectConfirmAtBottom(view, "after the selection");
  });
});

// ---- M4-T3-AC8 --------------------------------------------------------------

test.describe("D-054 the table (colours of D-097)", () => {
  test("M4-T3-AC8: the oval table has the theme gradient with an orange planeswalker symbol at the centre; its texts have a contrast of at least 4.5:1", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "d054_t3ac8",
      players: 2,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    await view.goto(`/d/${run.draftId}`);
    const table = view.locator('[aria-label="Tavolo"]');
    await expect(table).toBeVisible();
    const oval = view.getByTestId("table-oval");
    await expect(oval).toBeVisible();

    // D-097 (M10-T39) replaces the anthracite: the oval is the theme's
    // table gradient (wood in «Chiaro», the default of the tests). Every
    // stop of the gradient is an opaque colour the texts must stand on.
    const image = await computedStyle(oval, "background-image");
    expect(image, "oval background-image").toMatch(/gradient\(/);
    const stops = (image.match(/rgba?\([^)]*\)/g) ?? []).map((stop) =>
      requireColour(stop, "oval gradient stop"),
    );
    expect(stops.length, "oval gradient stops").toBeGreaterThanOrEqual(2);
    for (const stop of stops) {
      expect(stop.a, "oval gradient stop is opaque").toBe(1);
    }

    // The planeswalker symbol, orange, at the centre of the oval.
    const symbol = view.getByTestId("table-symbol");
    await expect(symbol).toBeVisible();
    const ovalBox = await boxOf(oval);
    const symbolBox = await boxOf(symbol);
    const dx =
      symbolBox.x + symbolBox.width / 2 - (ovalBox.x + ovalBox.width / 2);
    const dy =
      symbolBox.y + symbolBox.height / 2 - (ovalBox.y + ovalBox.height / 2);
    expect(Math.abs(dx), "symbol centre, horizontally").toBeLessThanOrEqual(
      0.1 * ovalBox.width,
    );
    expect(Math.abs(dy), "symbol centre, vertically").toBeLessThanOrEqual(
      0.1 * ovalBox.height,
    );
    const symbolColour = await computedStyle(symbol, "color");
    const symbolFill = await computedStyle(symbol, "fill");
    expect(
      isOrange(parseColour(symbolColour)) || isOrange(parseColour(symbolFill)),
      `symbol colour ${symbolColour} / fill ${symbolFill} is orange`,
    ).toBe(true);

    // The texts on the oval stay readable.
    const texts = [
      table.getByText(/^Pacchetto \d+ di \d+$/),
      table.getByText(/^[↻↺]$/),
    ];
    for (const text of texts) {
      await expect(text).toBeVisible();
      const colour = requireColour(
        await computedStyle(text, "color"),
        "table text colour",
      );
      for (const stop of stops) {
        expect(
          contrast(colour, stop),
          `contrast of «${await text.textContent()}» on ${JSON.stringify(stop)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
    await view.screenshot({ path: "test-results/d054-m4-t3-ac8-table.png" });
  });
});
