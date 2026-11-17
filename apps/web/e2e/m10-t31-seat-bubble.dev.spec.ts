import type {
  BrowserContext,
  Locator,
  Page,
  Request,
  Route,
} from "@playwright/test";
import {
  displayNameOf,
  expect,
  pickViaApi,
  returnToForeground,
  seedDoneDraft,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  type DraftPlayerView,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M10-T31, Playwright project "dev": the table shows
// only avatars, a tap opens a bubble, the status chip goes (D-089, A-075,
// A-076; it supersedes D-063 on the own seat, M10-T10-AC2–AC4 and
// M10-T13-AC6–AC9). The drafts are seeded and played through the API
// (fixtures.ts): no request leaves localhost. GET /table and GET /players
// are rewritten in the browser where a test needs fixed queues, times or
// names, as m10-t13-table-essentials does.
//
// UI contract (texts in Italian), draft page /d/<id>:
// - Seats as in M4-T3: [data-seat="<seatNo>"][data-lit][data-timer] inside
//   the element with aria-label «Tavolo». Every seat is a <button>, the own
//   one too, reachable with Tab; for a member who does not play too. A seat
//   is only the avatar (`.seat-avatar` with `.avatar`, the blue or amber
//   ring of M10-T23) and its pack stack [data-packs-of] (M10-T13-AC3, AC4):
//   no visible text but the avatar initials and «+N» of the stack. No
//   `.seat-name`, no «(tu)».
// - The accessible name of a seat does not change (M10-T10-AC5,
//   M10-T13-AC5): «Marco, di turno da 3 h, 2 pacchetti in coda», «Marco, di
//   turno: pacchetto appena arrivato, 1 pacchetto in coda», «Marco, ha
//   scelto», the own seat «Crispy (tu), …». No aria-expanded, no
//   aria-controls on any seat.
// - A tap on a seat opens its bubble: one element
//   [data-seat-bubble="<seatNo>"][data-side="left|right|above|below"]
//   [aria-hidden="true"] inside the element «Tavolo», next to the avatar.
//   Its lines (one per line of innerText) are bubbleLines of
//   apps/web/src/table-layout.ts: the name («Tu» on the own seat), then on
//   a lit seat «di turno da 3 h · 2 in coda» or, under a minute, «pacchetto
//   appena arrivato · 1 in coda» (A-075), from the server time of GET
//   /table (D-041, D-060). An unlit seat has the name only. Dark background,
//   text contrast ≥ 4.5:1, a long name wraps (no ellipsis), the bubble
//   stays inside the screen. No backdrop, the seat does not change look.
// - At most one bubble. It closes with a tap outside the seats, a tap on
//   the same avatar, Esc (A-076), or by itself 4 s after it opened
//   (BUBBLE_CLOSE_MS); a tap on another avatar switches to that seat's
//   bubble and restarts the 4 s. A GET /table (every 30 s or back in the
//   foreground) does not close it.
// - Gone: the detail under the table (#seat-detail, `.seat-detail`), «Tocca
//   a …», «Nessun pacchetto da scegliere.», «Pacchetti in coda: N».
// - Running and done drafts: no status chip under the title («In corso»,
//   «Finito»). Setup and lobby keep it («In preparazione», «In attesa dei
//   giocatori»). The playgroup page keeps the status of every draft.
//
// Time: GET /table is rewritten with page.route so `now` is a fixed server
// time and each lit seat's head pack arrived `age` ms before it. The
// browser clock (page.clock) is installed on another day and hour, and moves
// only when a test says so.

// Seeding, plus a first load that may wait seconds for the local D1 lock.
test.describe.configure({ timeout: 60_000 });

test.use({ timezoneId: "Europe/Rome" });

const PHONE_WIDTH = 390;
const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const POLL_MS = 30_000;
const CLOSE_MS = 4_000;
const MIN_CONTRAST = 4.5;

// 9 Nov 2026, 17:32 in Rome (CET, UTC+1).
const SERVER_NOW = Date.UTC(2026, 10, 9, 16, 32, 0);
// The browser clock: another year, day and hour than the server.
const BROWSER_NOW = Date.UTC(2027, 1, 3, 5, 7, 0);
// The age of a lit seat's head pack that the test does not set.
const DEFAULT_AGE_MS = 3 * HOUR_MS;

// The lit ring is the accent of the «Chiaro» theme, the default of the
// tests (D-097, M10-T39: #8b2d2d).
const LIT_RING = "rgb(139, 45, 45)";

// Two names of 32 characters: one with spaces, one without.
const LONG_SPACED_NAME = "Bartholomew Longname Seat Twelve";
const LONG_UNBROKEN_NAME = "Wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww";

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

function bubblesOf(page: Page): Locator {
  return page.locator("[data-seat-bubble]");
}

function bubbleOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-seat-bubble="${seatNo}"]`);
}

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function headingOf(page: Page): Locator {
  return mainOf(page).getByRole("heading", { level: 1 });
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

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

async function tagNameOf(locator: Locator): Promise<string> {
  return locator.evaluate(
    (element) => (element as { tagName: string }).tagName,
  );
}

async function seedPlayers(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  players: number,
  options: { packsPerPlayer?: number; adminPlays?: boolean } = {},
): Promise<RunningDraft> {
  return seedRunningDraft({
    page,
    openContext,
    prefix,
    players,
    packsPerPlayer: options.packsPerPlayer ?? 2,
    packSize: 5,
    picksPerPass: 1,
    ...(options.adminPlays === undefined
      ? {}
      : { adminPlays: options.adminPlays }),
  });
}

// The lines of a bubble as the user reads them.
async function linesOf(bubble: Locator): Promise<string[]> {
  const text = await bubble.innerText();
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function expectLines(
  bubble: Locator,
  lines: string[],
  what: string,
): Promise<void> {
  await expect(bubble, what).toBeVisible();
  await expect.poll(() => linesOf(bubble), { message: what }).toEqual(lines);
}

// Taps a seat and returns its bubble, the only one on the page.
async function tapSeat(page: Page, seatNo: number): Promise<Locator> {
  await seatOf(page, seatNo).click();
  const bubble = bubbleOf(page, seatNo);
  await expect(bubble, `bubble of seat ${seatNo}`).toBeVisible();
  await expect(bubblesOf(page)).toHaveCount(1);
  return bubble;
}

// ---- Routes (never unrouted, see m10-t9-pick-timer) -------------------------

let closing = false;
const running = new Set<Promise<void>>();

test.beforeEach(() => {
  closing = false;
});

test.afterEach(async () => {
  closing = true;
  while (running.size > 0) {
    await Promise.allSettled([...running]);
  }
});

async function routeOn(
  page: Page,
  url: string,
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

type FakeTable = {
  serverNow: number;
  // Packs in the queue by seat; the seat is lit with a queue.
  queues: Map<number, number>;
  // Age of the head pack per lit seat; DEFAULT_AGE_MS when missing.
  ages: Map<number, number>;
  // Pick timer deadline per seat (server time); none when missing.
  deadlines: Map<number, number>;
};

function fakeTable(): FakeTable {
  return {
    serverNow: SERVER_NOW,
    queues: new Map(),
    ages: new Map(),
    deadlines: new Map(),
  };
}

type SeatJson = TableBody["seats"][number] & {
  deadline?: number | null;
  durationMs?: number | null;
};

// Total time of a faked pick timer: the ring needs it since M10-T26-AC3
// (deadline - openedAt). The cap of D-083, so a faked deadline is inside it.
const FAKE_TIMER_MS = 15 * MINUTE_MS;

async function rewriteTable(page: Page, fake: FakeTable): Promise<void> {
  await routeOn(page, "**/api/drafts/*/table", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as TableBody;
    const now = fake.serverNow;
    const seats = body.seats.map((original): SeatJson => {
      let seat: SeatJson = original;
      const queue = fake.queues.get(seat.seatNo);
      if (queue !== undefined) {
        seat = {
          ...seat,
          queueLength: queue,
          lit: queue > 0,
          headArrivedAt: queue > 0 ? now : null,
        };
      }
      const age = fake.ages.get(seat.seatNo) ?? DEFAULT_AGE_MS;
      const deadline = fake.deadlines.get(seat.seatNo) ?? null;
      return {
        ...seat,
        headArrivedAt: seat.lit ? now - age : null,
        deadline,
        durationMs: deadline === null ? null : FAKE_TIMER_MS,
      };
    });
    let me = body.me;
    const myQueue = me === null ? undefined : fake.queues.get(me.seatNo);
    if (me !== null && myQueue !== undefined) {
      me = { ...me, info: { ...me.info, packsInQueue: myQueue } };
    }
    await route.fulfill({ response, json: { ...body, now, seats, me } });
  });
}

// Shows the players with the given display names, by seat.
async function renamePlayers(
  page: Page,
  names: ReadonlyMap<number, string>,
): Promise<void> {
  await routeOn(page, "**/api/drafts/*/players", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as { players: DraftPlayerView[] };
    const players = body.players.map((player) => {
      const name =
        player.seatNo === null ? undefined : names.get(player.seatNo);
      return name === undefined ? player : { ...player, displayName: name };
    });
    await route.fulfill({ response, json: { ...body, players } });
  });
}

// Installs the fake browser clock, paused, on another day and hour than the
// server's, before the first navigation.
async function installClock(page: Page): Promise<void> {
  await page.clock.install({ time: BROWSER_NOW });
  await page.clock.pauseAt(BROWSER_NOW + SECOND_MS);
}

type Seen = { requests: Request[] };

function watchTableRequests(page: Page, draftId: string): Seen {
  const seen: Seen = { requests: [] };
  const path = `/api/drafts/${draftId}/table`;
  page.on("request", (request) => {
    if (request.method() === "GET" && pathnameOf(request.url()) === path) {
      seen.requests.push(request);
    }
  });
  return seen;
}

// Opens the table and waits for the player list (the names) and for every
// GET /table of the page: the page may send two when it mounts.
async function openTable(page: Page, draftId: string): Promise<void> {
  const tablePath = `/api/drafts/${draftId}/table`;
  const pending = new Set<Request>();
  let seen = 0;
  const onRequest = (request: Request): void => {
    if (request.method() === "GET" && pathnameOf(request.url()) === tablePath) {
      seen += 1;
      pending.add(request);
    }
  };
  const onDone = (request: Request): void => {
    pending.delete(request);
  };
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  try {
    const players = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}/players`,
    );
    await page.goto(`/d/${draftId}`);
    await players;
    await expect
      .poll(() => (seen > 0 ? pending.size : -1), {
        message: `every GET ${tablePath} of the page has an answer`,
        timeout: 25_000,
      })
      .toBe(0);
  } finally {
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
  }
  await expect(seatsOf(page).first()).toBeVisible();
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

