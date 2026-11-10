import type { Locator, Page, Request, Route } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  getTableViaApi,
  pickViaApi,
  returnToForeground,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M10-T9 part d, Playwright project "dev": the timer
// bar and the pick page (M10-T9-AC22 to AC27, AC30, AC31; D-059, A-061, A-062).
// AC29 is manual (Alex, on his phone). The drafts are seeded through the API
// (fixtures.ts): no request leaves localhost.
//
// Server contract (parts b1, b2, c):
// - GET /pack opens the head pack and adds openedAt, deadline (openedAt +
//   one minute per card, at most 15: M10-T26), durationMs and now (server
//   time). With an open and expired pack it
//   autopicks and answers like a pick.
// - POST /picks and POST /autopick answer {pack: null, picked: {seatPickNo,
//   autopicked}, queued}: no cards of the next pack.
// - POST /autopick {seatPickNo}: 409 {error: "timer_not_expired", deadline,
//   now} before the deadline, 409 {error: "stale_pick"} for an old pick.
//
// UI contract (texts in Italian), page /d/<id>/pick:
// - With a pack, at the top of the page (above «Pacchetto r · Pick p» and
//   the grid), a bar: role="progressbar", aria-label «Tempo per scegliere»,
//   aria-valuemin 0, aria-valuemax = the pack's minutes (15 with the faked
//   timer, M10-T26), aria-valuenow = minutes left (rounded
//   up), aria-valuetext = the visible text: «Hai ancora X minuti», «Hai
//   ancora 1 minuto», at zero «Tempo scaduto: l'app sceglie per te…». The
//   progressbar element is the track; inside it the amber fill,
//   [data-testid="pick-timer-fill"], anchored left: its width over the
//   track's is the time left over the pack's time (durationMs, M10-T26), so it
//   shrinks from the right.
//   Its colour is its computed background-color (amber: hue 25°–50°).
// - The time comes from deadline − now of the server and the time elapsed
//   since the answer, never from the phone's clock.
// - At zero: with a complete selection POST /picks with it (A-061),
//   otherwise POST /autopick {seatPickNo} once. 200 of /autopick: «L'app ha
//   scelto per te.». 409 timer_not_expired: back to the time of the answer,
//   a new try at the new zero. 409 stale_pick: reload without errors.
// - After «Conferma» or an autopick, with queued > 0: «Hai un altro
//   pacchetto (N in coda).» and the button «Apri il prossimo pacchetto»; no
//   cards, no bar, no GET /pack until the tap (polling off). With queued = 0
//   the page goes to the table /d/<id>, or to /d/<id>/pool when the draft
//   is over (M10-T25, D-082). The waiting state «In attesa del prossimo
//   pacchetto», without the bar, stays for a direct entry with no pack.
//
// Time: GET /pack is rewritten with page.route so the pack has the time
// left the test needs; the browser clock is installed (page.clock) and
// moved by the test, never by waiting. POST /autopick is answered by the
// test, or passed to the server when the test needs its real answer.

// Seeding, plus a first load that may wait seconds for the local D1 lock.
test.describe.configure({ timeout: 60_000 });

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const PICK_TIMER_MS = 15 * MINUTE_MS;
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
// A bit more than the polling interval (30 s, D-041).
const MORE_THAN_A_POLL_MS = 65 * SECOND_MS;

const BAR_LABEL = "Tempo per scegliere";
const EXPIRED_TEXT = "Tempo scaduto: l'app sceglie per te…";
const AUTOPICKED_TEXT = "L'app ha scelto per te.";
const NEXT_PACK_BUTTON = "Apri il prossimo pacchetto";
const WAITING_TEXT = "In attesa del prossimo pacchetto";

function timerText(minutes: number): string {
  if (minutes <= 0) {
    return EXPIRED_TEXT;
  }
  return minutes === 1
    ? "Hai ancora 1 minuto"
    : `Hai ancora ${String(minutes)} minuti`;
}

function queueText(queued: number): string {
  return `Hai un altro pacchetto (${String(queued)} in coda).`;
}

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

type DraftShape = {
  players: number;
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
};

const SMALL: DraftShape = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

// 3 players: the upstream seat of seat 0 can pass it a second pack.
const THREE: DraftShape = { ...SMALL, players: 3 };

function seed(
  page: Page,
  openContext: Parameters<typeof seedRunningDraft>[0]["openContext"],
  prefix: string,
  shape: DraftShape,
): Promise<RunningDraft> {
  return seedRunningDraft({ page, openContext, prefix, ...shape });
}

// ---- Locators ---------------------------------------------------------------

function timerBar(page: Page): Locator {
  return page.getByRole("progressbar", { name: BAR_LABEL, exact: true });
}

function timerFill(page: Page): Locator {
  return timerBar(page).getByTestId("pick-timer-fill");
}

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

function gridItem(page: Page, index: number): Locator {
  return gridItems(page).nth(index);
}

function visibleCardImages(page: Page): Locator {
  return page.locator("main img").filter({ visible: true });
}

function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function confirmBar(page: Page): Locator {
  return page.getByTestId("confirm-bar");
}

function button(page: Page, name: string | RegExp): Locator {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

const confirmButton = (page: Page) => button(page, "Conferma");
const nextPackButton = (page: Page) => button(page, NEXT_PACK_BUTTON);
const selectToggle = (page: Page) => button(page, /^(Seleziona|Deseleziona)$/);
const closeCardButton = (page: Page) => button(page, "Chiudi la carta");

function headerText(page: Page, round: number, pick: number): Locator {
  return page
    .getByText(new RegExp(`Pacchetto ${round}\\s*·\\s*Pick ${pick}(?!\\d)`))
    .first();
}

function waitingHeading(page: Page): Locator {
  return page.getByRole("heading", { name: WAITING_TEXT });
}

// M10-T25-AC1 (D-082): after a pick or an autopick with nothing in the
// queue, and the draft not over, the page goes to the table by itself.
async function expectOnTable(page: Page, draftId: string): Promise<void> {
  await expect
    .poll(() => pathnameOf(page.url()), { message: "on the table" })
    .toBe(`/d/${draftId}`);
}

async function selectFromGrid(page: Page, index: number): Promise<void> {
  await expect(gridItem(page, index)).toHaveAttribute("data-selected", "false");
  await gridItem(page, index).click();
  await expect(gridItem(page, index)).toHaveAttribute("data-selected", "true");
}

// The page can send two GET /pack (or /table) at once when it mounts; on
// the local D1 the second write of the pack opening may wait for the
// SQLite lock for seconds, and the page shows the answer of its latest
// request. So the screen is looked at only once every request of that
// path has finished, never after the first answer alone.
const SETTLE_TIMEOUT_MS = 25_000;

async function settleAfter(
  page: Page,
  apiPath: string,
  action: () => Promise<void>,
): Promise<void> {
  const pending = new Set<Request>();
  let seen = 0;
  const matches = (request: Request): boolean =>
    request.method() === "GET" && pathnameOf(request.url()) === apiPath;
  const onRequest = (request: Request): void => {
    if (matches(request)) {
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
    await action();
    await expect
      .poll(() => (seen > 0 ? pending.size : -1), {
        message: `every GET ${apiPath} of the page has an answer`,
        timeout: SETTLE_TIMEOUT_MS,
      })
      .toBe(0);
  } finally {
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onDone);
  }
}

async function openPick(page: Page, draftId: string): Promise<void> {
  await settleAfter(page, `/api/drafts/${draftId}/pack`, async () => {
    await page.goto(`/d/${draftId}/pick`);
  });
  await expect(gridItems(page).first()).toBeVisible();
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

// Width of the fill over the width of the track; a fill not rendered (or
// without a box) counts as 0.
async function fillRatio(page: Page): Promise<number> {
  const track = await boxOf(timerBar(page));
  const fill = await timerFill(page).boundingBox();
  if (fill === null || track.width === 0) {
    return 0;
  }
  return fill.width / track.width;
}

async function expectFillRatio(
  page: Page,
  expected: number,
  what: string,
  tolerance = 0.02,
): Promise<void> {
  await expect
    .poll(() => fillRatio(page), { message: `fill ratio ${what}` })
    .toBeGreaterThanOrEqual(expected - tolerance);
  await expect
    .poll(() => fillRatio(page), { message: `fill ratio ${what}` })
    .toBeLessThanOrEqual(expected + tolerance);
}

// The fill starts at the left edge of the track.
async function expectFillAnchoredLeft(page: Page): Promise<void> {
  const track = await boxOf(timerBar(page));
  const fill = await boxOf(timerFill(page));
  expect(Math.abs(fill.x - track.x), "fill anchored left").toBeLessThanOrEqual(
    1.5,
  );
  expect(fill.x + fill.width).toBeLessThanOrEqual(track.x + track.width + 1);
}

// The bar's text, aria-valuenow and aria-valuetext for `minutes` left;
// aria-valuemax is the pack's minutes (`max`, M10-T26).
async function expectBarAt(
  page: Page,
  minutes: number,
  max = 15,
): Promise<void> {
  const text = timerText(minutes);
  const bar = timerBar(page);
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuemin", "0");
  await expect(bar).toHaveAttribute("aria-valuemax", String(max));
  await expect(bar).toHaveAttribute("aria-valuenow", String(minutes));
  await expect(bar).toHaveAttribute("aria-valuetext", text);
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
}

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageStyle = { getPropertyValue(property: string): string };
type PageElement = {
  parentElement: PageElement | null;
  querySelectorAll(selector: string): ArrayLike<PageElement>;
  contains(other: unknown): boolean;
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
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a };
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

// Amber orange: between orange and amber yellow, saturated, opaque.
function isAmber(colour: Rgba): boolean {
  const { hue, saturation } = hueAndSaturation(colour);
  return colour.a === 1 && hue >= 25 && hue <= 50 && saturation >= 0.6;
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

// The first opaque background-color from the element up; white when none.
async function backgroundBehind(locator: Locator): Promise<string> {
  return locator.evaluate((element) => {
    const view = globalThis as unknown as PageWindow;
    let node = element as unknown as PageElement | null;
    while (node !== null) {
      const colour = view
        .getComputedStyle(node)
        .getPropertyValue("background-color");
      const match = /rgba?\(([^)]*)\)/.exec(colour);
      const parts = match?.[1]?.split(/[,\s/]+/).filter((p) => p !== "") ?? [];
      const alpha = parts[3] === undefined ? 1 : parseFloat(parts[3]);
      if (match !== null && alpha > 0) {
        return colour;
      }
      node = node.parentElement;
    }
    return "rgb(255, 255, 255)";
  });
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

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
      return top !== null && (element as unknown as PageElement).contains(top);
    },
    { x, y },
  );
}

