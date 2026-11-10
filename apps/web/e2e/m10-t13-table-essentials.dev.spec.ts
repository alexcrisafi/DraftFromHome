import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  displayNameOf,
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

// Acceptance tests for M10-T13, Playwright project "dev": a leaner table
// (D-063, A-063; they change M4-T3-AC4, A-011, A-017, M10-T10-AC4 and AC5;
// D-054). The drafts are seeded and played through the API (fixtures.ts):
// no request leaves localhost. Some tests rewrite GET /table (queues, `now`,
// arrival times) or GET /players (display names) in the browser, as
// m10-t10-seat-wait does.
//
// UI contract (texts in Italian), draft page /d/<id>:
// - A seat is an element [data-seat="<seatNo>"][data-lit="true|false"]
//   inside the element with aria-label «Tavolo». With D-089 (M10-T31) every
//   seat is a <button> with only the avatar: no name box, no «(tu)», no
//   detail under the table; a tap opens an aria-hidden bubble
//   [data-seat-bubble="<seatNo>"]. M10-T13-AC6–AC9 are struck by D-089: see
//   m10-t31-seat-bubble.
// - Accessible name of a seat: «Marco, di turno da 3 h, 2 pacchetti in
//   coda», «Marco, di turno: pacchetto appena arrivato, 1 pacchetto in
//   coda», «Marco, ha scelto»; the own seat «Crispy (tu), …».
// - Pack stack: [data-packs-of="<seatNo>"], aria-hidden, next to its seat
//   towards the centre of the table, with one [data-pack-back] per queued
//   pack (the head pack included), at most 3, and the text «+N» (N = packs
//   − 3) beyond 3. Nothing is drawn with an empty queue.
// - Players only: one <p> under the table with exactly «Pick p di P» from
//   me.info of GET /table (decisions with pick 2, A-011; «Pick M di M» at
//   the barrier and at the end, A-017). D-075 (M10-T19-AC1) took «Pacchetto
//   r di R ·» out of the line: the pack is only in the table centre.
// - Gone: «Carte in mano», «Direzione», «verso <nome>», «Carte prese», «In
//   attesa di un pacchetto», and with D-089 «Pacchetti in coda» everywhere.
//   «Le mie carte (N)» stays (M4-T3-AC7).

const PHONE_WIDTH = 390;
const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const MIN_CONTRAST = 4.5;

// 9 Nov 2026, 17:32 in Rome (CET, UTC+1).
const SERVER_NOW = Date.UTC(2026, 10, 9, 16, 32, 0);

test.use({ timezoneId: "Europe/Rome" });

const INFO_LINE = /^Pick \d+ di \d+$/;
const FORBIDDEN_TEXTS: readonly RegExp[] = [
  /Carte in mano/,
  /Direzione/,
  /\bverso\b/,
  /Carte prese/,
  /In attesa di un pacchetto/,
];

// ---- Locators ---------------------------------------------------------------

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatsOf(page: Page): Locator {
  return tableOf(page).locator("[data-seat]");
}

function seatOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-seat="${seatNo}"]`);
}

function stackOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-packs-of="${seatNo}"]`);
}

function backsOf(stack: Locator): Locator {
  return stack.locator("[data-pack-back]");
}

function extraOf(stack: Locator): Locator {
  return stack.getByText(/^\+\d+$/);
}

function infoLineOf(page: Page): Locator {
  return page.getByText(INFO_LINE);
}

function pickLinkOf(page: Page): Locator {
  return page.getByRole("link", { name: "Scegli le carte", exact: true });
}

function myCardsButton(page: Page, count: number): Locator {
  return page.getByRole("button", {
    name: `Le mie carte (${count})`,
    exact: true,
  });
}

