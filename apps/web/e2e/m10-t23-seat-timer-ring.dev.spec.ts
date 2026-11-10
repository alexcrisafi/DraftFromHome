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
  seedDoneDraft,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M10-T23, Playwright project "dev": the amber timer
// ring around the seats of the oval table (D-080, A-073; M10-T23-AC1 to
// AC4). They replace the wait under the seats (M4-T3-AC3, M10-T10-AC1) and
// «X min rimasti per scegliere» in the seat detail (M10-T9-AC28, UI part),
// all struck by D-080. The drafts are seeded through the API (fixtures.ts):
// no request leaves localhost.
//
// UI contract, draft page /d/<id> (seats as in M4-T3: [data-seat] inside
// aria-label «Tavolo», the avatar circle is `.avatar` inside `.seat-avatar`):
// - A seat whose `deadline` of GET /table is after `now` (server time) has,
//   inside `.seat-avatar`, around the avatar,
//   <svg class="seat-ring" viewBox="0 0 52 52" aria-hidden="true"
//        data-testid="seat-timer-ring">
//     <circle … fill="none" stroke="#c2610a" pathLength="100"
//             stroke-dasharray="<ratio × 100> 100" />
//   </svg>
//   One circle only, no grey track. ratio = timerRatio(left, durationMs) of
//   apps/web/src/pick-timer.ts (left / the seat's durationMs of GET /table,
//   M10-T26; 15 min in the M10-T23 tests; clamped to [0, 1]); left =
//   (deadline − now) of the latest GET /table minus the monotonic time since
//   that answer (performance.now), never the phone's clock (D-041). The page
//   ticks every second on its own: no extra GET /table. At zero, or with
//   deadline null, there is no svg. Own seat included.
// - While the amber ring is shown, the blue ring of the lit seat (the
//   box-shadow in --color-primary on `.seat .avatar`) is not (A-073). A lit
//   seat without a timer keeps the blue ring.
// - No wait under the seats (no `.seat-wait`, no «ora», «3 h», «12 min»)
//   and no «X min rimasti per scegliere» anywhere. With D-089 (M10-T31) the
//   detail is gone: a tap opens the seat's bubble
//   [data-seat-bubble="<seatNo>"], whose turn line reads «di turno da 3 h ·
//   1 in coda». The accessible names stay as in M10-T13-AC5.
// - Seats and avatars do not move with or without the ring; at 390×844 no
//   horizontal scroll.
//
// Time: GET /table is rewritten with page.route so `now` is the faked server
// time, each seat gets the deadline the test sets (null otherwise) and each
// lit seat's head pack arrived `age` ms before `now`. The browser clock is
// installed (page.clock), paused on another day than the server's, and moved
// by the test, never by waiting.

// Seeding, plus a first load that may wait seconds for the local D1 lock.
test.describe.configure({ timeout: 60_000 });

test.use({ timezoneId: "Europe/Rome" });

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const PICK_TIMER_MS = 15 * MINUTE_MS;
const PHONE_WIDTH = 390;

// 9 Nov 2026, 17:32 in Rome (CET, UTC+1).
const SERVER_NOW = Date.UTC(2026, 10, 9, 16, 32, 0);
// The age of a lit seat's head pack that the test does not set.
const DEFAULT_AGE_MS = 3 * HOUR_MS;

const AMBER = "rgb(194, 97, 10)";
const RING_TEST_ID = "seat-timer-ring";
const WAIT_TEXT = /^(ora|\d+ (min|h|g))$/;

// ---- Seats ------------------------------------------------------------------

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatsOf(page: Page): Locator {
  return tableOf(page).locator("[data-seat]");
}

function seatOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-seat="${seatNo}"]`);
}

function ringOf(seat: Locator): Locator {
  return seat.getByTestId(RING_TEST_ID);
}

function avatarOf(seat: Locator): Locator {
  return seat.locator(".avatar");
}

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

async function seedPlayers(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  players: number,
): Promise<RunningDraft> {
  return seedRunningDraft({
    page,
    openContext,
    prefix,
    players,
    packsPerPlayer: 2,
    packSize: 5,
    picksPerPass: 1,
  });
}

// ---- Server time: GET /table rewritten --------------------------------------

type FakeTable = {
  serverNow: number;
  // Deadline per seat (server time); null or missing: no open pack.
  deadlines: Map<number, number | null>;
  // Age of the head pack per lit seat; DEFAULT_AGE_MS when missing.
  ages: Map<number, number>;
  // Total time of the open pack per seat (durationMs, M10-T26); 15 min
  // when missing and the seat has a deadline.
  durations: Map<number, number>;
};

function fakeTable(): FakeTable {
  return {
    serverNow: SERVER_NOW,
    deadlines: new Map(),
    ages: new Map(),
    durations: new Map(),
  };
}

// Routes are never removed (see m10-t9-pick-timer): after each test every
// handler still running is awaited, then the handlers only fall back.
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

async function rewriteTable(page: Page, fake: FakeTable): Promise<void> {
  await routeOn(page, "**/api/drafts/*/table", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as TableBody;
    const now = fake.serverNow;
    const seats = body.seats.map((seat) => {
      const deadline = fake.deadlines.get(seat.seatNo) ?? null;
      const age = fake.ages.get(seat.seatNo) ?? DEFAULT_AGE_MS;
      const headArrivedAt =
        !seat.lit || seat.headArrivedAt === null
          ? seat.headArrivedAt
          : now - age;
      const durationMs =
        deadline === null
          ? null
          : (fake.durations.get(seat.seatNo) ?? PICK_TIMER_MS);
      return { ...seat, headArrivedAt, deadline, durationMs };
    });
    await route.fulfill({ response, json: { ...body, now, seats } });
  });
}

// Installs the fake browser clock, paused, on `browserNow` (another day and
// hour than the server's), before the first navigation.
async function installClock(page: Page, browserNow: number): Promise<void> {
  await page.clock.install({ time: browserNow });
  await page.clock.pauseAt(browserNow + SECOND_MS);
}

// Moves the browser clock and the faked server clock together, one second
// at a time, so a poll in between sees a consistent server time.
async function advance(page: Page, fake: FakeTable, ms: number): Promise<void> {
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

// Opens the table and waits until every GET /table of the page has its
// answer: the page may send two when it mounts.
async function openTable(page: Page, draftId: string): Promise<void> {
  const path = `/api/drafts/${draftId}/table`;
  const pending = new Set<Request>();
  let seen = 0;
  const onRequest = (request: Request): void => {
    if (request.method() === "GET" && pathnameOf(request.url()) === path) {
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
    await page.goto(`/d/${draftId}`);
    await expect
      .poll(() => (seen > 0 ? pending.size : -1), {
        message: `every GET ${path} of the page has an answer`,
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
type StyleWindow = {
  getComputedStyle(target: unknown): {
    getPropertyValue(property: string): string;
  };
};

async function computedStyle(
  locator: Locator,
  property: string,
): Promise<string> {
  return locator.evaluate(
    (element, name) =>
      (globalThis as unknown as StyleWindow)
        .getComputedStyle(element)
        .getPropertyValue(name),
    property,
  );
}

// --color-primary resolved to "rgb(r, g, b)" by the page itself.
async function primaryColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    type ProbeElement = { style: { color: string }; remove(): void };
    type ProbeDocument = {
      createElement(tag: string): ProbeElement;
      body: { appendChild(element: ProbeElement): void };
    };
    const g = globalThis as unknown as StyleWindow & {
      document: ProbeDocument;
    };
    const probe = g.document.createElement("span");
    probe.style.color = "var(--color-primary)";
    g.document.body.appendChild(probe);
    const colour = g.getComputedStyle(probe).getPropertyValue("color");
    probe.remove();
    return colour;
  });
}

// The blue ring of a lit seat: a box-shadow or an outline in
// --color-primary on the avatar circle or its wrapper.
async function hasBlueRing(seat: Locator, primary: string): Promise<boolean> {
  for (const target of [avatarOf(seat), seat.locator(".seat-avatar")]) {
    const shadow = await computedStyle(target, "box-shadow");
    if (shadow.includes(primary)) {
      return true;
    }
    const outlineStyle = await computedStyle(target, "outline-style");
    const outlineWidth = parseFloat(
      await computedStyle(target, "outline-width"),
    );
    const outlineColour = await computedStyle(target, "outline-color");
    if (
      outlineStyle !== "none" &&
      outlineWidth > 0 &&
      outlineColour === primary
    ) {
      return true;
    }
  }
  return false;
}

// The filled part of the ring, 0..100: the first value of the circle's
// stroke-dasharray (pathLength 100).
async function filledOf(seat: Locator): Promise<number> {
  const circle = ringOf(seat).locator("circle");
  await expect(circle).toHaveCount(1);
  const dash = await computedStyle(circle, "stroke-dasharray");
  const first = parseFloat(dash);
  return Number.isNaN(first) ? 0 : first;
}

async function expectFilled(
  seat: Locator,
  expected: number,
  what: string,
  tolerance = 0.6,
): Promise<void> {
  await expect
    .poll(() => filledOf(seat), { message: `ring filled ${what}` })
    .toBeGreaterThanOrEqual(expected - tolerance);
  await expect
    .poll(() => filledOf(seat), { message: `ring filled ${what}` })
    .toBeLessThanOrEqual(expected + tolerance);
}

// The amber ring of the contract, around the avatar circle.
async function expectAmberRing(seat: Locator, what: string): Promise<void> {
  const ring = ringOf(seat);
  await expect(ring, `amber ring on ${what}`).toBeVisible();
  await expect(ring).toHaveAttribute("aria-hidden", "true");
  const circle = ring.locator("circle");
  await expect(circle).toHaveCount(1);
  await expect(circle).toHaveAttribute("pathLength", "100");
  expect(await computedStyle(circle, "stroke"), `stroke of ${what}`).toBe(
    AMBER,
  );
  expect(await computedStyle(circle, "fill")).toBe("none");
  // Around the circle: same centre, at least as big.
  const ringBox = await boxOf(ring);
  const avatarBox = await boxOf(avatarOf(seat));
  const dx =
    ringBox.x + ringBox.width / 2 - (avatarBox.x + avatarBox.width / 2);
  const dy =
    ringBox.y + ringBox.height / 2 - (avatarBox.y + avatarBox.height / 2);
  expect(
    Math.abs(dx),
    `ring centred on the avatar of ${what}`,
  ).toBeLessThanOrEqual(1.5);
  expect(
    Math.abs(dy),
    `ring centred on the avatar of ${what}`,
  ).toBeLessThanOrEqual(1.5);
  expect(ringBox.width).toBeGreaterThanOrEqual(avatarBox.width);
  expect(ringBox.height).toBeGreaterThanOrEqual(avatarBox.height);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T23 amber ring", () => {
  test("M10-T23-AC1: a seat with its pack open has an amber ring (#c2610a) around the circle, its fill the time left over 15 minutes; the own seat too; it replaces the blue ring, a lit seat without a timer keeps the blue one", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t23_ac1", 3);
    const viewer = playerAt(run, 0);
    const half = playerAt(run, 1);
    const noTimer = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.deadlines = new Map([
      [viewer.seatNo, SERVER_NOW + PICK_TIMER_MS],
      [half.seatNo, SERVER_NOW + 7.5 * MINUTE_MS],
      [noTimer.seatNo, null],
    ]);
    await rewriteTable(view, fake);
    // The phone's clock two days behind the server.
    await installClock(view, SERVER_NOW - 2 * DAY_MS);

    await openTable(view, run.draftId);
    const primary = await primaryColour(view);

    // Lit, pack not opened: no amber ring, the blue one stays.
    const plain = seatOf(view, noTimer.seatNo);
    await expect(plain).toHaveAttribute("data-lit", "true");
    await expect(ringOf(plain)).toHaveCount(0);
    expect(
      await hasBlueRing(plain, primary),
      "blue ring on the lit seat without a timer",
    ).toBe(true);

    const own = seatOf(view, viewer.seatNo);
    await expectAmberRing(own, "the own seat");
    await expectFilled(own, 100, "with 15 minutes left");

    const halfSeat = seatOf(view, half.seatNo);
    await expect(halfSeat).toHaveAttribute("data-lit", "true");
    await expectAmberRing(halfSeat, "the seat with 7.5 minutes left");
    await expectFilled(halfSeat, 50, "with 7.5 minutes left");

    // A-073: the amber ring takes the place of the blue one.
    expect(await hasBlueRing(own, primary), "blue ring on the own seat").toBe(
      false,
    );
    expect(
      await hasBlueRing(halfSeat, primary),
      "blue ring on the seat with the amber ring",
    ).toBe(false);

    await view.screenshot({
      path: "test-results/m10-t23-ac1-rings.png",
      fullPage: true,
    });
  });

  test("M10-T23-AC1: the ring empties with the time, on its own, and disappears at zero", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t23_ac1_time", 3);
    const viewer = playerAt(run, 0);
    const half = playerAt(run, 1);
    const last = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.deadlines = new Map([
      // The deadline is now: no time left, no ring.
      [viewer.seatNo, SERVER_NOW],
      [half.seatNo, SERVER_NOW + 7.5 * MINUTE_MS],
      [last.seatNo, SERVER_NOW + SECOND_MS],
    ]);
    await rewriteTable(view, fake);
    await installClock(view, SERVER_NOW - 2 * DAY_MS);

    await openTable(view, run.draftId);
    const own = seatOf(view, viewer.seatNo);
    const halfSeat = seatOf(view, half.seatNo);
    const lastSeat = seatOf(view, last.seatNo);
    await expectAmberRing(halfSeat, "the seat with 7.5 minutes left");
    await expectFilled(halfSeat, 50, "with 7.5 minutes left");
    await expectAmberRing(lastSeat, "the seat with 1 s left");
    await expect(ringOf(own)).toHaveCount(0);

    // 25 s, less than a poll: the ring shrinks without a new GET /table.
    const seen = watchTableRequests(view, run.draftId);
    await advance(view, fake, 25 * SECOND_MS);
    await expectFilled(
      halfSeat,
      ((7.5 * MINUTE_MS - 25 * SECOND_MS) / PICK_TIMER_MS) * 100,
      "25 s later",
    );
    expect(seen.requests, "GET /table in 25 s").toHaveLength(0);
    // The seat with 1 s left: gone at zero.
    await expect(ringOf(lastSeat)).toHaveCount(0);

    // 60 s after the load: 6.5 minutes left.
    await advance(view, fake, 35 * SECOND_MS);
    await expectFilled(halfSeat, (6.5 / 15) * 100, "60 s later");
    await expect(ringOf(lastSeat)).toHaveCount(0);
    await expect(ringOf(own)).toHaveCount(0);
    await view.screenshot({
      path: "test-results/m10-t23-ac1-shrinking.png",
      fullPage: true,
    });

    // To the deadline and past it: no ring left.
    await advance(view, fake, 6.5 * MINUTE_MS + 2 * SECOND_MS);
    await expect(ringOf(halfSeat)).toHaveCount(0);
    await expect(tableOf(view).getByTestId(RING_TEST_ID)).toHaveCount(0);
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M10-T23 seats without an open pack", () => {
  test("M10-T23-AC2: an unlit seat and a lit seat whose pack is not open have no ring; a seat with its pack open has one", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t23_ac2", 3);
    const viewer = playerAt(run, 0);
    const picker = playerAt(run, 1);
    const open = playerAt(run, 2);
    const view = viewer.page;
    // The second player picks: its queue is empty (unlit).
    await pickViaApi(picker.page, run.draftId);
    const fake = fakeTable();
    fake.deadlines = new Map([[open.seatNo, SERVER_NOW + 10 * MINUTE_MS]]);
    await rewriteTable(view, fake);
    await installClock(view, SERVER_NOW - 2 * DAY_MS);

    await openTable(view, run.draftId);
    const unlit = seatOf(view, picker.seatNo);
    await expect(unlit).toHaveAttribute("data-lit", "false");
    await expect(ringOf(unlit)).toHaveCount(0);
    // The viewer's own seat is lit (its first pack) but the pack is not open.
    const own = seatOf(view, viewer.seatNo);
    await expect(own).toHaveAttribute("data-lit", "true");
    await expect(ringOf(own)).toHaveCount(0);
    // Control: the open pack has its ring.
    await expectAmberRing(
      seatOf(view, open.seatNo),
      "the seat with its pack open",
    );
    await expect(tableOf(view).getByTestId(RING_TEST_ID)).toHaveCount(1);
  });

  test("M10-T23-AC2: a finished draft has no ring on any seat", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t23_ac2_done",
    });
    const view = playerAt(run, 0).page;
    await openTable(view, run.draftId);
    // The table centre at the end (M10-T25-AC4).
    await expect(
      view.getByText("Il draft è finito!", { exact: true }),
    ).toBeVisible();
    await expect(seatsOf(view)).toHaveCount(run.players.length);
    await expect(view.getByTestId(RING_TEST_ID)).toHaveCount(0);
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M10-T23 no wait text", () => {
  test("M10-T23-AC3: no wait under the seats, no «X min rimasti per scegliere»; the turn line (now in the bubble, D-089) and the accessible names stay", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t23_ac3", 3);
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.deadlines = new Map([
      [viewer.seatNo, SERVER_NOW + 12 * MINUTE_MS],
      [second.seatNo, SERVER_NOW + 7 * MINUTE_MS],
      [third.seatNo, null],
    ]);
    fake.ages = new Map([
      [viewer.seatNo, 12 * MINUTE_MS],
      [second.seatNo, 3 * HOUR_MS],
      [third.seatNo, 10 * SECOND_MS],
    ]);
    await rewriteTable(view, fake);
    await installClock(view, SERVER_NOW + 5 * HOUR_MS);

    await openTable(view, run.draftId);
    // Accessible names unchanged (M10-T13-AC5).
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(
      `${nameOf(viewer)} (tu), di turno da 12 min, 1 pacchetto in coda`,
    );
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, di turno da 3 h, 1 pacchetto in coda`,
    );
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato, 1 pacchetto in coda`,
    );

    // The bubble of a seat with 7 minutes left: the name and the turn line
    // only (D-089).
    await seatOf(view, second.seatNo).click();
    const bubble = tableOf(view).locator(
      `[data-seat-bubble="${second.seatNo}"]`,
    );
    await expect(bubble).toBeVisible();
    await expect(bubble).toContainText(nameOf(second));
    await expect(bubble).toContainText("di turno da 3 h · 1 in coda");
    // No wait under the seats.
    await expect(view.locator(".seat-wait")).toHaveCount(0);
    for (const player of run.players) {
      const seat = seatOf(view, player.seatNo);
      await expect(seat).toHaveAttribute("data-lit", "true");
      // No name under the seat either (D-089, M10-T31-AC1).
      await expect(seat.getByText(nameOf(player), { exact: true })).toHaveCount(
        0,
      );
      await expect(seat.getByText(WAIT_TEXT)).toHaveCount(0);
      await expect(seat).not.toContainText(/\b(ora|3 h|12 min)\b/);
    }

    await expect(bubble).not.toContainText("rimasti per scegliere");
    await expect(bubble).not.toContainText(/\d+ min rimast/);
    await expect(view.getByText(/rimasti per scegliere/)).toHaveCount(0);
    await view.screenshot({
      path: "test-results/m10-t23-ac3-bubble.png",
      fullPage: true,
    });
  });
});

// ---- AC4 --------------------------------------------------------------------

test.describe("M10-T23 decorative ring on the server clock", () => {
  test("M10-T23-AC4: the ring is aria-hidden and follows the server time, with the phone's clock hours off; it updates with no GET /table in 10 s", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t23_ac4_clock", 3);
    const viewer = playerAt(run, 0);
    const other = playerAt(run, 1);
    const view = viewer.page;
    const fake = fakeTable();
    fake.deadlines = new Map([[other.seatNo, SERVER_NOW + 3 * MINUTE_MS]]);
    await rewriteTable(view, fake);
    // The phone's clock 6 hours ahead of the server.
    await installClock(view, SERVER_NOW + 6 * HOUR_MS);

    await openTable(view, run.draftId);
    const seat = seatOf(view, other.seatNo);
    // The ring adds nothing to the seat's name.
    await expect(seat).toHaveAccessibleName(
      `${nameOf(other)}, di turno da 3 h, 1 pacchetto in coda`,
    );
    await expectAmberRing(seat, "the seat with 3 minutes left");
    await expect(ringOf(seat)).toHaveAttribute("aria-hidden", "true");
    // 3 minutes of 15, from the server time: not 0 (deadline in the phone's
    // past) nor full.
    await expectFilled(seat, 20, "with 3 minutes left");

    const seen = watchTableRequests(view, run.draftId);
    await advance(view, fake, 10 * SECOND_MS);
    await expectFilled(
      seat,
      ((3 * MINUTE_MS - 10 * SECOND_MS) / PICK_TIMER_MS) * 100,
      "10 s later",
      0.3,
    );
    expect(seen.requests, "GET /table in 10 s").toHaveLength(0);
  });

  test("M10-T23-AC4: with 8 players at 390×844 no horizontal scroll, and seats and circles stay in place with or without the ring", async ({
    page,
    openContext,
  }) => {
    // Eight users to seed: more time than the default.
    test.slow();
    const run = await seedPlayers(page, openContext, "m10t23_ac4_layout", 8);
    const view = playerAt(run, 0).page;
    const fake = fakeTable();
    await rewriteTable(view, fake);
    await installClock(view, SERVER_NOW - 2 * DAY_MS);

    async function boxes(): Promise<Map<number, { seat: Box; avatar: Box }>> {
      const all = new Map<number, { seat: Box; avatar: Box }>();
      for (const player of run.players) {
        const seat = seatOf(view, player.seatNo);
        all.set(player.seatNo, {
          seat: await boxOf(seat),
          avatar: await boxOf(avatarOf(seat)),
        });
      }
      return all;
    }

    // Without rings.
    await openTable(view, run.draftId);
    await expect(tableOf(view).getByTestId(RING_TEST_ID)).toHaveCount(0);
    await expectNoHorizontalScroll(view);
    const without = await boxes();

    // A ring on every seat, from full to almost empty.
    fake.deadlines = new Map(
      run.players.map((player, i) => [
        player.seatNo,
        SERVER_NOW + PICK_TIMER_MS - i * 2 * MINUTE_MS,
      ]),
    );
    await openTable(view, run.draftId);
    for (const player of run.players) {
      await expectAmberRing(
        seatOf(view, player.seatNo),
        `seat ${player.seatNo}`,
      );
    }
    await expectNoHorizontalScroll(view);
    const withRing = await boxes();

    for (const player of run.players) {
      const before = without.get(player.seatNo);
      const after = withRing.get(player.seatNo);
      if (before === undefined || after === undefined) {
        throw new Error(`no box for seat ${player.seatNo}`);
      }
      for (const key of ["seat", "avatar"] as const) {
        for (const side of ["x", "y", "width", "height"] as const) {
          expect(
            Math.abs(after[key][side] - before[key][side]),
            `${key} ${side} of seat ${player.seatNo} with the ring`,
          ).toBeLessThanOrEqual(0.5);
        }
      }
    }
    await view.screenshot({
      path: "test-results/m10-t23-ac4-eight-rings.png",
      fullPage: true,
    });
  });
});

// ---- M10-T26: the ring over the pack's own time ------------------------------

test.describe("M10-T26 ring over the time of that pack", () => {
  test("M10-T26-AC3: the ring fills with the time left over the seat's durationMs of GET /table: 1 of 2 minutes is half, 2 of 2 is full, 1 of 4 is a quarter", async ({
    page,
    openContext,
  }) => {
    const run = await seedPlayers(page, openContext, "m10t26_ring", 3);
    const viewer = playerAt(run, 0);
    const half = playerAt(run, 1);
    const quarter = playerAt(run, 2);
    const view = viewer.page;
    const fake = fakeTable();
    fake.deadlines = new Map([
      [viewer.seatNo, SERVER_NOW + 2 * MINUTE_MS],
      [half.seatNo, SERVER_NOW + MINUTE_MS],
      [quarter.seatNo, SERVER_NOW + MINUTE_MS],
    ]);
    fake.durations = new Map([
      [viewer.seatNo, 2 * MINUTE_MS],
      [half.seatNo, 2 * MINUTE_MS],
      [quarter.seatNo, 4 * MINUTE_MS],
    ]);
    await rewriteTable(view, fake);
    await installClock(view, SERVER_NOW - 2 * DAY_MS);

    await openTable(view, run.draftId);
    await expectFilled(seatOf(view, viewer.seatNo), 100, "2 of 2 minutes");
    await expectFilled(seatOf(view, half.seatNo), 50, "1 of 2 minutes");
    await expectFilled(seatOf(view, quarter.seatNo), 25, "1 of 4 minutes");

    // 30 s later, on its own: 1.5 of 2, 0.5 of 2, 0.5 of 4.
    await advance(view, fake, 30 * SECOND_MS);
    await expectFilled(seatOf(view, viewer.seatNo), 75, "1.5 of 2 minutes");
    await expectFilled(seatOf(view, half.seatNo), 25, "0.5 of 2 minutes");
    await expectFilled(seatOf(view, quarter.seatNo), 12.5, "0.5 of 4 minutes");

    await view.screenshot({
      path: "test-results/m10-t26-ac3-rings.png",
      fullPage: true,
    });
  });
});