// The gap between two boxes (0 when they touch or overlap).
function gapBetween(a: Box, b: Box): number {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type RectLike = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};
type NodeLike = {
  nodeType: number;
  textContent: string | null;
  parentElement: ElementLike | null;
};
type ElementLike = NodeLike & {
  getBoundingClientRect(): RectLike;
  closest(selector: string): ElementLike | null;
  tagName: string;
  className: string;
  getAttribute(name: string): string | null;
  scrollWidth: number;
  clientWidth: number;
};
type RangeLike = {
  selectNodeContents(node: unknown): void;
  getClientRects(): ArrayLike<RectLike>;
};
type TreeWalkerLike = { nextNode(): NodeLike | null };
type PageGlobals = {
  getComputedStyle(target: unknown): {
    getPropertyValue(property: string): string;
  };
  document: {
    createRange(): RangeLike;
    createTreeWalker(root: unknown, whatToShow: number): TreeWalkerLike;
    elementsFromPoint(x: number, y: number): ElementLike[];
    querySelectorAll(selector: string): ArrayLike<ElementLike>;
    documentElement: ElementLike;
  };
  innerWidth: number;
  innerHeight: number;
};

// The visible text of a seat, without the avatar initials and the «+N» of
// its stack.
async function seatOwnText(seat: Locator): Promise<string> {
  return seat.evaluate((element) => {
    const page = globalThis as unknown as PageGlobals;
    // NodeFilter.SHOW_TEXT
    const walker = page.document.createTreeWalker(element, 4);
    const parts: string[] = [];
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const parent = node.parentElement;
      if (
        parent === null ||
        parent.closest(".avatar") !== null ||
        parent.closest("[data-packs-of]") !== null
      ) {
        continue;
      }
      const style = page.getComputedStyle(parent);
      if (
        style.getPropertyValue("display") === "none" ||
        style.getPropertyValue("visibility") === "hidden"
      ) {
        continue;
      }
      parts.push(node.textContent ?? "");
    }
    return parts.join("").trim();
  });
}