async function expectOnScreen(locator: Locator, what: string): Promise<void> {
  await expect(locator, what).toBeVisible();
  expectInViewport(await boxOf(locator), what);
  expect(await isUncovered(locator), `${what}: not covered`).toBe(true);
}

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

// ---- Server time: GET /pack rewritten ---------------------------------------

// The timer the page receives on GET /pack: `now` is serverNow, `deadline`
// is deadline, `durationMs` the pack's time (default 15 min, M10-T26) and
// openedAt = deadline − durationMs. With `override` set, GET /pack
// answers that body instead (after a real pick, an autopick, …).
type FakeTimer = {
  serverNow: number;
  deadline: number;
  durationMs: number;
  override: unknown;
};

function fakeTimerWithLeft(leftMs: number): FakeTimer {
  const serverNow = Date.now();
  return {
    serverNow,
    deadline: serverNow + leftMs,
    durationMs: PICK_TIMER_MS,
    override: undefined,
  };
}

// Routes of this spec at the end of a test. They are never removed: a
// page.unroute*() while the page still sends requests that fall through to
// the network guard makes Playwright hand the same request to the guard a
// second time, and its route.continue() throws «Route is already handled!».
// Instead, after each test every handler still running is awaited (a
// route.fetch() in flight must not fail the test with «Response has been
// disposed» when the context closes), and from then on the handlers only
// fall back, so every later request goes straight to the guard.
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
  url: string | ((url: URL) => boolean),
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

// GET /pack with or without a query (?peek=1, D-076). A string glob must
// match the whole URL, query included (Playwright 1.65 compiles it to an
// anchored regex), so "**/api/drafts/*/pack" would miss the peek reads: the
// path is matched instead.
function isPackUrl(url: URL): boolean {
  return /^\/api\/drafts\/[^/]+\/pack$/.test(url.pathname);
}

async function fakePackTimer(page: Page, fake: FakeTimer): Promise<void> {
  await routeOn(page, isPackUrl, async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    if (fake.override !== undefined) {
      await route.fulfill({ json: fake.override });
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    if (body.pack === null || body.pack === undefined) {
      await route.fulfill({ response, json: body });
      return;
    }
    await route.fulfill({
      response,
      json: {
        ...body,
        openedAt: fake.deadline - fake.durationMs,
        deadline: fake.deadline,
        durationMs: fake.durationMs,
        now: fake.serverNow,
      },
    });
  });
}

// Installs the fake browser clock, paused, before the first navigation: in
// the page time moves only with advance(), runFor() or resume(), never
// while the page loads. So the time left the test sets is exactly the time
// left on screen, however slow the load, and no 30 s poll fires unless the
// test moves the clock past it.
async function installClock(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + SECOND_MS);
}

// Moves the browser clock and the faked server clock together, one second
// at a time, so a poll in between sees a consistent server time.
async function advance(page: Page, fake: FakeTimer, ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(SECOND_MS, left);
    fake.serverNow += step;
    await page.clock.runFor(step);
    left -= step;
  }
}

// ---- Requests ---------------------------------------------------------------

type Seen = { requests: Request[] };

function watchRequests(
  page: Page,
  draftId: string,
  method: "GET" | "POST",
  suffix: string,
): Seen {
  const seen: Seen = { requests: [] };
  const path = `/api/drafts/${draftId}${suffix}`;
  page.on("request", (request) => {
    if (request.method() === method && pathnameOf(request.url()) === path) {
      seen.requests.push(request);
    }
  });
  return seen;
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at ${String(index)}`);
  }
  return item;
}

// The query of a request: "" for a plain GET /pack (the link, the tap),
// "?peek=1" for a read that must not open a pack (D-076).
function searchOf(request: Request): string {
  return new URL(request.url()).search;
}

// Every GET /pack seen since `from` (at least one) is a peek.
async function expectOnlyPeeks(
  seen: Seen,
  from: number,
  what: string,
): Promise<void> {
  await expect
    .poll(() => seen.requests.length, { message: `${what}: a GET /pack` })
    .toBeGreaterThan(from);
  expect(
    seen.requests.slice(from).map(searchOf),
    `${what}: every GET /pack is a peek`,
  ).toEqual(seen.requests.slice(from).map(() => "?peek=1"));
}

type TableSeatWithDeadline = TableBody["seats"][number] & {
  deadline: number | null;
};

// The deadline GET /table gives for a seat (M10-T9-AC28), from the server:
// page.request is not routed by page.route. null: the seat's head pack is
// not open.
async function seatDeadline(
  page: Page,
  draftId: string,
  seatNo: number,
): Promise<number | null> {
  const table: TableBody = await getTableViaApi(page, draftId);
  const seats = table.seats as TableSeatWithDeadline[];
  const seat = seats.find((s) => s.seatNo === seatNo);
  if (seat === undefined) {
    throw new Error(`no seat ${String(seatNo)} on the table`);
  }
  expect(seat, `seat ${String(seatNo)} has a deadline field`).toHaveProperty(
    "deadline",
  );
  return seat.deadline;
}

type Gate = { opened: Promise<void>; open: () => void };

function gate(): Gate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

type AutopickHandler = (call: number, route: Route) => Promise<void>;

// Routes POST /autopick to `handler`, with the number of the call (1, 2, …).
async function routeAutopick(
  page: Page,
  handler: AutopickHandler,
): Promise<Request[]> {
  const calls: Request[] = [];
  await routeOn(page, "**/api/drafts/*/autopick", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    calls.push(route.request());
    await handler(calls.length, route);
  });
  return calls;
}

function pickedBody(seatPickNo: number, autopicked: boolean, queued: number) {
  return { pack: null, picked: { seatPickNo, autopicked }, queued };
}

// ---- AC22 -------------------------------------------------------------------

test.describe("M10-T9 timer bar", () => {
  test("M10-T9-AC22: at the top of the pick page an amber progressbar «Tempo per scegliere», full at the opening, «Hai ancora 15 minuti», that shrinks from the right", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac22_full", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(PICK_TIMER_MS);
    await fakePackTimer(view, fake);
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 15);
    await expectFillRatio(view, 1, "at the opening");
    await expectFillAnchoredLeft(view);

    // At the top of the page: above the heading and the grid.
    const bar = await boxOf(timerBar(view));
    const heading = await boxOf(headerText(view, 1, 1));
    const firstCard = await boxOf(gridItem(view, 0));
    expect(bar.y, "bar above the heading").toBeLessThanOrEqual(heading.y);
    expect(bar.y + bar.height, "bar above the grid").toBeLessThanOrEqual(
      firstCard.y,
    );
    expectInViewport(bar, "the bar");

    // Amber orange fill.
    const fillColour = requireColour(
      await computedStyle(timerFill(view), "background-color"),
      "fill background-color",
    );
    expect(
      isAmber(fillColour),
      `amber fill: ${JSON.stringify(fillColour)}`,
    ).toBe(true);
    await view.screenshot({ path: "test-results/m10-t9-ac22-full.png" });

    // A minute later: «Hai ancora 14 minuti», the fill shorter on the right,
    // still from the left edge.
    const before = await boxOf(timerFill(view));
    await advance(view, fake, MINUTE_MS);
    await expectBarAt(view, 14);
    await expectFillRatio(view, 14 / 15, "after a minute");
    await expectFillAnchoredLeft(view);
    const after = await boxOf(timerFill(view));
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.x + after.width).toBeLessThan(before.x + before.width);
  });

  test("M10-T9-AC22: with 61 s left «Hai ancora 2 minuti», one second later «Hai ancora 1 minuto», empty at zero", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac22_last", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(61 * SECOND_MS);
    await fakePackTimer(view, fake);
    const release = gate();
    await routeAutopick(view, async (_call, route) => {
      await release.opened;
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 2);
    await expectFillRatio(view, 61 / 900, "with 61 s left", 0.01);

    await advance(view, fake, SECOND_MS);
    await expectBarAt(view, 1);
    await view.screenshot({ path: "test-results/m10-t9-ac22-one-minute.png" });

    // Zero: the bar empty, 0 minutes, the expired text.
    await advance(view, fake, MINUTE_MS + SECOND_MS);
    await expect(timerBar(view)).toHaveAttribute("aria-valuenow", "0");
    await expect(timerBar(view)).toHaveAttribute(
      "aria-valuetext",
      EXPIRED_TEXT,
    );
    await expect
      .poll(async () => (await timerFill(view).boundingBox())?.width ?? 0, {
        message: "fill width at zero",
      })
      .toBeLessThanOrEqual(1);
    const autopicked = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/autopick`,
    );
    release.open();
    // The test ends only after the autopick is answered.
    expect((await autopicked).status()).toBe(200);
  });
});