// ---- Helpers ----------------------------------------------------------------

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function nameOf(player: SeededPlayer): string {
  return displayNameOf(player.name);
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
  // The names come with the player list, after the table: wait for it too,
  // so a slow (rewritten) list under load does not leave «Sedia N».
  const players = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/drafts/${draftId}/players`,
  );
  await page.goto(`/d/${draftId}`);
  await players;
  await expect(seatsOf(page).first()).toBeVisible();
}

async function expectNoForbiddenTexts(page: Page): Promise<void> {
  for (const text of FORBIDDEN_TEXTS) {
    await expect(page.getByText(text), String(text)).toHaveCount(0);
  }
}

async function tagNameOf(locator: Locator): Promise<string> {
  return locator.evaluate(
    (element) => (element as { tagName: string }).tagName,
  );
}

// ---- Rewriting GET /table and GET /players ---------------------------------

type TableEdit = {
  // Packs in the queue by seat; the seat is lit with a queue.
  queues?: Map<number, number>;
  // Fixed server time; lit seats get their head pack `ages` ms old.
  now?: number;
  ages?: Map<number, number>;
};

const DEFAULT_AGE_MS = 4 * HOUR_MS;

async function rewriteTable(page: Page, edit: TableEdit): Promise<void> {
  await page.route("**/api/drafts/*/table", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as TableBody;
    const now = edit.now ?? body.now;
    const seats = body.seats.map((original) => {
      let seat = original;
      const queue = edit.queues?.get(seat.seatNo);
      if (queue !== undefined) {
        seat = {
          ...seat,
          queueLength: queue,
          lit: queue > 0,
          headArrivedAt:
            queue > 0 ? (seat.headArrivedAt ?? now - 5 * MINUTE_MS) : null,
        };
      }
      if (edit.now !== undefined && seat.lit) {
        const age = edit.ages?.get(seat.seatNo) ?? DEFAULT_AGE_MS;
        seat = { ...seat, headArrivedAt: now - age };
      }
      return seat;
    });
    let me = body.me;
    const myQueue = me === null ? undefined : edit.queues?.get(me.seatNo);
    if (me !== null && myQueue !== undefined) {
      me = { ...me, info: { ...me.info, packsInQueue: myQueue } };
    }
    await route.fulfill({ response, json: { ...body, now, seats, me } });
  });
}

// ---- Geometry and colour ----------------------------------------------------

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element without a box");
  }
  return box;
}

function centreOf(box: Box): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function distance(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type RectLike = {
  left: number;
  top: number;
  width: number;
  height: number;
};
type ElementLike = {
  getBoundingClientRect(): RectLike;
  querySelectorAll(selector: string): ArrayLike<ElementLike>;
  parentElement: ElementLike | null;
  hasAttribute(name: string): boolean;
  scrollWidth: number;
  clientWidth: number;
};
type RangeLike = {
  selectNodeContents(node: unknown): void;
  getBoundingClientRect(): RectLike;
};
type PageGlobals = {
  getComputedStyle(target: unknown): {
    getPropertyValue(property: string): string;
  };
  document: {
    createRange(): RangeLike;
    elementsFromPoint(x: number, y: number): ElementLike[];
  };
};

// The box of the stack and of everything drawn inside it.
async function paintedBoxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const root = element as unknown as ElementLike;
    const rects = [root, ...Array.from(root.querySelectorAll("*"))]
      .map((item) => item.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const left = Math.min(...rects.map((rect) => rect.left));
    const top = Math.min(...rects.map((rect) => rect.top));
    const right = Math.max(...rects.map((rect) => rect.left + rect.width));
    const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
    return { x: left, y: top, width: right - left, height: bottom - top };
  });
}

type Rgba = { r: number; g: number; b: number; a: number };

function parseColour(text: string): Rgba | null {
  const match =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
      text.trim(),
    );
  if (match === null) {
    return text.trim() === "transparent" ? { r: 0, g: 0, b: 0, a: 0 } : null;
  }
  const alphaText = match[4];
  let a = 1;
  if (alphaText !== undefined) {
    a = alphaText.endsWith("%")
      ? parseFloat(alphaText) / 100
      : parseFloat(alphaText);
  }
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a };
}

function requireColour(text: string, what: string): Rgba {
  const colour = parseColour(text);
  if (colour === null) {
    throw new Error(`${what}: not an rgb colour: ${text}`);
  }
  return colour;
}

function over(top: Rgba, bottom: Rgba): Rgba {
  return {
    r: top.a * top.r + (1 - top.a) * bottom.r,
    g: top.a * top.g + (1 - top.a) * bottom.g,
    b: top.a * top.b + (1 - top.a) * bottom.b,
    a: 1,
  };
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

// The text colour and the background colours under the centre of the text,
// top first: the element and its ancestors that the hit test skips
// (pointer-events: none), then what elementsFromPoint finds.
async function coloursAt(
  text: Locator,
): Promise<{ colour: string; layers: string[] }> {
  return text.evaluate((element) => {
    const page = globalThis as unknown as PageGlobals;
    const start = element as unknown as ElementLike;
    const rect = start.getBoundingClientRect();
    const hits = page.document.elementsFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    const above: ElementLike[] = [];
    for (
      let item: ElementLike | null = start;
      item !== null && !hits.includes(item);
      item = item.parentElement
    ) {
      above.push(item);
    }
    const layers = [...above, ...hits].map((item) =>
      page.getComputedStyle(item).getPropertyValue("background-color"),
    );
    return {
      colour: page.getComputedStyle(start).getPropertyValue("color"),
      layers,
    };
  });
}

async function contrastOnBackground(text: Locator): Promise<number> {
  const { colour, layers } = await coloursAt(text);
  const parsed = layers.map((layer) => requireColour(layer, "background"));
  const firstOpaque = parsed.findIndex((layer) => layer.a >= 1);
  const stack = firstOpaque < 0 ? parsed : parsed.slice(0, firstOpaque + 1);
  // The canvas is white under everything.
  let background: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...stack].reverse()) {
    background = over(layer, background);
  }
  const foreground = over(requireColour(colour, "text colour"), background);
  return contrast(foreground, background);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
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

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T13 info line", () => {
  test("M10-T13-AC1: under the table a player has one line «Pick 1 di 5» from GET /table (D-075), which follows the table", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac1", 3);
    const view = playerAt(run, 0).page;

    await openTable(view, run.draftId);
    const line = infoLineOf(view);
    await expect(line).toHaveCount(1);
    await expect(line).toBeVisible();
    await expect(line).toHaveText("Pick 1 di 5");
    await expect(line).toHaveText(
      lineFor(myInfo(await getTableViaApi(view, run.draftId))),
    );
    expect(await tagNameOf(line)).toBe("P");
    // Under the table.
    const tableBox = await boxOf(tableOf(view));
    const lineBox = await boxOf(line);
    expect(lineBox.y).toBeGreaterThanOrEqual(tableBox.y + tableBox.height - 1);
    await view.screenshot({
      path: "test-results/m10-t13-ac1-line.png",
      fullPage: true,
    });

    // A pick: the line follows the table, without a reload, also while
    // the seat waits for a pack.
    await pickViaApi(view, run.draftId);
    await returnToForeground(view);
    await expect(line).toHaveText("Pick 2 di 5");
    await expect(line).toHaveText(
      lineFor(myInfo(await getTableViaApi(view, run.draftId))),
    );
    await expect(line).toBeVisible();
    await expect(infoLineOf(view)).toHaveCount(1);
  });

  test("M10-T13-AC1: with pick 2 the line counts the decisions («Pick 2 di 3» for 6 cards)", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac1_p2", 3, {
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;

    await openTable(view, run.draftId);
    await expect(infoLineOf(view)).toHaveText("Pick 1 di 3");
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    await expect(infoLineOf(view)).toHaveText("Pick 2 di 3");
    await expect(infoLineOf(view)).toHaveText(
      lineFor(myInfo(await getTableViaApi(view, run.draftId))),
    );
  });

  test("M10-T13-AC1: at the barrier the line reads «Pick 5 di 5»", async ({
    page,
    openContext,
  }) => {
    // Three seats: with two, every last card is a forced pick (D-083,
    // A-078) and the round ends at once, with nobody at the barrier.
    const run = await seedPlayers(page, openContext, "m10t13_ac1_bar", 3);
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
    await expect(infoLineOf(first.page)).toHaveText("Pick 5 di 5");
    await expect(infoLineOf(first.page)).toHaveText(lineFor(info));
  });

  // M10-T25-AC4: at the end the line «Pick X di Y» is gone; the table
  // centre says «Il draft è finito!».
  test("M10-T13-AC1: at the end of the draft there is no pick line under the table (M10-T25-AC4)", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t13_ac1_done",
    });
    const view = playerAt(run, 0).page;
    const table = await getTableViaApi(view, run.draftId);
    expect(table.status).toBe("done");
    const info = myInfo(table);
    expect(info.pick).toBe(info.totalPicks);

    await openTable(view, run.draftId);
    await expect(view.getByText(/^Il draft è finito!$/)).toBeVisible();
    await expect(infoLineOf(view)).toHaveCount(0);
  });

  test("M10-T13-AC1: a member who does not play has no line", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac1_np", 2, {
      adminPlays: false,
    });
    await openTable(page, run.draftId);
    await expect(seatsOf(page)).toHaveCount(run.players.length);
    await expect(
      page.getByText(/^Non giochi in questo draft\.?$/),
    ).toBeVisible();
    await expect(infoLineOf(page)).toHaveCount(0);
    await expect(page.getByText(/Pick \d+ di \d+/)).toHaveCount(0);
    // Nothing to pick for a member who does not play.
    await expect(pickLinkOf(page)).toHaveCount(0);
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M10-T13 fewer texts", () => {
  test("M10-T13-AC2: no «Carte in mano», «Direzione», «verso», «Carte prese»; no «Pacchetti in coda», not even with a bubble open (D-089); without a pack no «Scegli le carte» and the own seat unlit; «Le mie carte (N)» stays", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac2", 3);
    const viewer = playerAt(run, 0);
    const other = playerAt(run, 1);
    const view = viewer.page;

    // With a pack.
    await openTable(view, run.draftId);
    await expect(pickLinkOf(view)).toBeVisible();
    await expectNoForbiddenTexts(view);
    await expect(view.getByText(/Pacchetti in coda/)).toHaveCount(0);

    // A tap on another seat opens its bubble: still no «Pacchetti in coda»
    // (D-089, M10-T31).
    await seatOf(view, other.seatNo).click();
    await expect(
      tableOf(view).locator(`[data-seat-bubble="${other.seatNo}"]`),
    ).toBeVisible();
    await expect(view.getByText(/Pacchetti in coda/)).toHaveCount(0);
    await expectNoForbiddenTexts(view);
    await view.screenshot({
      path: "test-results/m10-t13-ac2-bubble.png",
      fullPage: true,
    });

    // Without a pack: no wait text, no link, the own seat unlit.
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, viewer.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(view.getByText("Scegli le carte")).toHaveCount(0);
    await expect(pickLinkOf(view)).toHaveCount(0);
    await expectNoForbiddenTexts(view);
    await expect(view.getByText(/Pacchetti in coda/)).toHaveCount(0);
    await expect(myCardsButton(view, 1)).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t13-ac2-no-pack.png",
      fullPage: true,
    });
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M10-T13 pack stacks", () => {
  test("M10-T13-AC3: next to each seat one pack back per queued pack, at most 3 and «+N» beyond; nothing with an empty queue", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac3", 4);
    const [p0, p1, p2, p3] = [0, 1, 2, 3].map((i) => playerAt(run, i));
    if (
      p0 === undefined ||
      p1 === undefined ||
      p2 === undefined ||
      p3 === undefined
    ) {
      throw new Error("missing players");
    }
    const view = p3.page;

    // At the start every seat holds one pack: the pack in hand counts.
    await openTable(view, run.draftId);
    for (const player of run.players) {
      const stack = stackOf(view, player.seatNo);
      await expect(stack, `stack of seat ${player.seatNo}`).toHaveCount(1);
      await expect(backsOf(stack)).toHaveCount(1);
      await expect(extraOf(stack)).toHaveCount(0);
    }

    // A real queue of 2: seat 0 passes its pack to seat 1 (round 1).
    await pickViaApi(p0.page, run.draftId);
    const table = await getTableViaApi(view, run.draftId);
    expect(table.seats[p1.seatNo]?.queueLength).toBe(2);
    expect(table.seats[p0.seatNo]?.queueLength).toBe(0);
    await openTable(view, run.draftId);
    await expect(backsOf(stackOf(view, p1.seatNo))).toHaveCount(2);
    await expect(extraOf(stackOf(view, p1.seatNo))).toHaveCount(0);
    await expect(stackOf(view, p0.seatNo)).toHaveCount(0);
    await expect(tableOf(view).locator("[data-pack-back]")).toHaveCount(4);

    // Queues of 1, 3, 5 and 0.
    await rewriteTable(view, {
      queues: new Map([
        [p0.seatNo, 1],
        [p1.seatNo, 3],
        [p2.seatNo, 5],
        [p3.seatNo, 0],
      ]),
    });
    await openTable(view, run.draftId);
    await expect(backsOf(stackOf(view, p0.seatNo))).toHaveCount(1);
    await expect(extraOf(stackOf(view, p0.seatNo))).toHaveCount(0);
    await expect(backsOf(stackOf(view, p1.seatNo))).toHaveCount(3);
    await expect(extraOf(stackOf(view, p1.seatNo))).toHaveCount(0);
    await expect(backsOf(stackOf(view, p2.seatNo))).toHaveCount(3);
    const extra = extraOf(stackOf(view, p2.seatNo));
    await expect(extra).toHaveCount(1);
    await expect(extra).toHaveText("+2");
    await expect(extra).toBeVisible();
    await expect(stackOf(view, p3.seatNo)).toHaveCount(0);
    await expect(tableOf(view).locator("[data-packs-of]")).toHaveCount(3);
    await expect(tableOf(view).locator("[data-pack-back]")).toHaveCount(7);
    await view.screenshot({
      path: "test-results/m10-t13-ac3-stacks.png",
      fullPage: true,
    });
  });
});

// ---- AC4 --------------------------------------------------------------------

// The box of the text inside an element (a Range over its contents), not of
// the element: the glyphs the user sees.
async function textBoxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const page = globalThis as unknown as PageGlobals;
    const range = page.document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
  });
}

// The table: the ellipse of the oval element (border-radius 50%), its tan
// rim included.
type Ellipse = { cx: number; cy: number; rx: number; ry: number };

async function surfaceOf(oval: Locator): Promise<Ellipse> {
  const box = await boxOf(oval);
  return {
    cx: box.x + box.width / 2,
    cy: box.y + box.height / 2,
    rx: box.width / 2,
    ry: box.height / 2,
  };
}

// The boxes of what a stack draws: each pack back and the «+N».
async function stackItemBoxesOf(stack: Locator): Promise<Box[]> {
  return stack.evaluate((element) => {
    const root = element as unknown as ElementLike;
    return Array.from(root.querySelectorAll("*"))
      .map((item) => item.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }));
  });
}

// The corners of `box` outside the ellipse (with a tolerance in px), each
// with how far out it is along the ray from the centre, in px.
function cornersOutside(
  ellipse: Ellipse,
  box: Box,
  tolerance = 0.5,
): { x: number; y: number; out: number }[] {
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y + box.height },
    { x: box.x + box.width, y: box.y + box.height },
  ];
  const result: { x: number; y: number; out: number }[] = [];
  for (const corner of corners) {
    const dx = corner.x - ellipse.cx;
    const dy = corner.y - ellipse.cy;
    const k = Math.sqrt((dx / ellipse.rx) ** 2 + (dy / ellipse.ry) ** 2);
    if (k <= 1) {
      continue;
    }
    // The point of the ellipse on the same ray is at 1/k of the way.
    const out = Math.hypot(dx, dy) * (1 - 1 / k);
    if (out > tolerance) {
      result.push({
        x: Math.round(corner.x * 10) / 10,
        y: Math.round(corner.y * 10) / 10,
        out: Math.round(out * 10) / 10,
      });
    }
  }
  return result;
}

// Every seat has a stack: each stack is nearer the centre of the table than
// its seat, its nearest seat is its own, it stays inside the phone width and
// overlaps no other stack, no seat and nothing at the centre (the label
// «Pacchetto X di Y», the direction arrow, the planeswalker symbol). Every
// corner of every pack back and «+N» lies on the table, inside the outer edge
// of the oval, rim included («verso il centro del tavolo»). No horizontal
// scroll. With `queues` (packs by seat) each stack first shows its backs and
// «+N», so the measured box holds both.
async function expectStacksLaidOut(
  view: Page,
  run: RunningDraft,
  queues?: ReadonlyMap<number, number>,
): Promise<void> {
  const count = run.players.length;
  await expect(seatsOf(view)).toHaveCount(count);
  await expect(tableOf(view).locator("[data-packs-of]")).toHaveCount(count);
  if (queues !== undefined) {
    for (const player of run.players) {
      const queue = queues.get(player.seatNo);
      if (queue === undefined) {
        throw new Error(`no queue for seat ${player.seatNo}`);
      }
      const stack = stackOf(view, player.seatNo);
      await expect(backsOf(stack)).toHaveCount(Math.min(queue, 3));
      const extra = extraOf(stack);
      if (queue > 3) {
        await expect(extra).toHaveText(`+${queue - 3}`);
        await expect(extra).toBeVisible();
      } else {
        await expect(extra).toHaveCount(0);
      }
    }
  }

  const oval = view.getByTestId("table-oval");
  const centre = centreOf(await boxOf(oval));
  const surface = await surfaceOf(oval);
  const seats = new Map<number, Box>();
  const stacks = new Map<number, Box>();
  for (const player of run.players) {
    seats.set(player.seatNo, await boxOf(seatOf(view, player.seatNo)));
    const stack = stackOf(view, player.seatNo);
    await expect(stack).toBeVisible();
    stacks.set(player.seatNo, await paintedBoxOf(stack));
  }

  for (const [seatNo, stack] of stacks) {
    const seat = seats.get(seatNo);
    if (seat === undefined) {
      throw new Error(`seat ${seatNo} not measured`);
    }
    const stackCentre = centreOf(stack);
    // Towards the centre of the table.
    expect(
      distance(stackCentre, centre),
      `stack ${seatNo} nearer the centre than its seat`,
    ).toBeLessThan(distance(centreOf(seat), centre));
    // Its nearest seat is its own.
    let nearest = -1;
    let best = Infinity;
    for (const [otherNo, other] of seats) {
      const d = distance(stackCentre, centreOf(other));
      if (d < best) {
        best = d;
        nearest = otherNo;
      }
    }
    expect(nearest, `nearest seat of stack ${seatNo}`).toBe(seatNo);
    // Inside the phone width.
    expect(stack.x).toBeGreaterThanOrEqual(0);
    expect(stack.x + stack.width).toBeLessThanOrEqual(PHONE_WIDTH);
  }

  // On the table: inside the outer edge of the oval, rim included.
  for (const player of run.players) {
    const items = await stackItemBoxesOf(stackOf(view, player.seatNo));
    expect(items.length, `items of stack ${player.seatNo}`).toBeGreaterThan(0);
    const outside = items.flatMap((item) => cornersOutside(surface, item));
    expect(
      outside,
      `stack ${player.seatNo}: corners outside the table oval ${JSON.stringify(surface)}`,
    ).toEqual([]);
  }

  // No overlaps: stacks with stacks, with seats, with the centre. The label
  // and the arrow by the box of their glyphs, the symbol by its path.
  const centreTexts: { what: string; box: Box }[] = [];
  for (const [what, text] of [
    ["label", tableOf(view).getByText(/^Pacchetto \d+ di \d+$/)],
    ["arrow", tableOf(view).getByText(/^[↻↺]$/)],
  ] as const) {
    await expect(text).toBeVisible();
    centreTexts.push({ what, box: await textBoxOf(text) });
  }
  const symbol = tableOf(view).getByTestId("table-symbol");
  await expect(symbol).toBeVisible();
  centreTexts.push({
    what: "symbol",
    box: await boxOf(symbol.locator("path")),
  });
  const stackList = [...stacks.entries()];
  for (const [i, [seatNo, stack]] of stackList.entries()) {
    for (const [otherNo, other] of stackList.slice(i + 1)) {
      expect(
        overlaps(stack, other),
        `stacks ${seatNo} and ${otherNo} overlap`,
      ).toBe(false);
    }
    for (const [otherNo, seat] of seats) {
      expect(
        overlaps(stack, seat),
        `stack ${seatNo} overlaps seat ${otherNo}`,
      ).toBe(false);
    }
    for (const { what, box } of centreTexts) {
      expect(
        overlaps(stack, box),
        `stack ${seatNo} ${JSON.stringify(stack)} overlaps the centre ${what} ${JSON.stringify(box)}`,
      ).toBe(false);
    }
  }

  await expectNoHorizontalScroll(view);
}

test.describe("M10-T13 stack layout", () => {
  test("M10-T13-AC4: with 8 players each stack is nearer the centre than its seat and nearest its own seat; no overlaps, no horizontal scroll, «+N» with a contrast of 4.5:1", async ({
    page,
    openContext,
  }) => {
    // Eight users to seed: more time than the default.
    test.slow();
    const run = await seedPlayers(page, openContext, "m10t13_ac4", 8, {
      packsPerPlayer: 1,
    });
    const view = playerAt(run, 0).page;
    const sizes = [5, 3, 2, 1, 5, 3, 2, 1];
    await rewriteTable(view, {
      queues: new Map(
        run.players.map((player, i) => [player.seatNo, sizes[i] ?? 1]),
      ),
    });
    await openTable(view, run.draftId);
    await expectStacksLaidOut(view, run);

    // «+2» on the stacks of 5, readable (D-054).
    const big = run.players.filter((_, i) => sizes[i] === 5);
    expect(big.length).toBe(2);
    for (const player of big) {
      const extra = extraOf(stackOf(view, player.seatNo));
      await expect(extra).toHaveText("+2");
      await expect(extra).toBeVisible();
      expect(
        await contrastOnBackground(extra),
        `contrast of «+2» of seat ${player.seatNo}`,
      ).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    await view.screenshot({
      path: "test-results/m10-t13-ac4-eight-players.png",
      fullPage: true,
    });
  });

  for (const players of [5, 7] as const) {
    test(`M10-T13-AC4: with ${players} players each stack is nearer the centre than its seat and nearest its own seat; no overlaps, no horizontal scroll`, async ({
      page,
      openContext,
    }) => {
      test.slow();
      const run = await seedPlayers(
        page,
        openContext,
        `m10t13_ac4_${players}p`,
        players,
        { packsPerPlayer: 1 },
      );
      const view = playerAt(run, 0).page;
      const sizes = [5, 3, 2, 1];
      await rewriteTable(view, {
        queues: new Map(
          run.players.map((player, i) => [
            player.seatNo,
            sizes[i % sizes.length] ?? 1,
          ]),
        ),
      });
      await openTable(view, run.draftId);
      await expectStacksLaidOut(view, run);
      await view.screenshot({
        path: `test-results/m10-t13-ac4-${players}-players.png`,
        fullPage: true,
      });
    });
  }

  // Every seat at 5 packs: every stack is at its widest (3 backs and «+2»).
  // The packs of the draft as in a real cube (3 of 15): «Pacchetto 1 di 3».
  for (const players of [8, 6, 5] as const) {
    test(`M10-T13-AC4: with ${players} players and «+N» on every seat no stack touches the centre text`, async ({
      page,
      openContext,
    }) => {
      test.slow();
      const run = await seedPlayers(
        page,
        openContext,
        `m10t13_a5_${players}p`,
        players,
        { packsPerPlayer: 3, packSize: 15 },
      );
      const view = playerAt(run, 0).page;
      const queues = new Map(
        run.players.map((player) => [player.seatNo, 5] as const),
      );
      await rewriteTable(view, { queues });
      await openTable(view, run.draftId);
      await expect(
        tableOf(view).getByText("Pacchetto 1 di 3", { exact: true }),
      ).toBeVisible();
      await view.screenshot({
        path: `test-results/m10-t13-ac4-${players}-players-all5.png`,
        fullPage: true,
      });
      await expectStacksLaidOut(view, run, queues);
    });
  }

  // Every seat at 3 packs: 3 backs and no «+N», the widest stack without it.
  test("M10-T13-AC4: with 8 players and 3 packs on every seat every stack stays inside the table oval", async ({
    page,
    openContext,
  }) => {
    test.slow();
    const run = await seedPlayers(page, openContext, "m10t13_a3_8p", 8, {
      packsPerPlayer: 3,
      packSize: 15,
    });
    const view = playerAt(run, 0).page;
    const queues = new Map(
      run.players.map((player) => [player.seatNo, 3] as const),
    );
    await rewriteTable(view, { queues });
    await openTable(view, run.draftId);
    await expect(
      tableOf(view).getByText("Pacchetto 1 di 3", { exact: true }),
    ).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t13-ac4-8-players-all3.png",
      fullPage: true,
    });
    await expectStacksLaidOut(view, run, queues);
  });
});

// ---- AC5 --------------------------------------------------------------------

test.describe("M10-T13 accessible names", () => {
  test("M10-T13-AC5: seats are named «Marco, di turno da 3 h, 2 pacchetti in coda», «…: pacchetto appena arrivato, 1 pacchetto in coda», «Marco, ha scelto»; the stack is hidden from screen readers (the detail is gone, D-089)", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t13_ac5", 3);
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const view = viewer.page;
    await rewriteTable(view, {
      now: SERVER_NOW,
      ages: new Map([
        [viewer.seatNo, 3 * HOUR_MS],
        [second.seatNo, 3 * HOUR_MS],
        [third.seatNo, 10 * SECOND_MS],
      ]),
    });

    // At the start: one pack each.
    await openTable(view, run.draftId);
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(
      `${nameOf(viewer)} (tu), di turno da 3 h, 1 pacchetto in coda`,
    );
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, di turno da 3 h, 1 pacchetto in coda`,
    );
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato, 1 pacchetto in coda`,
    );

    // The viewer picks: the second seat has 2 packs, the viewer none.
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, di turno da 3 h, 2 pacchetti in coda`,
    );
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato, 1 pacchetto in coda`,
    );
    await expect(seatOf(view, viewer.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(
      `${nameOf(viewer)} (tu), ha scelto`,
    );

    // The stacks are hidden from screen readers.
    for (const seatNo of [second.seatNo, third.seatNo]) {
      const stack = stackOf(view, seatNo);
      await expect(stack).toHaveCount(1);
      await expect(stack).toHaveAttribute("aria-hidden", "true");
    }

    // An empty queue on another seat: «ha scelto» only.
    await pickViaApi(second.page, run.draftId);
    await pickViaApi(second.page, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, ha scelto`,
    );
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato, 3 pacchetti in coda`,
    );
  });
});

// ---- AC6 / AC7 / AC8 / AC9 -------------------------------------------------

// M10-T13-AC6 (the own name with «(tu)»), AC7 (the own seat not
// interactive), AC8 (the name box) and AC9 (the arrival time in the detail)
// are struck by D-089: see m10-t31-seat-bubble.