type Look = Record<string, string>;

// The computed look of a seat and of its avatar circle.
async function seatLook(seat: Locator): Promise<Look> {
  return seat.evaluate((element) => {
    const page = globalThis as unknown as PageGlobals;
    const target = element as unknown as ElementLike;
    const avatar = (
      element as unknown as { querySelector(s: string): ElementLike | null }
    ).querySelector(".avatar");
    const properties = [
      "background-color",
      "box-shadow",
      "border-top-color",
      "border-top-width",
      "opacity",
      "transform",
      "filter",
    ];
    const look: Record<string, string> = {};
    for (const [label, item] of [
      ["seat", target],
      ["avatar", avatar],
    ] as const) {
      if (item === null) {
        continue;
      }
      const style = page.getComputedStyle(item);
      for (const property of properties) {
        look[`${label} ${property}`] = style.getPropertyValue(property);
      }
    }
    return look;
  });
}

// What a tap would hit at each point: the top element, described.
async function hitsAt(
  page: Page,
  points: { x: number; y: number }[],
): Promise<string[]> {
  return page.evaluate((list) => {
    const globals = globalThis as unknown as PageGlobals;
    return list.map(({ x, y }) => {
      const top = globals.document.elementsFromPoint(x, y)[0];
      if (top === undefined) {
        return "none";
      }
      return `${top.tagName}.${String(top.className)}[${top.getAttribute("data-seat") ?? ""}]`;
    });
  }, points);
}

// Elements with position fixed that cover at least a third of the viewport.
async function fullPageLayers(page: Page): Promise<number> {
  return page.evaluate(() => {
    const globals = globalThis as unknown as PageGlobals;
    const area = globals.innerWidth * globals.innerHeight;
    let count = 0;
    for (const element of Array.from(
      globals.document.querySelectorAll("body *"),
    )) {
      const position = globals
        .getComputedStyle(element)
        .getPropertyValue("position");
      if (position !== "fixed") {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width * rect.height >= area / 3) {
        count += 1;
      }
    }
    return count;
  });
}

type Visible = {
  // The box of the bubble, page coordinates of the viewport.
  box: Box;
  // The part of the viewport that the ancestors of the bubble let show
  // (overflow other than visible clips).
  clip: Box;
  scrollWidth: number;
  clientWidth: number;
};

async function visibilityOf(bubble: Locator): Promise<Visible> {
  return bubble.evaluate((element) => {
    const globals = globalThis as unknown as PageGlobals;
    const target = element as unknown as ElementLike;
    const rect = target.getBoundingClientRect();
    let left = 0;
    // Large finite bounds when nothing clips vertically: with ±Infinity the
    // clip's bottom (y + height) would be NaN.
    let top = -1e9;
    let right = globals.innerWidth;
    let bottom = 1e9;
    for (
      let item = target.parentElement;
      item !== null;
      item = item.parentElement
    ) {
      const style = globals.getComputedStyle(item);
      const box = item.getBoundingClientRect();
      if (style.getPropertyValue("overflow-x") !== "visible") {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (
        style.getPropertyValue("overflow-y") !== "visible" &&
        item !== globals.document.documentElement
      ) {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    return {
      box: {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      },
      clip: { x: left, y: top, width: right - left, height: bottom - top },
      scrollWidth: target.scrollWidth,
      clientWidth: target.clientWidth,
    };
  });
}

// How many lines the text `text` takes inside the bubble.
async function lineCountOf(bubble: Locator, text: string): Promise<number> {
  return bubble.evaluate((element, wanted) => {
    const globals = globalThis as unknown as PageGlobals;
    const walker = globals.document.createTreeWalker(element, 4);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      if ((node.textContent ?? "").trim() !== wanted) {
        continue;
      }
      const range = globals.document.createRange();
      range.selectNodeContents(node);
      const tops = new Set<number>();
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width > 0) {
          tops.add(Math.round(rect.top));
        }
      }
      return tops.size;
    }
    return 0;
  }, text);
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

type TextColours = { text: string; colour: string; layers: string[] }[];

// For each piece of text in the bubble: its colour and the background
// colours of its element and of every ancestor, nearest first.
async function textColoursOf(bubble: Locator): Promise<TextColours> {
  return bubble.evaluate((element) => {
    const globals = globalThis as unknown as PageGlobals;
    const walker = globals.document.createTreeWalker(element, 4);
    const result: { text: string; colour: string; layers: string[] }[] = [];
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const text = (node.textContent ?? "").trim();
      const parent = node.parentElement;
      if (text === "" || parent === null) {
        continue;
      }
      const layers: string[] = [];
      for (let item: ElementLike | null = parent; item !== null;) {
        layers.push(
          globals.getComputedStyle(item).getPropertyValue("background-color"),
        );
        item = item.parentElement;
      }
      result.push({
        text,
        colour: globals.getComputedStyle(parent).getPropertyValue("color"),
        layers,
      });
    }
    return result;
  });
}