// ---- AC23 -------------------------------------------------------------------

// Shifts the page's wall clock (Date) by `offsetMs`; performance.now() stays.
function shiftDateScript(offsetMs: number): string {
  return `(() => {
    const offset = ${String(offsetMs)};
    const RealDate = Date;
    class ShiftedDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) {
          super(RealDate.now() + offset);
        } else {
          super(...args);
        }
      }
      static now() {
        return RealDate.now() + offset;
      }
    }
    globalThis.Date = ShiftedDate;
  })();`;
}

test.describe("M10-T9 server time", () => {
  test("M10-T9-AC23: with the phone one hour ahead or behind, the bar and the number are the same: 10 minutes left by the server give «Hai ancora 10 minuti»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac23", SMALL);
    const player = playerAt(run, 0);
    const context = player.page.context();
    const ratios: number[] = [];

    for (const offset of [0, HOUR_MS, -HOUR_MS]) {
      const view = await context.newPage();
      await view.addInitScript(shiftDateScript(offset));
      const fake = fakeTimerWithLeft(10 * MINUTE_MS);
      await fakePackTimer(view, fake);
      const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");

      await openPick(view, run.draftId);
      // The shift is in place.
      const phoneNow = await view.evaluate<number>("Date.now()");
      expect(Math.abs(phoneNow - Date.now() - offset)).toBeLessThan(MINUTE_MS);
      await expectBarAt(view, 10);
      await expectFillRatio(view, 10 / 15, `phone clock ${String(offset)} ms`);
      ratios.push(await fillRatio(view));
      expect(autopicks.requests, "no autopick").toHaveLength(0);
      await expect(view.getByText(EXPIRED_TEXT)).toHaveCount(0);
      await view.screenshot({
        path: `test-results/m10-t9-ac23-offset-${String(offset / HOUR_MS)}h.png`,
      });
      await view.close();
    }
    const [first, ...others] = ratios;
    for (const ratio of others) {
      expect(ratio).toBeCloseTo(first ?? -1, 1);
    }
  });
});

// ---- AC24 -------------------------------------------------------------------

