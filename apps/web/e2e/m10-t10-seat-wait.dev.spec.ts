import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  pickViaApi,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M10-T10, Playwright project "dev": the wait text of
// the seats on the oval table (D-060, which changes A-012; A-055; D-041).
// The drafts are seeded through the API (fixtures.ts): no request leaves
// localhost.
//
// UI contract (texts in Italian), draft page /d/<id>:
// - A seat is an element [data-seat="<seatNo>"][data-lit="true|false"]
//   inside the element with aria-label «Tavolo» (M4-T3). Another player's
//   seat is a <button>; the own seat is not interactive and has no detail
//   (D-063, M10-T13-AC7).
// - Under a lit seat only the wait, without «da»: «ora» under a minute, then
//   «N min», «N h», «N g», rounded down, computed with `now` of GET /table
//   (server time, D-041). An unlit seat shows no wait.
// - Tapping another seat opens its detail, the element named by the seat's
//   aria-controls. Lit seat: «Tocca a <nome> da 3 h (pacchetto arrivato alle
//   14:32).», another day in the user's time zone «… (pacchetto arrivato il
//   7 nov alle 14:32).», under a minute «Tocca a <nome>: pacchetto appena
//   arrivato.». Unlit seat: «Nessun pacchetto da scegliere.».
// - Accessible name of a seat: «<nome>, di turno da 3 h, 2 pacchetti in
//   coda», «<nome>, di turno: pacchetto appena arrivato, 1 pacchetto in
//   coda» or «<nome>, ha scelto» (D-063, M10-T13-AC5); the own seat starts
//   with «<nome> (tu), …» (M10-T13-AC6).
//
// Time: the test rewrites GET /table so `now` is a fixed instant and each
// lit seat's head pack arrived `age` ms before it. The browser runs in
// Europe/Rome (the user's zone is synced from the browser) and its own clock
// is fixed on another day and hour: the page must use the server time.

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// 9 Nov 2026, 17:32 in Rome (CET, UTC+1).
const SERVER_NOW = Date.UTC(2026, 10, 9, 16, 32, 0);
// 10 Nov 2026, 00:20 in Rome; still 9 Nov (23:20) in UTC.
const SERVER_NOW_AFTER_MIDNIGHT = Date.UTC(2026, 10, 9, 23, 20, 0);
// The browser clock: another year, day and hour than the server.
const BROWSER_NOW = new Date(Date.UTC(2027, 1, 3, 5, 7, 0));

test.use({ timezoneId: "Europe/Rome" });

// The age of a lit seat that the test does not set.
const DEFAULT_AGE_MS = 4 * HOUR_MS;

const WAIT_TEXT = /^(ora|\d+ (min|h|g))$/;

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatsOf(page: Page): Locator {
  return tableOf(page).locator("[data-seat]");
}

function seatOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-seat="${seatNo}"]`);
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

// «, 1 pacchetto in coda», «, 2 pacchetti in coda»; nothing with 0 (D-063).
function queuePart(packs: number): string {
  if (packs === 0) {
    return "";
  }
  return packs === 1 ? ", 1 pacchetto in coda" : `, ${packs} pacchetti in coda`;
}

// Rewrites GET /table: `now` is the fixed server instant and every lit seat
// has its head pack `age` ms old (DEFAULT_AGE_MS when `ages` has no entry).
// Change `clock.now` and `ages` between two loads of the page.
type ServerClock = { now: number; ages: Map<number, number> };

async function fakeServerClock(page: Page, clock: ServerClock): Promise<void> {
  await page.route("**/api/drafts/*/table", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as TableBody;
    const seats = body.seats.map((seat) => {
      const age = clock.ages.get(seat.seatNo) ?? DEFAULT_AGE_MS;
      return !seat.lit || seat.headArrivedAt === null
        ? seat
        : { ...seat, headArrivedAt: clock.now - age };
    });
    await route.fulfill({
      response,
      json: { ...body, now: clock.now, seats },
    });
  });
  await page.clock.setFixedTime(BROWSER_NOW);
}

async function openTable(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(seatsOf(page).first()).toBeVisible();
}

// Taps the seat and returns its detail (the element of aria-controls).
async function openDetail(page: Page, seatNo: number): Promise<Locator> {
  const seat = seatOf(page, seatNo);
  await expect(seat).toHaveAttribute("aria-expanded", "false");
  await seat.click();
  await expect(seat).toHaveAttribute("aria-expanded", "true");
  const id = await seat.getAttribute("aria-controls");
  if (id === null || id === "") {
    throw new Error(`seat ${seatNo} has no aria-controls`);
  }
  const detail = page.locator(`[id="${id}"]`);
  await expect(detail).toBeVisible();
  return detail;
}

async function seedThreePlayers(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<RunningDraft> {
  return seedRunningDraft({
    page,
    openContext,
    prefix,
    players: 3,
    packsPerPlayer: 2,
    packSize: 5,
    picksPerPass: 1,
  });
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M10-T10 wait under the seats", () => {
  test("M10-T10-AC1: a lit seat shows only the wait, «ora», «N min», «N h», «N g», rounded down, with the server time; an unlit seat shows none", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac1");
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    const clock: ServerClock = { now: SERVER_NOW, ages: new Map() };
    await fakeServerClock(view, clock);

    const cases: [age: number, text: string][] = [
      [10 * SECOND_MS, "ora"],
      [59 * SECOND_MS, "ora"],
      [60 * SECOND_MS, "1 min"],
      [119 * SECOND_MS, "1 min"],
      [5 * MINUTE_MS, "5 min"],
      [59 * MINUTE_MS + 59 * SECOND_MS, "59 min"],
      [60 * MINUTE_MS, "1 h"],
      [3 * HOUR_MS, "3 h"],
      [23 * HOUR_MS + 59 * MINUTE_MS, "23 h"],
      [24 * HOUR_MS, "1 g"],
      [47 * HOUR_MS, "1 g"],
      [2 * DAY_MS, "2 g"],
    ];
    const seatNos = run.players.map((player) => player.seatNo);

    // Three lit seats at a time: one page load per batch.
    for (let start = 0; start < cases.length; start += seatNos.length) {
      const batch = cases.slice(start, start + seatNos.length);
      clock.ages = new Map(
        batch.map(([age], i) => [seatNos[i] ?? -1, age] as [number, number]),
      );
      await openTable(view, run.draftId);
      for (const [i, [age, text]] of batch.entries()) {
        const player = playerAt(run, i);
        const seat = seatOf(view, player.seatNo);
        await expect(seat).toHaveAttribute("data-lit", "true");
        // Always visible, exactly the wait, without «da» (D-060).
        const wait = seat.getByText(text, { exact: true });
        await expect(wait, `age ${age} ms`).toBeVisible();
        await expect(seat.getByText(WAIT_TEXT)).toHaveCount(1);
        await expect(seat).not.toContainText(/\bda\b/);
        // Under the seat: below the name.
        const name = seat.getByText(nameOf(player), { exact: true });
        const nameBox = await name.boundingBox();
        const waitBox = await wait.boundingBox();
        if (nameBox === null || waitBox === null) {
          throw new Error("wait or name without a box");
        }
        expect(waitBox.y + waitBox.height / 2).toBeGreaterThan(
          nameBox.y + nameBox.height / 2,
        );
      }
    }

    // An unlit seat shows no wait.
    const picker = playerAt(run, 1);
    await pickViaApi(picker.page, run.draftId);
    clock.ages = new Map(seatNos.map((seatNo) => [seatNo, 3 * HOUR_MS]));
    await openTable(view, run.draftId);
    const unlit = seatOf(view, picker.seatNo);
    await expect(unlit).toHaveAttribute("data-lit", "false");
    await expect(
      unlit.getByText(nameOf(picker), { exact: true }),
    ).toBeVisible();
    await expect(unlit.getByText(WAIT_TEXT)).toHaveCount(0);
    await expect(
      seatOf(view, viewer.seatNo).getByText("3 h", { exact: true }),
    ).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t10-ac1-waits.png",
      fullPage: true,
    });
  });
});

// ---- AC2 / AC3 ------------------------------------------------------------

test.describe("M10-T10 seat detail", () => {
  test("M10-T10-AC2: the detail says «Tocca a <nome> da 3 h (pacchetto arrivato alle 14:32).», in the user's time zone", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac2");
    const view = playerAt(run, 0).page;
    const other = playerAt(run, 1);
    const clock: ServerClock = {
      now: SERVER_NOW,
      ages: new Map([[other.seatNo, 3 * HOUR_MS]]),
    };
    await fakeServerClock(view, clock);

    await openTable(view, run.draftId);
    const detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText(
        `Tocca a ${nameOf(other)} da 3 h (pacchetto arrivato alle 14:32).`,
        { exact: true },
      ),
    ).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t10-ac2-same-day.png",
      fullPage: true,
    });
  });

  test("M10-T10-AC2: a pack of another day reads «(pacchetto arrivato il 7 nov alle 14:32).»", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac2_day");
    const view = playerAt(run, 0).page;
    const other = playerAt(run, 1);
    // 7 Nov 14:32 in Rome, 2 days and 3 hours before the server time.
    const clock: ServerClock = {
      now: SERVER_NOW,
      ages: new Map([[other.seatNo, 2 * DAY_MS + 3 * HOUR_MS]]),
    };
    await fakeServerClock(view, clock);

    await openTable(view, run.draftId);
    const detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText(
        `Tocca a ${nameOf(other)} da 2 g (pacchetto arrivato il 7 nov alle 14:32).`,
        { exact: true },
      ),
    ).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t10-ac2-other-day.png",
      fullPage: true,
    });
  });

  test("M10-T10-AC2: the day is the one of the user's time zone, across midnight in Rome", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac2_tz");
    const view = playerAt(run, 0).page;
    const other = playerAt(run, 1);
    // Server time 10 Nov 00:20 in Rome; the pack arrived on 9 Nov 23:50 in
    // Rome (22:50 UTC, the same UTC day as the server time).
    const clock: ServerClock = {
      now: SERVER_NOW_AFTER_MIDNIGHT,
      ages: new Map([[other.seatNo, 30 * MINUTE_MS]]),
    };
    await fakeServerClock(view, clock);

    await openTable(view, run.draftId);
    const detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText(
        `Tocca a ${nameOf(other)} da 30 min (pacchetto arrivato il 9 nov alle 23:50).`,
        { exact: true },
      ),
    ).toBeVisible();
  });

  test("M10-T10-AC3: under a minute the detail says «Tocca a <nome>: pacchetto appena arrivato.»", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac3");
    const view = playerAt(run, 0).page;
    const other = playerAt(run, 2);
    const clock: ServerClock = {
      now: SERVER_NOW,
      ages: new Map([[other.seatNo, 10 * SECOND_MS]]),
    };
    await fakeServerClock(view, clock);

    await openTable(view, run.draftId);
    let detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText(`Tocca a ${nameOf(other)}: pacchetto appena arrivato.`, {
        exact: true,
      }),
    ).toBeVisible();

    // 59 s is still under a minute.
    clock.ages = new Map([[other.seatNo, 59 * SECOND_MS]]);
    await openTable(view, run.draftId);
    detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText(`Tocca a ${nameOf(other)}: pacchetto appena arrivato.`, {
        exact: true,
      }),
    ).toBeVisible();
    await view.screenshot({
      path: "test-results/m10-t10-ac3-just-arrived.png",
      fullPage: true,
    });
  });
});

// ---- AC4 ------------------------------------------------------------------

test.describe("M10-T10 unlit seat detail", () => {
  test("M10-T10-AC4: an unlit seat says «Nessun pacchetto da scegliere.»; the own seat has no detail", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac4");
    const viewer = playerAt(run, 0);
    const other = playerAt(run, 1);
    const view = viewer.page;
    const clock: ServerClock = {
      now: SERVER_NOW,
      ages: new Map([[other.seatNo, 3 * HOUR_MS]]),
    };
    await fakeServerClock(view, clock);

    // Another player picks and has no pack.
    await pickViaApi(other.page, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, other.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    const detail = await openDetail(view, other.seatNo);
    await expect(
      detail.getByText("Nessun pacchetto da scegliere.", { exact: true }),
    ).toBeVisible();
    await expect(detail).not.toContainText("Tocca a");
    await view.screenshot({
      path: "test-results/m10-t10-ac4-unlit.png",
      fullPage: true,
    });

    // The own seat opens no detail (D-063, M10-T13-AC7).
    await seatOf(view, other.seatNo).click();
    await expect(seatOf(view, other.seatNo)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const own = seatOf(view, viewer.seatNo);
    await expect(own).not.toHaveAttribute("aria-expanded");
    await own.click();
    await expect(view.locator("#seat-detail")).toHaveCount(0);
    await expect(view.getByText(/Tocca a te/)).toHaveCount(0);
  });
});

// ---- AC5 ------------------------------------------------------------------

// Neither the text nor any aria-label of the page holds the old wording.
async function expectNoOldTexts(page: Page): Promise<void> {
  await expect(page.getByText(/deve scegliere|da poco/i)).toHaveCount(0);
  await expect(page.locator('[aria-label*="deve scegliere" i]')).toHaveCount(0);
  await expect(page.locator('[aria-label*="da poco" i]')).toHaveCount(0);
}

test.describe("M10-T10 accessible names", () => {
  test("M10-T10-AC5: seats are named «<nome>, di turno da 3 h, N pacchetti in coda», «… di turno: pacchetto appena arrivato, …», «… ha scelto», the own one with «(tu)»; no «deve scegliere» nor «da poco»", async ({
    page,
    openContext,
  }) => {
    const run = await seedThreePlayers(page, openContext, "m10t10_ac5");
    const viewer = playerAt(run, 0);
    const second = playerAt(run, 1);
    const third = playerAt(run, 2);
    const view = viewer.page;
    const clock: ServerClock = {
      now: SERVER_NOW,
      ages: new Map([
        [viewer.seatNo, 3 * HOUR_MS],
        [second.seatNo, 3 * HOUR_MS],
        [third.seatNo, 10 * SECOND_MS],
      ]),
    };
    await fakeServerClock(view, clock);

    await openTable(view, run.draftId);
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(
      `${nameOf(viewer)} (tu), di turno da 3 h${queuePart(1)}`,
    );
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, di turno da 3 h${queuePart(1)}`,
    );
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato${queuePart(1)}`,
    );
    // With a detail open, too.
    await openDetail(view, third.seatNo);
    await expectNoOldTexts(view);

    // The viewer picks (its pack goes to the second seat, round 1: seat + 1),
    // then the second player picks both its packs: both seats have chosen.
    await pickViaApi(view, run.draftId);
    await pickViaApi(second.page, run.draftId);
    await pickViaApi(second.page, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, second.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(seatOf(view, second.seatNo)).toHaveAccessibleName(
      `${nameOf(second)}, ha scelto`,
    );
    await expect(seatOf(view, viewer.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(
      `${nameOf(viewer)} (tu), ha scelto`,
    );
    // The third seat now holds 3 packs: its own and the second seat's two.
    await expect(seatOf(view, third.seatNo)).toHaveAccessibleName(
      `${nameOf(third)}, di turno: pacchetto appena arrivato${queuePart(3)}`,
    );
    await openDetail(view, third.seatNo);
    await expectNoOldTexts(view);
  });
});