function backgroundOf(layers: string[]): Rgba {
  const parsed = layers.map((layer) => requireColour(layer, "background"));
  const firstOpaque = parsed.findIndex((layer) => layer.a >= 1);
  const stack = firstOpaque < 0 ? parsed : parsed.slice(0, firstOpaque + 1);
  // The canvas is white under everything.
  let background: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...stack].reverse()) {
    background = over(layer, background);
  }
  return background;
}

async function expectReadable(bubble: Locator, what: string): Promise<void> {
  const pieces = await textColoursOf(bubble);
  expect(pieces.length, `${what}: text in the bubble`).toBeGreaterThan(0);
  for (const piece of pieces) {
    const background = backgroundOf(piece.layers);
    const foreground = over(
      requireColour(piece.colour, "text colour"),
      background,
    );
    expect(
      contrast(foreground, background),
      `${what}: contrast of «${piece.text}»`,
    ).toBeGreaterThanOrEqual(MIN_CONTRAST);
  }
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// The seat that holds the focus, or null.
async function focusedSeat(page: Page): Promise<string | null> {
  return page.evaluate<string | null>(
    "(() => { const seat = document.activeElement && document.activeElement.closest('[data-seat]'); return seat ? seat.getAttribute('data-seat') : null; })()",
  );
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T31 only the avatar", () => {
  test("M10-T31-AC1: under the seats no name and no «(tu)»; each seat is the avatar with its ring and its pack stack", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac1", 3);
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    // The second seat has a running pick timer (amber ring), the third two
    // packs (blue ring), the viewer one.
    fake.deadlines.set(second.seatNo, SERVER_NOW + 7 * MINUTE_MS);
    fake.queues.set(third.seatNo, 2);
    await rewriteTable(view, fake);
    await installClock(view);
    await openTable(view, run.draftId);

    await expect(seatsOf(view)).toHaveCount(run.players.length);
    await expect(view.locator(".seat-name")).toHaveCount(0);
    await expect(tableOf(view).getByText(/\(tu\)/)).toHaveCount(0);
    await expect(bubblesOf(view)).toHaveCount(0);
    for (const player of run.players) {
      const seat = seatOf(view, player.seatNo);
      const what = `seat ${player.seatNo}`;
      await expect(
        seat.getByText(nameOf(player), { exact: true }),
        what,
      ).toHaveCount(0);
      expect(await seatOwnText(seat), `${what}: visible text`).toBe("");
      await expect(seat.locator(".seat-avatar .avatar"), what).toBeVisible();
      // The stack stays (M10-T13-AC3).
      await expect(
        tableOf(view).locator(`[data-packs-of="${player.seatNo}"]`),
        what,
      ).toHaveCount(1);
    }
    // The rings stay (M10-T23): amber with a timer, blue without.
    const amber = seatOf(view, second.seatNo);
    await expect(amber).toHaveAttribute("data-timer", "true");
    await expect(amber.getByTestId("seat-timer-ring")).toHaveCount(1);
    const blue = seatOf(view, third.seatNo);
    await expect(blue).toHaveAttribute("data-lit", "true");
    await expect(blue.getByTestId("seat-timer-ring")).toHaveCount(0);
    expect(
      await blue
        .locator(".avatar")
        .evaluate((element) =>
          (globalThis as unknown as PageGlobals)
            .getComputedStyle(element)
            .getPropertyValue("box-shadow"),
        ),
    ).toContain(LIT_RING);
    await expect(
      tableOf(view)
        .locator(`[data-packs-of="${third.seatNo}"]`)
        .locator("[data-pack-back]"),
    ).toHaveCount(2);
    await view.screenshot({
      path: "test-results/m10-t31-ac1-avatars.png",
      fullPage: true,
    });
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M10-T31 bubble", () => {
  test("M10-T31-AC2: a tap opens a small dark bubble next to the avatar: the name, then «di turno da 3 h · 2 in coda» or «pacchetto appena arrivato · 1 in coda» on the server time; an unlit seat only the name", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac2", 4);
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const fourth = playerAt(run, 3);
    const view = viewer.page;
    const fake = fakeTable();
    fake.queues = new Map([
      [second.seatNo, 2],
      [third.seatNo, 1],
      [fourth.seatNo, 0],
    ]);
    fake.ages = new Map([
      [second.seatNo, 3 * HOUR_MS],
      [third.seatNo, 10 * SECOND_MS],
    ]);
    await rewriteTable(view, fake);
    // The phone's clock is on another day: only the server time counts.
    await installClock(view);
    await openTable(view, run.draftId);

    let bubble = await tapSeat(view, second.seatNo);
    await expectLines(
      bubble,
      [nameOf(second), "di turno da 3 h · 2 in coda"],
      "lit seat",
    );

    bubble = await tapSeat(view, third.seatNo);
    await expectLines(
      bubble,
      [nameOf(third), "pacchetto appena arrivato · 1 in coda"],
      "just arrived",
    );

    await expect(seatOf(view, fourth.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    bubble = await tapSeat(view, fourth.seatNo);
    await expectLines(bubble, [nameOf(fourth)], "unlit seat");
    await seatOf(view, fourth.seatNo).click();
    await expect(bubblesOf(view)).toHaveCount(0);

    // Small, dark and next to the avatar; no backdrop and the seat keeps its
    // look.
    const seat = seatOf(view, second.seatNo);
    const lookBefore = await seatLook(seat);
    const seatBoxBefore = await boxOf(seat);
    const oval = centreOf(await boxOf(view.getByTestId("table-oval")));
    const heading = centreOf(await boxOf(headingOf(view)));
    const points = [
      oval,
      heading,
      { x: 20, y: 600 },
      { x: PHONE_WIDTH / 2, y: 830 },
    ];
    const hitsBefore = await hitsAt(view, points);
    const layersBefore = await fullPageLayers(view);

    bubble = await tapSeat(view, second.seatNo);
    const bubbleBox = await boxOf(bubble);
    const avatarBox = await boxOf(seat.locator(".avatar"));
    expect(
      gapBetween(bubbleBox, avatarBox),
      "the bubble sits next to the avatar",
    ).toBeLessThanOrEqual(16);
    expect(bubbleBox.width, "a small bubble").toBeLessThanOrEqual(
      PHONE_WIDTH / 2,
    );
    const background = await bubble.evaluate((element) =>
      (globalThis as unknown as PageGlobals)
        .getComputedStyle(element)
        .getPropertyValue("background-color"),
    );
    const colour = requireColour(background, "bubble background");
    expect(colour.a, "an opaque bubble").toBe(1);
    expect(luminance(colour), "a dark bubble").toBeLessThan(0.05);
    await expectReadable(bubble, "lit seat");

    expect(await seatLook(seat), "the seat keeps its look").toEqual(lookBefore);
    expect(await boxOf(seat), "the seat does not move").toEqual(seatBoxBefore);
    const outside = points.filter(
      (point) =>
        point.x < bubbleBox.x ||
        point.x > bubbleBox.x + bubbleBox.width ||
        point.y < bubbleBox.y ||
        point.y > bubbleBox.y + bubbleBox.height,
    );
    const hitsAfter = await hitsAt(view, outside);
    const expected = points
      .map((point, i) => ({ point, hit: hitsBefore[i] }))
      .filter(({ point }) => outside.includes(point))
      .map(({ hit }) => hit);
    expect(hitsAfter, "nothing covers the page around the bubble").toEqual(
      expected,
    );
    expect(await fullPageLayers(view), "no backdrop").toBe(layersBefore);
    await view.screenshot({
      path: "test-results/m10-t31-ac2-bubble.png",
      fullPage: true,
    });
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M10-T31 own seat", () => {
  test("M10-T31-AC3: the own seat is a button that Tab reaches; its bubble says «Tu» with the same second line", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac3", 3);
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    const fake = fakeTable();
    fake.queues.set(viewer.seatNo, 2);
    fake.ages.set(viewer.seatNo, 3 * HOUR_MS);
    await rewriteTable(view, fake);
    await openTable(view, run.draftId);

    const own = seatOf(view, viewer.seatNo);
    expect(await tagNameOf(own)).toBe("BUTTON");

    // Tab reaches every seat, the own one too.
    const reached = new Set<string>();
    for (let press = 0; press < 60; press += 1) {
      await view.keyboard.press("Tab");
      const seat = await focusedSeat(view);
      if (seat !== null) {
        reached.add(seat);
      }
    }
    for (const player of run.players) {
      expect(
        reached.has(String(player.seatNo)),
        `Tab reaches seat ${player.seatNo}`,
      ).toBe(true);
    }

    // A tap on the own avatar: «Tu» and the turn line.
    const bubble = await tapSeat(view, viewer.seatNo);
    await expectLines(bubble, ["Tu", "di turno da 3 h · 2 in coda"], "own");
    await expect(bubble).not.toContainText(nameOf(viewer));
    await own.click();
    await expect(bubblesOf(view)).toHaveCount(0);

    // From the keyboard too.
    await own.focus();
    await view.keyboard.press("Enter");
    await expectLines(
      bubbleOf(view, viewer.seatNo),
      ["Tu", "di turno da 3 h · 2 in coda"],
      "own, keyboard",
    );

    // Without packs: «Tu» only.
    fake.queues.set(viewer.seatNo, 0);
    await openTable(view, run.draftId);
    await expectLines(await tapSeat(view, viewer.seatNo), ["Tu"], "own, unlit");
    await view.screenshot({
      path: "test-results/m10-t31-ac3-own.png",
      fullPage: true,
    });
  });

  test("M10-T31-AC3: a member who does not play taps every seat and reads the names", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac3_np", 3, {
      adminPlays: false,
    });
    await openTable(page, run.draftId);
    await expect(tableOf(page).locator("button[data-seat]")).toHaveCount(
      run.players.length,
    );
    for (const player of run.players) {
      const bubble = await tapSeat(page, player.seatNo);
      const lines = await linesOf(bubble);
      expect(lines[0], `seat ${player.seatNo}`).toBe(nameOf(player));
    }
    await expect(page.getByText("Tu", { exact: true })).toHaveCount(0);
  });
});