test.describe("M10-T9 at zero", () => {
  test("M10-T9-AC24: without a selection, at zero «Tempo scaduto: l'app sceglie per te…» and POST /autopick once; with 200 «L'app ha scelto per te.»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac24_auto", SMALL);
    const view = playerAt(run, 0).page;
    // A second pack waits: after the autopick the page stays and shows the
    // text (with nothing in the queue it goes to the table, M10-T25-AC1).
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const release = gate();
    const autopicks = await routeAutopick(view, async (_call, route) => {
      await release.opened;
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 1) });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 1);
    expect(autopicks).toHaveLength(0);

    await advance(view, fake, 6 * SECOND_MS);
    await expect(view.getByText(EXPIRED_TEXT).first()).toBeVisible();
    await expect.poll(() => autopicks.length).toBe(1);
    expect(autopicks[0]?.postDataJSON()).toEqual({ seatPickNo: 1 });
    await view.screenshot({ path: "test-results/m10-t9-ac24-expired.png" });

    // Still one call while the answer is on its way.
    await advance(view, fake, 5 * SECOND_MS);
    expect(autopicks).toHaveLength(1);

    release.open();
    await expect(
      view.getByText(AUTOPICKED_TEXT, { exact: true }),
    ).toBeVisible();
    await expect(view.getByRole("alert")).toHaveCount(0);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
    await view.screenshot({ path: "test-results/m10-t9-ac24-autopicked.png" });

    // Never a second autopick, also after the polls.
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(autopicks).toHaveLength(1);
  });

  test("M10-T9-AC24: with a complete selection not confirmed, at zero the page sends it with POST /picks (A-061) and no autopick", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac24_sel", THREE);
    const view = playerAt(run, 0).page;
    // A second pack waits: the answer says 1 in the queue.
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");
    const release = gate();
    const sent: Request[] = [];
    await routeOn(view, "**/api/drafts/*/picks", async (route) => {
      sent.push(route.request());
      await release.opened;
      await route.continue();
    });
    await installClock(view);

    await openPick(view, run.draftId);
    const chosenName = await gridItem(view, 2)
      .locator("img")
      .getAttribute("alt");
    await selectFromGrid(view, 2);

    await advance(view, fake, 6 * SECOND_MS);
    await expect(view.getByText(EXPIRED_TEXT).first()).toBeVisible();
    await expect.poll(() => sent.length).toBe(1);
    const body = sent[0]?.postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body.seatPickNo).toBe(1);
    expect(body.cardIdxs).toHaveLength(1);

    release.open();
    // The confirmed pick: the next pack waits behind its button.
    await expect(view.getByText(queueText(1), { exact: true })).toBeVisible();
    await expect(nextPackButton(view)).toBeVisible();
    expect(autopicks.requests, "no POST /autopick").toHaveLength(0);
    await expect(view.getByRole("alert")).toHaveCount(0);

    // The card sent was the one selected.
    const pool = (await (
      await view.request.get(`/api/drafts/${run.draftId}/pool`)
    ).json()) as { cards: { cardIdx: number; name: string }[] };
    expect(pool.cards.map((card) => card.name)).toEqual([chosenName]);
    expect(pool.cards.map((card) => card.cardIdx)).toEqual(body.cardIdxs);
  });

  test("M10-T9-AC24: with Pick 2 and only one card selected, at zero the page calls POST /autopick, not POST /picks", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac24_half", {
      players: 2,
      packsPerPlayer: 1,
      packSize: 6,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = await routeAutopick(view, async (_call, route) => {
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await selectFromGrid(view, 0);

    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);
    expect(autopicks[0]?.postDataJSON()).toEqual({ seatPickNo: 1 });
    // Nothing in the queue: the table (M10-T25-AC1).
    await expectOnTable(view, run.draftId);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
  });

  test("M10-T9-AC24: a 409 timer_not_expired realigns the bar with deadline and now of the answer and tries again at the new zero", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac24_early", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(view, async (call, route) => {
      if (call === 1) {
        // The server still has 30 s.
        fake.deadline = fake.serverNow + 30 * SECOND_MS;
        await route.fulfill({
          status: 409,
          json: {
            error: "timer_not_expired",
            deadline: fake.deadline,
            now: fake.serverNow,
          },
        });
        return;
      }
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    // Back to the server's time: 30 s, «Hai ancora 1 minuto», no error.
    await expectBarAt(view, 1);
    await expect(view.getByRole("alert")).toHaveCount(0);
    await advance(view, fake, 27 * SECOND_MS);
    expect(autopicks, "no new try before the new zero").toHaveLength(1);

    await advance(view, fake, 5 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(2);
    expect(autopicks[1]?.postDataJSON()).toEqual({ seatPickNo: 1 });
    // Nothing in the queue: the table (M10-T25-AC1).
    await expectOnTable(view, run.draftId);
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(autopicks).toHaveLength(2);
  });

  test("M10-T9-AC24 M10-T9-AC30: a 409 stale_pick reloads with peek, without errors: «Apri il prossimo pacchetto», no cards, no bar, the next pack not opened; the tap opens it with 15 minutes (D-076)", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac24_stale", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const release = gate();
    // The real server answers: the pick was made elsewhere meanwhile.
    const autopicks = await routeAutopick(view, async (_call, route) => {
      await release.opened;
      await route.continue();
    });
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    const staleAnswer = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/autopick`,
    );
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    // Pick 1 made from another device; the next pack is not opened.
    await pickViaApi(view, run.draftId);
    const readsBefore = packReads.requests.length;
    release.open();
    const answer = await staleAnswer;
    expect(answer.status()).toBe(409);
    expect(((await answer.json()) as { error: string }).error).toBe(
      "stale_pick",
    );

    // The reload reads with peek: the next pack waits behind its button.
    await expect
      .poll(() => packReads.requests.length)
      .toBeGreaterThan(readsBefore);
    await expectNextPackState(view, 1);
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expect(view.getByText(/errore/i)).toHaveCount(0);
    await expectOnlyPeeks(packReads, readsBefore, "after the 409");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();

    // No poll opens it either.
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    await expectNextPackState(view, 1);
    await expectOnlyPeeks(packReads, readsBefore, "after a poll");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();
    expect(autopicks).toHaveLength(1);

    // The tap opens pick 2 with a plain GET /pack: 15 minutes from the tap.
    fake.deadline = fake.serverNow + PICK_TIMER_MS;
    const readsBeforeTap = packReads.requests.length;
    await view.clock.resume();
    await nextPackButton(view).click();
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(4);
    await expectBarAt(view, 15);
    const tapReads = packReads.requests.slice(readsBeforeTap);
    expect(tapReads.length, "the tap reads the pack").toBeGreaterThan(0);
    expect(searchOf(at(tapReads, 0)), "the tap opens the pack: no peek").toBe(
      "",
    );
    const deadline = await seatDeadline(view, run.draftId, player.seatNo);
    expect(deadline, "the server opened pick 2").not.toBeNull();
    expect(autopicks).toHaveLength(1);
  });
});

// ---- AC25 -------------------------------------------------------------------

// The «next pack» state: the text, the button, no cards and no bar.
async function expectNextPackState(page: Page, queued: number): Promise<void> {
  await expect(
    page.getByText(queueText(queued), { exact: true }),
  ).toBeVisible();
  await expect(nextPackButton(page)).toBeVisible();
  await expect(gridItems(page)).toHaveCount(0);
  await expect(visibleCardImages(page)).toHaveCount(0);
  await expect(frameOf(page)).toHaveCount(0);
  await expect(timerBar(page)).toHaveCount(0);
  await expect(waitingHeading(page)).toHaveCount(0);
}

test.describe("M10-T9 next pack", () => {
  test("M10-T9-AC25: after «Conferma» with a pack in the queue «Hai un altro pacchetto (1 in coda).» and «Apri il prossimo pacchetto», no cards and no GET /pack until the tap; the tap opens it with a full timer (M10-T26: 4 minutes for 4 cards)", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_next", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 5, 5);
    await selectFromGrid(view, 0);
    const answered = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(view).click();
    const picked = (await (await answered).json()) as {
      pack: null;
      queued: number;
    };
    expect(picked).toMatchObject({ pack: null, queued: 1 });
    const readsAfterPick = packReads.requests.length;

    await expectNextPackState(view, 1);
    await view.screenshot({ path: "test-results/m10-t9-ac25-next.png" });

    // No poll opens the pack behind the user's back.
    await view.clock.runFor(MORE_THAN_A_POLL_MS);
    await expectNextPackState(view, 1);
    expect(packReads.requests.length, "no GET /pack before the tap").toBe(
      readsAfterPick,
    );

    // The tap opens the pack: pick 2, its 4 cards, nothing selected, a full
    // timer of 4 minutes (one per card, M10-T26).
    await view.clock.resume();
    const opened = view.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/pack`,
    );
    await nextPackButton(view).click();
    const body = (await (await opened).json()) as {
      seatPickNo: number;
      deadline: number;
      now: number;
    };
    expect(body.seatPickNo).toBe(2);
    expect(body.deadline - body.now).toBeGreaterThan(4 * MINUTE_MS - MINUTE_MS);
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(4);
    await expect(view.locator('main button[data-selected="true"]')).toHaveCount(
      0,
    );
    await expectBarAt(view, 4, 4);
    await expect(nextPackButton(view)).toHaveCount(0);
  });

  test("M10-T9-AC25: with two packs left in the queue the page says «Hai un altro pacchetto (2 in coda).»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_two", THREE);
    const view = playerAt(run, 0).page;
    const last = upstreamOfFirst(run);
    // Seat 2 passes its pack to seat 0, seat 1 passes its pack to seat 2,
    // seat 2 passes it on to seat 0: three packs at seat 0.
    await pickViaApi(last.page, run.draftId);
    await pickViaApi(playerAt(run, 1).page, run.draftId);
    await pickViaApi(last.page, run.draftId);

    await openPick(view, run.draftId);
    await selectFromGrid(view, 0);
    await confirmButton(view).click();
    await expectNextPackState(view, 2);
  });

  // M10-T25-AC1 (D-082): after «Conferma» with nothing in the queue the page
  // goes to the table. The waiting state stays for a direct entry.
  test("M10-T9-AC25 M10-T9-AC27: after «Conferma» with nothing in the queue the page goes to the table (M10-T25-AC1); the waiting state, opened directly, has no bar and no «Apri il prossimo pacchetto»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_wait", THREE);
    const view = playerAt(run, 0).page;

    await openPick(view, run.draftId);
    await expect(timerBar(view)).toBeVisible();
    await selectFromGrid(view, 0);
    await confirmButton(view).click();
    await expectOnTable(view, run.draftId);

    await view.goto(`/d/${run.draftId}/pick`);
    await expect(waitingHeading(view)).toBeVisible();
    await expect(timerBar(view)).toHaveCount(0);
    await expect(nextPackButton(view)).toHaveCount(0);
    await expect(view.getByText(/Hai un altro pacchetto/)).toHaveCount(0);
    await expect(visibleCardImages(view)).toHaveCount(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/m10-t9-ac25-waiting.png" });
  });

  test("M10-T9-AC25: after an autopick with a pack in the queue «L'app ha scelto per te.», «Hai un altro pacchetto (1 in coda).» and the button, no cards", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_auto", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(view, async (_call, route) => {
      // The server's state follows: pick 1 is made, one pack is left.
      await pickViaApi(view, run.draftId);
      await route.fulfill({ json: pickedBody(1, true, 1) });
    });
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await expect(
      view.getByText(AUTOPICKED_TEXT, { exact: true }),
    ).toBeVisible();
    await expectNextPackState(view, 1);
    const readsAfter = packReads.requests.length;
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(packReads.requests.length, "no GET /pack before the tap").toBe(
      readsAfter,
    );
    await view.screenshot({ path: "test-results/m10-t9-ac25-autopicked.png" });

    // The tap opens pack 2: the server writes a new opened_at then, so the
    // fake deadline starts its 15 minutes at the tap.
    fake.deadline = fake.serverNow + PICK_TIMER_MS;
    await view.clock.resume();
    await nextPackButton(view).click();
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(4);
    await expectBarAt(view, 15);
  });

  test("M10-T9-AC25: when GET /pack finds the timer expired and answers like a pick, the page shows the autopick and the next pack behind its button", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_get", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    // The server state: pick 1 made by the app, one pack left.
    await pickViaApi(view, run.draftId);
    const fake = fakeTimerWithLeft(PICK_TIMER_MS);
    fake.override = pickedBody(1, true, 1);
    await fakePackTimer(view, fake);

    await view.goto(`/d/${run.draftId}/pick`);
    await expect(
      view.getByText(AUTOPICKED_TEXT, { exact: true }),
    ).toBeVisible();
    await expectNextPackState(view, 1);

    fake.override = undefined;
    await nextPackButton(view).click();
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(4);
  });

  test("M10-T9-AC25: entering the pick page from the table («Scegli le carte») or from the home («Scegli») opens the head pack, with the bar", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac25_enter", SMALL);
    const view = playerAt(run, 0).page;
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");

    // From the table.
    await view.goto(`/d/${run.draftId}`);
    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await view
        .getByRole("link", { name: "Scegli le carte", exact: true })
        .click();
      await view.waitForURL(`**/d/${run.draftId}/pick`);
    });
    await expect(gridItems(view)).toHaveCount(5);
    await expectBarAt(view, 5, 5);
    expect(packReads.requests.length).toBeGreaterThan(0);
    await expect(nextPackButton(view)).toHaveCount(0);

    // From the home.
    await view.goto("/");
    const reads = packReads.requests.length;
    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await view.getByRole("link", { name: "Scegli", exact: true }).click();
      await view.waitForURL(`**/d/${run.draftId}/pick`);
    });
    await expect(gridItems(view)).toHaveCount(5);
    await expectBarAt(view, 5, 5);
    expect(packReads.requests.length).toBeGreaterThan(reads);
    await expect(nextPackButton(view)).toHaveCount(0);
  });
});