// ---- AC4 --------------------------------------------------------------------

test.describe("M10-T31 closing the bubble", () => {
  test("M10-T31-AC4: a tap outside, a tap on the same avatar and Esc close it; another avatar switches", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac4", 3);
    const view = playerAt(run, 0).page;
    const a = playerAt(run, 1).seatNo;
    const b = playerAt(run, 2).seatNo;
    await installClock(view);
    await openTable(view, run.draftId);

    // A tap outside the seats: on the title, and on the oval.
    await tapSeat(view, a);
    await headingOf(view).click();
    await expect(bubblesOf(view)).toHaveCount(0);
    await tapSeat(view, a);
    const oval = centreOf(await boxOf(view.getByTestId("table-oval")));
    await view.touchscreen.tap(oval.x, oval.y);
    await expect(bubblesOf(view)).toHaveCount(0);

    // The same avatar again.
    await tapSeat(view, a);
    await seatOf(view, a).click();
    await expect(bubblesOf(view)).toHaveCount(0);

    // Another avatar: the open bubble closes, the new one opens.
    await tapSeat(view, a);
    await seatOf(view, b).click();
    await expect(bubbleOf(view, a)).toHaveCount(0);
    await expect(bubbleOf(view, b)).toBeVisible();
    await expect(bubblesOf(view)).toHaveCount(1);

    // Esc (A-076).
    await view.keyboard.press("Escape");
    await expect(bubblesOf(view)).toHaveCount(0);
  });

  test("M10-T31-AC4: it closes by itself after 4 seconds, and every opening restarts the 4 seconds", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac4_time", 3);
    const view = playerAt(run, 0).page;
    const a = playerAt(run, 1).seatNo;
    const b = playerAt(run, 2).seatNo;
    await installClock(view);
    await openTable(view, run.draftId);

    // 3.9 s open, 4 s closed.
    await tapSeat(view, a);
    await view.clock.runFor(CLOSE_MS - 100);
    await expect(bubbleOf(view, a)).toBeVisible();
    await view.clock.runFor(100);
    await expect(bubblesOf(view)).toHaveCount(0);

    // Switching to another avatar restarts the 4 s.
    await tapSeat(view, a);
    await view.clock.runFor(3_000);
    await tapSeat(view, b);
    await view.clock.runFor(3_000);
    await expect(bubbleOf(view, b), "3 s after the switch").toBeVisible();
    await view.clock.runFor(1_000);
    await expect(bubblesOf(view)).toHaveCount(0);

    // Closing and opening again restarts the 4 s.
    await tapSeat(view, a);
    await view.clock.runFor(3_000);
    await seatOf(view, a).click();
    await expect(bubblesOf(view)).toHaveCount(0);
    await tapSeat(view, a);
    await view.clock.runFor(3_000);
    await expect(bubbleOf(view, a), "3 s after reopening").toBeVisible();
    await view.clock.runFor(1_000);
    await expect(bubblesOf(view)).toHaveCount(0);
  });

  test("M10-T31-AC4: the 30 s poll and the return to the foreground do not close it", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac4_poll", 3);
    const view = playerAt(run, 0).page;
    const a = playerAt(run, 1);
    const fake = fakeTable();
    fake.ages.set(a.seatNo, 3 * HOUR_MS);
    await rewriteTable(view, fake);
    await installClock(view);
    await openTable(view, run.draftId);
    const seen = watchTableRequests(view, run.draftId);

    // Find when the 30 s poll fires, to the second.
    for (let step = 0; seen.requests.length === 0; step += 1) {
      expect(step, "a poll within 31 s").toBeLessThan(31);
      await view.clock.runFor(SECOND_MS);
    }
    await expect
      .poll(async () => (await seen.requests[0]?.response())?.status())
      .toBe(200);
    // The next poll fires 2 to 3 s after the bubble opens.
    await view.clock.runFor(POLL_MS - 3_000);
    const polls = seen.requests.length;
    const bubble = await tapSeat(view, a.seatNo);
    // A poll with an older head pack: the bubble stays and follows it.
    fake.ages.set(a.seatNo, 4 * HOUR_MS);
    await view.clock.runFor(3_000);
    await expect.poll(() => seen.requests.length).toBe(polls + 1);
    const answer = await seen.requests[polls]?.response();
    expect(answer?.status()).toBe(200);
    await expectLines(
      bubble,
      [nameOf(a), "di turno da 4 h · 1 in coda"],
      "after the poll",
    );
    await view.clock.runFor(1_000);
    await expect(bubblesOf(view), "4 s after the opening").toHaveCount(0);

    // Back to the foreground: one more GET /table, the bubble stays.
    await tapSeat(view, a.seatNo);
    const before = seen.requests.length;
    await returnToForeground(view);
    await expect.poll(() => seen.requests.length).toBeGreaterThan(before);
    await expect
      .poll(async () => (await seen.requests.at(-1)?.response())?.status())
      .toBe(200);
    await expect(bubbleOf(view, a.seatNo)).toBeVisible();
  });
});

// ---- AC5 --------------------------------------------------------------------

test.describe("M10-T31 no detail", () => {
  test("M10-T31-AC5: no detail box under the table: no «Tocca a …», «Nessun pacchetto da scegliere.» nor «Pacchetti in coda: N»", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac5", 3);
    const viewer = playerAt(run, 0);
    const lit = playerAt(run, 1);
    const unlit = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.queues.set(unlit.seatNo, 0);
    fake.queues.set(lit.seatNo, 2);
    await rewriteTable(view, fake);
    await openTable(view, run.draftId);

    for (const seatNo of [lit.seatNo, unlit.seatNo, viewer.seatNo]) {
      const what = `after a tap on seat ${seatNo}`;
      await seatOf(view, seatNo).click();
      await expect(view.locator("#seat-detail"), what).toHaveCount(0);
      await expect(view.locator(".seat-detail"), what).toHaveCount(0);
      await expect(view.getByText(/Tocca a/), what).toHaveCount(0);
      await expect(
        view.getByText("Nessun pacchetto da scegliere.", { exact: true }),
        what,
      ).toHaveCount(0);
      await expect(view.getByText(/Pacchetti in coda/), what).toHaveCount(0);
      // The tap opened the bubble instead.
      await expect(bubbleOf(view, seatNo), what).toBeVisible();
      await seatOf(view, seatNo).click();
      await expect(bubblesOf(view), what).toHaveCount(0);
    }
  });
});