// ---- AC30 -------------------------------------------------------------------

// The waiting state: «Conferma» on the last pack in hand goes to the table
// (M10-T25-AC1), then the pick page opened directly waits.
async function confirmToWaiting(page: Page, draftId: string): Promise<void> {
  await selectFromGrid(page, 0);
  await confirmButton(page).click();
  await expectOnTable(page, draftId);
  await settleAfter(page, `/api/drafts/${draftId}/pack`, async () => {
    await page.goto(`/d/${draftId}/pick`);
  });
  await expect(waitingHeading(page)).toBeVisible();
  await expect(timerBar(page)).toHaveCount(0);
}

// Moves the paused browser clock past a 30 s poll and waits for its reads.
async function pastAPoll(page: Page, draftId: string): Promise<void> {
  await settleAfter(page, `/api/drafts/${draftId}/pack`, async () => {
    await page.clock.runFor(MORE_THAN_A_POLL_MS);
  });
}

// The tap on «Apri il prossimo pacchetto»: one plain GET /pack (no peek)
// that opens pick `pick` with its cards and a full timer: one minute per card (M10-T26).
async function tapOpensPick(
  page: Page,
  seen: Seen,
  pick: number,
  cards: number,
): Promise<void> {
  const from = seen.requests.length;
  await page.clock.resume();
  await nextPackButton(page).click();
  await expect(headerText(page, 1, pick)).toBeVisible();
  await expect(gridItems(page)).toHaveCount(cards);
  await expectBarAt(page, cards, cards);
  const reads = seen.requests.slice(from);
  expect(reads.length, "the tap reads the pack").toBeGreaterThan(0);
  expect(searchOf(at(reads, 0)), "the tap opens the pack: no peek").toBe("");
}

test.describe("M10-T9 no pack opens without a tap (D-076)", () => {
  test("M10-T9-AC30: a 409 stale_pick on «Conferma» reloads with peek: «Hai un altro pacchetto (1 in coda).», no cards, no bar, open_pick_no not moved; the tap opens it", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_stale", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 5, 5);
    // Pick 1 made from another device; this page still shows it.
    await pickViaApi(view, run.draftId);
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();

    await selectFromGrid(view, 0);
    const readsBefore = packReads.requests.length;
    const stale = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(view).click();
    const answer = await stale;
    expect(answer.status()).toBe(409);
    expect(((await answer.json()) as { error: string }).error).toBe(
      "stale_pick",
    );

    await expectNextPackState(view, 1);
    await expect(view.getByRole("alert")).toHaveCount(0);
    await expectOnlyPeeks(packReads, readsBefore, "the reload after the 409");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();
    await view.screenshot({ path: "test-results/m10-t9-ac30-stale.png" });

    await tapOpensPick(view, packReads, 2, 4);
    expect(await seatDeadline(view, run.draftId, player.seatNo)).not.toBeNull();
  });

  test("M10-T9-AC30: on the waiting screen the 30 s poll, with peek, shows «Apri il prossimo pacchetto» when a pack arrives and does not open it", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_wait_poll", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await confirmToWaiting(view, run.draftId);
    const readsBefore = packReads.requests.length;

    // A poll with nothing in the queue: still waiting.
    await pastAPoll(view, run.draftId);
    await expect(waitingHeading(view)).toBeVisible();
    await expectOnlyPeeks(packReads, readsBefore, "poll while waiting");

    // The upstream seat passes a pack: the next poll shows the button.
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    await pastAPoll(view, run.draftId);
    await expectNextPackState(view, 1);
    await expectOnlyPeeks(packReads, readsBefore, "poll with a pack");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();
    await view.screenshot({ path: "test-results/m10-t9-ac30-arrived.png" });

    // More polls do not open it.
    await pastAPoll(view, run.draftId);
    await expectNextPackState(view, 1);
    await expectOnlyPeeks(packReads, readsBefore, "later polls");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();

    await tapOpensPick(view, packReads, 2, 4);
    expect(await seatDeadline(view, run.draftId, player.seatNo)).not.toBeNull();
  });

  test("M10-T9-AC30: on the waiting screen the return to the foreground reads with peek and shows the button, not the pack", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_wait_fg", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await confirmToWaiting(view, run.draftId);
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);

    const readsBefore = packReads.requests.length;
    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await returnToForeground(view);
    });
    await expectNextPackState(view, 1);
    await expectOnlyPeeks(packReads, readsBefore, "back in the foreground");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();

    await tapOpensPick(view, packReads, 2, 4);
  });

  test("M10-T9-AC30: a pack on screen picked from another device: the poll, with peek, shows the button instead of opening the next pack", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_other", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    const readsBefore = packReads.requests.length;

    // A poll while the pack runs: the same pack, still with its bar.
    await pastAPoll(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(5);
    await expect(timerBar(view)).toBeVisible();
    await expectOnlyPeeks(packReads, readsBefore, "poll on a running pack");

    // Pick 1 made on another device.
    await pickViaApi(view, run.draftId);
    await pastAPoll(view, run.draftId);
    await expectNextPackState(view, 1);
    await expectOnlyPeeks(packReads, readsBefore, "poll after the pick");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();

    await tapOpensPick(view, packReads, 2, 4);
  });

  test("M10-T9-AC30: a pack already opened on another device and running is shown, with its bar, by the poll on the waiting screen", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_elsew", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await confirmToWaiting(view, run.draftId);
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    // Another device of the same player opens pick 2 (plain GET /pack).
    const opened = await getPackViaApi(view, run.draftId);
    expect(opened.pack).not.toBeNull();
    const deadline = await seatDeadline(view, run.draftId, player.seatNo);
    expect(deadline).not.toBeNull();

    const readsBefore = packReads.requests.length;
    await pastAPoll(view, run.draftId);
    await expect(headerText(view, 1, 2)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(4);
    await expect(timerBar(view)).toBeVisible();
    await expect(nextPackButton(view)).toHaveCount(0);
    await expect(waitingHeading(view)).toHaveCount(0);
    await expectOnlyPeeks(packReads, readsBefore, "poll");
    // The peek did not move the timer.
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBe(deadline);
  });

  test("M10-T9-AC30: entering with the link sends GET /pack without peek and opens the head pack, also with more packs in the queue (M10-T9-AC25)", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9e_link", THREE);
    const player = playerAt(run, 0);
    const view = player.page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    expect(await seatDeadline(view, run.draftId, player.seatNo)).toBeNull();
    const packReads = watchRequests(view, run.draftId, "GET", "/pack");
    await installClock(view);

    await openPick(view, run.draftId);
    await expect(headerText(view, 1, 1)).toBeVisible();
    await expect(gridItems(view)).toHaveCount(5);
    await expectBarAt(view, 5, 5);
    await expect(nextPackButton(view)).toHaveCount(0);
    expect(packReads.requests.length).toBeGreaterThan(0);
    expect(
      searchOf(at(packReads.requests, 0)),
      "the link opens the pack: no peek",
    ).toBe("");
    expect(await seatDeadline(view, run.draftId, player.seatNo)).not.toBeNull();
  });
});

// ---- AC31 -------------------------------------------------------------------

// The 30 s poll (D-041), the first one 30 s after the page mounts.
const POLL_MS = 30 * SECOND_MS;

// What a peek of the real server answers when the head pack is past its
// deadline (D-076): no pack, the packs waiting, the head pack included.
const EXPIRED_PEEK = { pack: null, queued: 1 };

// Answers the next GET /pack?peek=1 with `body`, once; the other reads go
// on to fakePackTimer (registered before, so it runs after this route).
// Resolves when the answer has been given.
async function answerNextPeek(page: Page, body: unknown): Promise<Gate> {
  const served = gate();
  let used = false;
  await routeOn(page, isPackUrl, async (route) => {
    const request = route.request();
    if (used || request.method() !== "GET" || searchOf(request) !== "?peek=1") {
      await route.fallback();
      return;
    }
    used = true;
    await route.fulfill({ json: body });
    served.open();
  });
  return served;
}