// ---- AC6 --------------------------------------------------------------------

test.describe("M10-T31 bubble on the phone", () => {
  test("M10-T31-AC6: at 390×844 with 8 players and 32-character names every bubble stays on screen, opens towards the inside, wraps the name, no horizontal scroll, contrast 4.5:1", async ({
    page,
    openContext,
  }) => {
    test.slow();
    const run = await seedPlayers(page, openContext, "m10t31_ac6", 8, {
      packsPerPlayer: 1,
    });
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    const names = new Map<number, string>(
      run.players.map((player, i) => [
        player.seatNo,
        i % 2 === 0 ? LONG_UNBROKEN_NAME : LONG_SPACED_NAME,
      ]),
    );
    expect(LONG_SPACED_NAME).toHaveLength(32);
    expect(LONG_UNBROKEN_NAME).toHaveLength(32);
    await renamePlayers(view, names);
    const fake = fakeTable();
    for (const player of run.players) {
      fake.queues.set(player.seatNo, 3);
    }
    await rewriteTable(view, fake);
    await installClock(view);
    await openTable(view, run.draftId);
    await expect(seatsOf(view)).toHaveCount(8);

    const tableCentre = centreOf(await boxOf(tableOf(view)));
    const sides = new Set<string>();
    for (const player of run.players) {
      const isMe = player.seatNo === viewer.seatNo;
      const name = isMe ? "Tu" : (names.get(player.seatNo) ?? "");
      const what = `seat ${player.seatNo}`;
      const seatBox = await boxOf(seatOf(view, player.seatNo));
      const seat = centreOf(seatBox);
      const bubble = await tapSeat(view, player.seatNo);
      await expectLines(bubble, [name, "di turno da 3 h · 3 in coda"], what);

      // Inside the screen and not cut by any ancestor.
      const seen = await visibilityOf(bubble);
      const box = seen.box;
      expect(box.x, `${what}: left edge`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${what}: right edge`).toBeLessThanOrEqual(
        PHONE_WIDTH,
      );
      expect(box.x, `${what}: not clipped left`).toBeGreaterThanOrEqual(
        seen.clip.x - 0.5,
      );
      expect(
        box.x + box.width,
        `${what}: not clipped right`,
      ).toBeLessThanOrEqual(seen.clip.x + seen.clip.width + 0.5);
      expect(box.y, `${what}: not clipped top`).toBeGreaterThanOrEqual(
        seen.clip.y - 0.5,
      );
      expect(
        box.y + box.height,
        `${what}: not clipped bottom`,
      ).toBeLessThanOrEqual(seen.clip.y + seen.clip.height + 0.5);
      expect(
        seen.scrollWidth,
        `${what}: nothing hidden inside the bubble`,
      ).toBeLessThanOrEqual(seen.clientWidth);
      await expectNoHorizontalScroll(view);

      // Towards the inside: right seats open left, left seats right, the
      // middle ones towards the centre.
      const dx = seat.x - tableCentre.x;
      const side = await bubble.getAttribute("data-side");
      const bubbleCentre = centreOf(box);
      if (dx > 2) {
        expect(side, what).toBe("left");
        expect(bubbleCentre.x, `${what}: opens left`).toBeLessThan(seat.x);
        expect(
          box.x + box.width,
          `${what}: left of the seat centre`,
        ).toBeLessThanOrEqual(seat.x);
      } else if (dx < -2) {
        expect(side, what).toBe("right");
        expect(bubbleCentre.x, `${what}: opens right`).toBeGreaterThan(seat.x);
        expect(
          box.x,
          `${what}: right of the seat centre`,
        ).toBeGreaterThanOrEqual(seat.x);
      } else if (seat.y > tableCentre.y) {
        expect(side, what).toBe("above");
        expect(box.y + box.height, `${what}: opens above`).toBeLessThanOrEqual(
          seat.y,
        );
      } else {
        expect(side, what).toBe("below");
        expect(box.y, `${what}: opens below`).toBeGreaterThanOrEqual(seat.y);
      }
      sides.add(side ?? "");

      // A long name wraps, whole.
      if (!isMe) {
        expect(
          await lineCountOf(bubble, name),
          `${what}: the 32-character name wraps`,
        ).toBeGreaterThanOrEqual(2);
      }
      await expectReadable(bubble, what);
      await view.screenshot({
        path: `test-results/m10-t31-ac6-seat-${player.seatNo}.png`,
        fullPage: true,
      });
    }
    expect([...sides].sort()).toEqual(["above", "below", "left", "right"]);
  });
});

// ---- AC7 --------------------------------------------------------------------

test.describe("M10-T31 accessibility", () => {
  test("M10-T31-AC7: the seats keep their accessible names; the bubble is aria-hidden; no aria-expanded nor aria-controls", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac7", 3);
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.queues = new Map([
      [viewer.seatNo, 0],
      [second.seatNo, 2],
      [third.seatNo, 1],
    ]);
    fake.ages = new Map([
      [second.seatNo, 3 * HOUR_MS],
      [third.seatNo, 10 * SECOND_MS],
    ]);
    await rewriteTable(view, fake);
    await openTable(view, run.draftId);

    const expected = new Map([
      [viewer.seatNo, `${nameOf(viewer)} (tu), ha scelto`],
      [
        second.seatNo,
        `${nameOf(second)}, di turno da 3 h, 2 pacchetti in coda`,
      ],
      [
        third.seatNo,
        `${nameOf(third)}, di turno: pacchetto appena arrivato, 1 pacchetto in coda`,
      ],
    ]);
    const expectNames = async (when: string): Promise<void> => {
      for (const [seatNo, name] of expected) {
        const seat = seatOf(view, seatNo);
        await expect(seat, `${when}, seat ${seatNo}`).toHaveAccessibleName(
          name,
        );
        await expect(seat).not.toHaveAttribute("aria-expanded");
        await expect(seat).not.toHaveAttribute("aria-controls");
      }
    };
    await expectNames("closed");
    await expect(tableOf(view).locator("[aria-expanded]")).toHaveCount(0);
    await expect(tableOf(view).locator("[aria-controls]")).toHaveCount(0);

    for (const seatNo of expected.keys()) {
      const bubble = await tapSeat(view, seatNo);
      await expect(bubble).toHaveAttribute("aria-hidden", "true");
      await expectNames(`bubble of seat ${seatNo} open`);
      await expect(
        view.locator("[aria-expanded]").and(seatsOf(view)),
      ).toHaveCount(0);
    }
    // The bubble text is not in the accessibility tree.
    await tapSeat(view, second.seatNo);
    expect(
      (await view.locator("body").ariaSnapshot()).includes("· 2 in coda"),
      "the bubble is hidden from screen readers",
    ).toBe(false);
  });
});

// ---- AC8 --------------------------------------------------------------------

const STATUS_TEXT = {
  setup: "In preparazione",
  lobby: "In attesa dei giocatori",
  running: "In corso",
  done: "Finito",
} as const;

function statusChip(page: Page, text: string): Locator {
  return mainOf(page).getByText(text, { exact: true });
}

test.describe("M10-T31 no status chip with the table", () => {
  test("M10-T31-AC8: a running draft and a finished one have no «In corso» / «Finito» chip under the title", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac8", 2);
    const view = playerAt(run, 0).page;
    await openTable(view, run.draftId);
    await expect(headingOf(view)).toBeVisible();
    await expect(statusChip(view, STATUS_TEXT.running)).toHaveCount(0);
    await expect(statusChip(view, STATUS_TEXT.done)).toHaveCount(0);
    await expect(mainOf(view).locator(".badge")).toHaveCount(0);
    await view.screenshot({
      path: "test-results/m10-t31-ac8-running.png",
      fullPage: true,
    });

    // The playgroup page keeps the status of the draft.
    await view.goto(`/g/${run.groupId}`);
    await expect(statusChip(view, STATUS_TEXT.running)).toBeVisible();

    const done = await seedDoneDraft({
      page: await (await openContext()).newPage(),
      openContext,
      prefix: "m10t31_ac8d",
    });
    const doneView = playerAt(done, 0).page;
    await openTable(doneView, done.draftId);
    await expect(tableOf(doneView)).toContainText("Il draft è finito!");
    await expect(headingOf(doneView)).toBeVisible();
    await expect(statusChip(doneView, STATUS_TEXT.done)).toHaveCount(0);
    await expect(statusChip(doneView, STATUS_TEXT.running)).toHaveCount(0);
    await expect(mainOf(doneView).locator(".badge")).toHaveCount(0);
    await doneView.screenshot({
      path: "test-results/m10-t31-ac8-done.png",
      fullPage: true,
    });

    await doneView.goto(`/g/${done.groupId}`);
    await expect(statusChip(doneView, STATUS_TEXT.done)).toBeVisible();
  });

  test("M10-T31-AC8: in setup and in the lobby the chip stays", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t31_ac8_lobby",
      members: 1,
      joinedMembers: 1,
    });
    await page.goto(`/d/${lobby.draftId}`);
    await expect(headingOf(page)).toBeVisible();
    await expect(statusChip(page, STATUS_TEXT.lobby)).toBeVisible();

    // A new draft in the same playgroup is in setup.
    const created = await page.request.post(
      `/api/groups/${encodeURIComponent(lobby.groupId)}/drafts`,
    );
    expect(created.status()).toBe(201);
    const setup = (await created.json()) as { id: string };
    await page.goto(`/d/${setup.id}`);
    await expect(headingOf(page)).toBeVisible();
    await expect(statusChip(page, STATUS_TEXT.setup)).toBeVisible();
  });
});

// ---- AC2 with a real pick ---------------------------------------------------

test.describe("M10-T31 bubble after a pick", () => {
  test("M10-T31-AC2: after a real pick the reloaded table shows the next seat's queue in its bubble", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t31_ac2_pick", 3);
    const viewer = playerAt(run, 0);
    const next = playerAt(run, 1);
    const view = viewer.page;
    // Round 1 passes to seat + 1: the next seat holds 2 packs.
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    const bubble = await tapSeat(view, next.seatNo);
    const lines = await linesOf(bubble);
    expect(lines[0]).toBe(nameOf(next));
    expect(lines[1]).toMatch(
      /^(di turno da \d+ (min|h|g)|pacchetto appena arrivato) · 2 in coda$/,
    );
    await expectLines(await tapSeat(view, viewer.seatNo), ["Tu"], "own");
  });
});