// Runs a few tasks of the page (MessageChannel, which page.clock does not
// fake), so the page has used an answer it already received before the
// test moves the clock again.
async function flushPageTasks(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve(undefined);
        channel.port2.postMessage(null);
      });
    }
  })()`);
}

// Moves the clock past the first poll, whose peek gets EXPIRED_PEEK, and
// waits until the page has the answer.
async function pollAnsweredExpired(
  page: Page,
  draftId: string,
  fake: FakeTimer,
  peek: Gate,
  ms: number,
): Promise<void> {
  await settleAfter(page, `/api/drafts/${draftId}/pack`, async () => {
    await advance(page, fake, ms);
  });
  await peek.opened;
  await flushPageTasks(page);
}

test.describe("M10-T9 a poll at the zero (A-061, D-076)", () => {
  test("M10-T9-AC31: the poll answers {pack: null} 2 s before the local zero, with a complete selection: exactly one POST /picks with the selected card and no POST /autopick", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_pk_sel", SMALL);
    const view = playerAt(run, 0).page;
    // The local zero comes 2 s after the first poll.
    const fake = fakeTimerWithLeft(POLL_MS + 2 * SECOND_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");
    await installClock(view);

    await openPick(view, run.draftId);
    const chosenName = await gridItem(view, 2)
      .locator("img")
      .getAttribute("alt");
    await selectFromGrid(view, 2);
    expect(picks.requests).toHaveLength(0);

    // The poll reaches the server just after its deadline: {pack: null}.
    await pollAnsweredExpired(view, run.draftId, fake, peek, POLL_MS);

    // Past the local zero: the selection was sent, once.
    await advance(view, fake, 5 * SECOND_MS);
    await expect
      .poll(() => picks.requests.length, {
        message: "the complete selection is sent with POST /picks",
      })
      .toBe(1);
    const body = at(picks.requests, 0).postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body.seatPickNo).toBe(1);
    expect(body.cardIdxs).toHaveLength(1);
    await expect(view.getByRole("alert")).toHaveCount(0);

    // The card picked is the one selected.
    const pool = (await (
      await view.request.get(`/api/drafts/${run.draftId}/pool`)
    ).json()) as { cards: { cardIdx: number; name: string }[] };
    expect(pool.cards.map((card) => card.name)).toEqual([chosenName]);
    expect(pool.cards.map((card) => card.cardIdx)).toEqual(body.cardIdxs);

    // Never a second call, also after more polls.
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(picks.requests, "one POST /picks").toHaveLength(1);
    expect(autopicks.requests, "no POST /autopick").toHaveLength(0);
  });

  test("M10-T9-AC31: the poll answers {pack: null} 2 s before the local zero, without a selection: exactly one POST /autopick and no POST /picks", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_pk_auto", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(POLL_MS + 2 * SECOND_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = await routeAutopick(view, async (_call, route) => {
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    expect(autopicks).toHaveLength(0);

    await pollAnsweredExpired(view, run.draftId, fake, peek, POLL_MS);

    await advance(view, fake, 5 * SECOND_MS);
    await expect
      .poll(() => autopicks.length, { message: "POST /autopick, as at zero" })
      .toBe(1);
    expect(at(autopicks, 0).postDataJSON()).toEqual({ seatPickNo: 1 });
    // Nothing in the queue: the table (M10-T25-AC1).
    await expectOnTable(view, run.draftId);
    await expect(view.getByRole("alert")).toHaveCount(0);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(autopicks, "one POST /autopick").toHaveLength(1);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
  });

  test("M10-T9-AC31: the local zero already sent the complete selection and POST /picks is in flight when the poll answers {pack: null}: still exactly one call", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_fly_p", SMALL);
    const view = playerAt(run, 0).page;
    // The local zero 5 s before the first poll.
    const fake = fakeTimerWithLeft(POLL_MS - 5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");
    const release = gate();
    const sent: Request[] = [];
    await routeOn(view, "**/api/drafts/*/picks", async (route) => {
      sent.push(route.request());
      await release.opened;
      await route.continue();
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await selectFromGrid(view, 0);

    // The local zero: the selection goes out and waits for its answer.
    await advance(view, fake, POLL_MS - 4 * SECOND_MS);
    await expect.poll(() => sent.length).toBe(1);

    // The poll answers {pack: null} while POST /picks is in flight.
    await pollAnsweredExpired(view, run.draftId, fake, peek, 5 * SECOND_MS);
    await advance(view, fake, 5 * SECOND_MS);
    expect(sent, "no second call while the first is in flight").toHaveLength(1);

    const answered = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    release.open();
    expect((await answered).status()).toBe(200);
    await flushPageTasks(view);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(sent, "one POST /picks").toHaveLength(1);
    expect(autopicks.requests, "no POST /autopick").toHaveLength(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
  });

  test("M10-T9-AC31: the local zero already asked for the autopick and it is in flight when the poll answers {pack: null}: still exactly one call", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_fly_a", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(POLL_MS - 5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const release = gate();
    const autopicks = await routeAutopick(view, async (_call, route) => {
      await release.opened;
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);

    await advance(view, fake, POLL_MS - 4 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await pollAnsweredExpired(view, run.draftId, fake, peek, 5 * SECOND_MS);
    await advance(view, fake, 5 * SECOND_MS);
    expect(
      autopicks,
      "no second call while the first is in flight",
    ).toHaveLength(1);

    release.open();
    // Nothing in the queue: the table (M10-T25-AC1).
    await expectOnTable(view, run.draftId);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(autopicks, "one POST /autopick").toHaveLength(1);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
  });
});

// The deadline between two ticks of the page's 1 s timer (from the mount):
// 4.5 s left at the opening, the tick at 4 s still shows 0.5 s, the next
// tick (the local zero) comes at 5 s. At 4.8 s the deadline has passed by
// 300 ms and the zero has not fired yet.
const BETWEEN_TICKS_LEFT_MS = 4_500;
const AFTER_DEADLINE_MS = 4_800;

// Moves the clock to `AFTER_DEADLINE_MS`, then a return to the foreground
// (visibilitychange) sends a peek, answered with EXPIRED_PEEK.
async function peekJustAfterDeadline(
  page: Page,
  draftId: string,
  fake: FakeTimer,
  peek: Gate,
): Promise<void> {
  await advance(page, fake, AFTER_DEADLINE_MS);
  await settleAfter(page, `/api/drafts/${draftId}/pack`, async () => {
    await returnToForeground(page);
  });
  await peek.opened;
  await flushPageTasks(page);
}

test.describe("M10-T9 a peek between the deadline and the zero tick", () => {
  test("M10-T9-AC31: a peek {pack: null} 300 ms after the deadline, before the next 1 s tick, with a complete selection: exactly one POST /picks with the selected card and no POST /autopick", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_tick_s", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(BETWEEN_TICKS_LEFT_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");
    await installClock(view);

    await openPick(view, run.draftId);
    const chosenName = await gridItem(view, 1)
      .locator("img")
      .getAttribute("alt");
    await selectFromGrid(view, 1);

    await peekJustAfterDeadline(view, run.draftId, fake, peek);

    // Past the next tick: the selection was sent, once.
    await advance(view, fake, 5 * SECOND_MS);
    await expect
      .poll(() => picks.requests.length, {
        message: "the complete selection is sent with POST /picks",
      })
      .toBe(1);
    const body = at(picks.requests, 0).postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body.seatPickNo).toBe(1);
    expect(body.cardIdxs).toHaveLength(1);
    const pool = (await (
      await view.request.get(`/api/drafts/${run.draftId}/pool`)
    ).json()) as { cards: { cardIdx: number; name: string }[] };
    expect(pool.cards.map((card) => card.name)).toEqual([chosenName]);
    expect(pool.cards.map((card) => card.cardIdx)).toEqual(body.cardIdxs);

    // Still one call after another poll.
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(picks.requests, "one POST /picks").toHaveLength(1);
    expect(autopicks.requests, "no POST /autopick").toHaveLength(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
  });

  test("M10-T9-AC31: a peek {pack: null} 300 ms after the deadline, before the next 1 s tick, without a selection: exactly one POST /autopick and no POST /picks", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_tick_a", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(BETWEEN_TICKS_LEFT_MS);
    await fakePackTimer(view, fake);
    const peek = await answerNextPeek(view, EXPIRED_PEEK);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = await routeAutopick(view, async (_call, route) => {
      fake.override = { pack: null };
      await route.fulfill({ json: pickedBody(1, true, 0) });
    });
    await installClock(view);

    await openPick(view, run.draftId);

    await peekJustAfterDeadline(view, run.draftId, fake, peek);

    await advance(view, fake, 5 * SECOND_MS);
    await expect
      .poll(() => autopicks.length, { message: "POST /autopick, as at zero" })
      .toBe(1);
    expect(at(autopicks, 0).postDataJSON()).toEqual({ seatPickNo: 1 });
    // Nothing in the queue: the table (M10-T25-AC1).
    await expectOnTable(view, run.draftId);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    expect(autopicks, "one POST /autopick").toHaveLength(1);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
    await expect(view.getByRole("alert")).toHaveCount(0);
  });
});

// The zero call failed or was stale; the server has picked meanwhile (by
// its cron or another device): every GET /pack and peek now finds the head
// pack gone and one pack waiting.
const PICKED_ELSEWHERE = { pack: null, queued: 1 };

// Holds the next GET /pack?peek=1 once armed, until `release` opens; then
// it goes on to fakePackTimer. `arrived` opens when it is held.
type HeldPeek = { arm: () => void; arrived: Gate; release: Gate };

async function holdNextPeek(page: Page): Promise<HeldPeek> {
  const arrived = gate();
  const release = gate();
  let armed = false;
  await routeOn(page, isPackUrl, async (route) => {
    const request = route.request();
    if (
      !armed ||
      request.method() !== "GET" ||
      searchOf(request) !== "?peek=1"
    ) {
      await route.fallback();
      return;
    }
    armed = false;
    arrived.open();
    await release.opened;
    await route.fallback();
  });
  return {
    arm: () => {
      armed = true;
    },
    arrived,
    release,
  };
}

test.describe("M10-T9 after a failed call at the zero", () => {
  test("M10-T9-AC24 M10-T9-AC31: the zero POST /autopick answers 500, the server picks meanwhile: the next 30 s poll shows «Hai un altro pacchetto (1 in coda).», with no extra POST", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_500_a", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = await routeAutopick(view, async (_call, route) => {
      fake.override = PICKED_ELSEWHERE;
      await route.fulfill({ status: 500, json: { error: "internal" } });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);
    await expect(view.getByText(EXPIRED_TEXT).first()).toBeVisible();

    // The next poll (30 s after the page opened) sees the pick made.
    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await advance(view, fake, POLL_MS - 6 * SECOND_MS + SECOND_MS);
    });
    await flushPageTasks(view);
    await expectNextPackState(view, 1);

    // No new call, also after more polls.
    await advance(view, fake, MORE_THAN_A_POLL_MS);
    await expectNextPackState(view, 1);
    expect(autopicks, "one POST /autopick").toHaveLength(1);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
  });

  test("M10-T9-AC24 M10-T9-AC31: with a complete selection the zero POST /picks answers 500, the server picks meanwhile: the next 30 s poll shows «Hai un altro pacchetto (1 in coda).», with no extra POST", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_500_p", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = watchRequests(view, run.draftId, "POST", "/autopick");
    const sent: Request[] = [];
    await routeOn(view, "**/api/drafts/*/picks", async (route) => {
      sent.push(route.request());
      fake.override = PICKED_ELSEWHERE;
      await route.fulfill({ status: 500, json: { error: "internal" } });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await selectFromGrid(view, 0);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => sent.length).toBe(1);
    const body = at(sent, 0).postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body.seatPickNo).toBe(1);
    expect(body.cardIdxs).toHaveLength(1);

    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await advance(view, fake, POLL_MS - 6 * SECOND_MS + SECOND_MS);
    });
    await flushPageTasks(view);
    await expectNextPackState(view, 1);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    await expectNextPackState(view, 1);
    expect(sent, "one POST /picks").toHaveLength(1);
    expect(autopicks.requests, "no POST /autopick").toHaveLength(0);
  });

  test("M10-T9-AC24 M10-T9-AC31: the reload after a 409 stale_pick at the zero is still in flight when the 30 s poll answers {pack: null}: the page ends on «Apri il prossimo pacchetto», not stuck on «Tempo scaduto»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9f_stale_p", SMALL);
    const view = playerAt(run, 0).page;
    // The local zero 5 s before the first poll.
    const fake = fakeTimerWithLeft(POLL_MS - 5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const held = await holdNextPeek(view);
    const picks = watchRequests(view, run.draftId, "POST", "/picks");
    const autopicks = await routeAutopick(view, async (_call, route) => {
      // Picked elsewhere: from now on the reads find the head pack gone.
      fake.override = PICKED_ELSEWHERE;
      held.arm();
      await route.fulfill({ status: 409, json: { error: "stale_pick" } });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, POLL_MS - 4 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);
    // The reload (a peek) is on its way and held.
    await held.arrived.opened;

    // The 30 s poll answers first: {pack: null, queued: 1}.
    await settleAfter(view, `/api/drafts/${run.draftId}/pack`, async () => {
      await advance(view, fake, 5 * SECOND_MS);
      held.release.open();
    });
    await flushPageTasks(view);
    await expectNextPackState(view, 1);
    await expect(view.getByRole("alert")).toHaveCount(0);

    await advance(view, fake, MORE_THAN_A_POLL_MS);
    await expectNextPackState(view, 1);
    expect(autopicks, "one POST /autopick").toHaveLength(1);
    expect(picks.requests, "no POST /picks").toHaveLength(0);
  });
});

// ---- AC25: the last pick of the draft ------------------------------------

// 2 players, 1 pack of 5 cards (the smallest size), pick 1: 10 decisions in
// the whole draft.
const TINY: DraftShape = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

const DONE_HEADING = /^Il draft è finito!$/;

function doneHeading(page: Page): Locator {
  return page.getByRole("heading", { name: DONE_HEADING });
}

// Plays every decision but the last one through the API and returns the
// player who holds the last pack.
async function seedOnePickFromTheEnd(
  page: Page,
  openContext: Parameters<typeof seedRunningDraft>[0]["openContext"],
  prefix: string,
): Promise<{ run: RunningDraft; last: SeededPlayer }> {
  const run = await seed(page, openContext, prefix, TINY);
  // The manual decisions only (M10-T26-AC2, A-078): the last card of every
  // pack is picked by the server, so the last manual pick, and the forced
  // picks after it, end the draft.
  const total =
    (TINY.players * TINY.packsPerPlayer * TINY.packSize) / TINY.picksPerPass -
    TINY.players * TINY.packsPerPlayer;
  let made = 0;
  while (made < total - 1) {
    let picked = false;
    for (const player of run.players) {
      if (made >= total - 1) {
        break;
      }
      if ((await getPackViaApi(player.page, run.draftId)).pack !== null) {
        await pickViaApi(player.page, run.draftId);
        made += 1;
        picked = true;
      }
    }
    if (!picked) {
      throw new Error("no seat has a pack before the last pick");
    }
  }
  for (const player of run.players) {
    if ((await getPackViaApi(player.page, run.draftId)).pack !== null) {
      return { run, last: player };
    }
  }
  throw new Error("no seat holds the last pack");
}

test.describe("M10-T9 the last pick of the draft", () => {
  // M4-T4-AC4 and M4-T5 kept, with M10-T25-AC2 (D-082): after the last
  // decision the page goes at once to the own list (/d/<id>/pool), not to
  // «In attesa del prossimo pacchetto» until the next poll. The browser
  // clock is paused, so no poll can fire.
  test("M10-T9-AC25: after «Conferma» on the last pick of the draft the page goes at once to /d/<id>/pool, without waiting for a poll (M4-T4-AC4, M4-T5, M10-T25-AC2)", async ({
    page,
    openContext,
  }) => {
    const { run, last } = await seedOnePickFromTheEnd(
      page,
      openContext,
      "m10t9d_ac25_endc",
    );
    const view = last.page;
    await installClock(view);

    await openPick(view, run.draftId);
    await selectFromGrid(view, 0);
    const answered = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(view).click();
    const picked = (await (await answered).json()) as { queued: number };
    expect(picked.queued).toBe(0);

    await expect
      .poll(() => pathnameOf(view.url()), { timeout: 3_000 })
      .toBe(`/d/${run.draftId}/pool`);
    await expect(waitingHeading(view)).toHaveCount(0);
    await expect(doneHeading(view)).toHaveCount(0);
    await expect(nextPackButton(view)).toHaveCount(0);
    await expect(timerBar(view)).toHaveCount(0);
    await view.screenshot({ path: "test-results/m10-t9-ac25-last-pick.png" });
  });

  test("M10-T9-AC25: after a final autopick the page goes at once to /d/<id>/pool, without waiting for a poll (M4-T4-AC4, M4-T5, M10-T25-AC2)", async ({
    page,
    openContext,
  }) => {
    const { run, last } = await seedOnePickFromTheEnd(
      page,
      openContext,
      "m10t9d_ac25_enda",
    );
    const view = last.page;
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(view, async (_call, route) => {
      // The server's state follows: the last decision is made.
      await pickViaApi(view, run.draftId);
      fake.override = { pack: null };
      await route.fulfill({
        json: pickedBody(TINY.packSize, true, 0),
      });
    });
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await expect
      .poll(() => pathnameOf(view.url()), { timeout: 3_000 })
      .toBe(`/d/${run.draftId}/pool`);
    await expect(waitingHeading(view)).toHaveCount(0);
    await expect(doneHeading(view)).toHaveCount(0);
    await expect(nextPackButton(view)).toHaveCount(0);
  });
});

// ---- AC26 -------------------------------------------------------------------

type MotionStyle = {
  transitionDuration: string;
  transitionProperty: string;
  animationName: string;
  animationDuration: string;
};

// The transition and animation of the bar and of everything inside it.
async function motionStyles(page: Page): Promise<MotionStyle[]> {
  return timerBar(page).evaluate((element) => {
    const view = globalThis as unknown as PageWindow;
    const root = element as unknown as PageElement;
    const nodes = [root, ...Array.from(root.querySelectorAll("*"))];
    return nodes.map((node) => {
      const style = view.getComputedStyle(node);
      return {
        transitionDuration: style.getPropertyValue("transition-duration"),
        transitionProperty: style.getPropertyValue("transition-property"),
        animationName: style.getPropertyValue("animation-name"),
        animationDuration: style.getPropertyValue("animation-duration"),
      };
    });
  });
}

function allZero(durations: string): boolean {
  return durations
    .split(",")
    .map((value) => parseFloat(value.trim()))
    .every((value) => value === 0);
}

test.describe("M10-T9 bar: motion and contrast", () => {
  test("M10-T9-AC26: with prefers-reduced-motion: reduce the bar has no animation and no transition", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac26_mot", SMALL);
    const view = playerAt(run, 0).page;
    await view.emulateMedia({ reducedMotion: "reduce" });
    const fake = fakeTimerWithLeft(10 * MINUTE_MS);
    await fakePackTimer(view, fake);
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 10);
    const text = view.getByText(timerText(10), { exact: true }).first();
    const styles = [
      ...(await motionStyles(view)),
      {
        transitionDuration: await computedStyle(text, "transition-duration"),
        transitionProperty: await computedStyle(text, "transition-property"),
        animationName: await computedStyle(text, "animation-name"),
        animationDuration: await computedStyle(text, "animation-duration"),
      },
    ];
    for (const [i, style] of styles.entries()) {
      expect(
        style.transitionProperty === "none" ||
          allZero(style.transitionDuration),
        `element ${i}: no transition (${JSON.stringify(style)})`,
      ).toBe(true);
      expect(
        style.animationName === "none" || allZero(style.animationDuration),
        `element ${i}: no animation (${JSON.stringify(style)})`,
      ).toBe(true);
    }

    // A minute later the fill has its new width at once.
    await advance(view, fake, MINUTE_MS);
    await expectBarAt(view, 9);
    expect(await fillRatio(view)).toBeCloseTo(9 / 15, 1);
  });

  test("M10-T9-AC26: the amber fill has a contrast of at least 3:1 with the track; the text at least 4.5:1 with its background", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac26_con", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(7 * MINUTE_MS + 30 * SECOND_MS);
    await fakePackTimer(view, fake);

    await openPick(view, run.draftId);
    await expectBarAt(view, 8);

    const fill = requireColour(
      await computedStyle(timerFill(view), "background-color"),
      "fill",
    );
    const track = requireColour(
      await backgroundBehind(timerBar(view)),
      "track",
    );
    expect(isAmber(fill), `amber fill: ${JSON.stringify(fill)}`).toBe(true);
    expect(
      contrast(fill, track),
      `fill ${JSON.stringify(fill)} on track ${JSON.stringify(track)}`,
    ).toBeGreaterThanOrEqual(3);

    const text = view.getByText(timerText(8), { exact: true }).first();
    const textColour = requireColour(
      await computedStyle(text, "color"),
      "text colour",
    );
    const behind = requireColour(
      await backgroundBehind(text),
      "text background",
    );
    expect(
      contrast(textColour, behind),
      `text ${JSON.stringify(textColour)} on ${JSON.stringify(behind)}`,
    ).toBeGreaterThanOrEqual(4.5);
    // A text drawn over the bar must also read on the fill and on the track.
    const textBox = await boxOf(text);
    if (overlaps(textBox, await boxOf(timerFill(view)))) {
      expect(
        contrast(textColour, fill),
        "text on the fill",
      ).toBeGreaterThanOrEqual(4.5);
    }
    if (overlaps(textBox, await boxOf(timerBar(view)))) {
      expect(
        contrast(textColour, track),
        "text on the track",
      ).toBeGreaterThanOrEqual(4.5);
    }
    await view.screenshot({ path: "test-results/m10-t9-ac26-contrast.png" });
  });
});

// ---- AC27 -------------------------------------------------------------------

test.describe("M10-T9 layout at 390×844", () => {
  test("M10-T9-AC27: with the bar and a 16-card pack, no horizontal scroll and «Conferma» on screen and uncovered at the top and bottom of the grid and in the single view (M4-T4-AC13)", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t9d_ac27", {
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

    await openPick(view, run.draftId);
    await expect(gridItems(view)).toHaveCount(16);
    await expectBarAt(view, 15);

    await scrollGrid(view, "top");
    await expectOnScreen(timerBar(view), "the bar at the top of the grid");
    await expectConfirmAtBottom(view, "at the top of the grid");
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/m10-t9-ac27-top.png" });

    await scrollGrid(view, "bottom");
    await expectConfirmAtBottom(view, "at the bottom of the grid");
    const last = gridItem(view, 15);
    await expect
      .poll(async () => {
        const item = await boxOf(last);
        const bar = await boxOf(confirmBar(view));
        return item.y + item.height - bar.y;
      })
      .toBeLessThanOrEqual(0);
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/m10-t9-ac27-bottom.png" });

    // The single view of the last card: a tap selects, a second tap opens.
    await gridItem(view, 15).click();
    await expect(gridItem(view, 15)).toHaveAttribute("data-selected", "true");
    await gridItem(view, 15).click();
    await expect(frameOf(view).locator("img")).toBeVisible();
    await expectOnScreen(
      selectToggle(view),
      "«Deseleziona» in the single view",
    );
    await expectOnScreen(closeCardButton(view), "«Chiudi la carta»");
    await expect(confirmButton(view)).toBeEnabled();
    await expectConfirmAtBottom(view, "in the single view");
    await expect(timerBar(view)).toBeVisible();
    await expectNoHorizontalScroll(view);
    await view.screenshot({ path: "test-results/m10-t9-ac27-single.png" });
  });
});

// ---- AC28 -------------------------------------------------------------------

// The UI part of M10-T9-AC28 («X min rimasti per scegliere» in the seat
// detail) is struck by D-080: see m10-t23-seat-timer-ring. The deadline of
// GET /table stays covered by the worker integration tests.

// ---- M10-T26: the bar over the pack's own time --------------------------------

test.describe("M10-T26 bar over the time of that pack", () => {
  test("M10-T26-AC3: with durationMs 5 min and 2.5 min left the bar is half full, aria-valuemax 5; it empties over those 5 minutes", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t26_bar_half", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(2.5 * MINUTE_MS);
    fake.durationMs = 5 * MINUTE_MS;
    await fakePackTimer(view, fake);
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 3, 5);
    await expectFillRatio(view, 0.5, "2.5 of 5 minutes");
    await expectFillAnchoredLeft(view);

    await advance(view, fake, MINUTE_MS);
    await expectBarAt(view, 2, 5);
    await expectFillRatio(view, 0.3, "1.5 of 5 minutes");

    await view.screenshot({ path: "test-results/m10-t26-ac3-bar.png" });
  });

  test("M10-T26-AC3: a 2-minute pack starts full: aria-valuemax 2, «Hai ancora 2 minuti», fill 1", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t26_bar_full", SMALL);
    const view = playerAt(run, 0).page;
    const fake = fakeTimerWithLeft(2 * MINUTE_MS);
    fake.durationMs = 2 * MINUTE_MS;
    await fakePackTimer(view, fake);
    await installClock(view);

    await openPick(view, run.draftId);
    await expectBarAt(view, 2, 2);
    await expectFillRatio(view, 1, "2 of 2 minutes");

    await advance(view, fake, MINUTE_MS);
    await expectBarAt(view, 1, 2);
    await expectFillRatio(view, 0.5, "1 of 2 minutes");
  });

  test("M10-T26-AC3: from the real server, a 5-card pack opens with a full bar of 5 minutes", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t26_bar_real", SMALL);
    const view = playerAt(run, 0).page;
    await installClock(view);

    const opened = view.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/pack`,
    );
    await openPick(view, run.draftId);
    const body = (await (await opened).json()) as {
      openedAt: number;
      deadline: number;
      durationMs?: number;
    };
    expect(body.durationMs).toBe(5 * MINUTE_MS);
    expect(body.deadline - body.openedAt).toBe(5 * MINUTE_MS);
    await expectBarAt(view, 5, 5);
    await expectFillRatio(view, 1, "at the opening", 0.05);
  });
});
