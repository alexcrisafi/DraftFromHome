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
//   inside the element with aria-label «Tavolo» (M4-T3). Every seat is a
//   <button>, the own one too (D-089, M10-T31-AC3).
// - Tapping a seat opens its bubble [data-seat-bubble="<seatNo>"]
//   (aria-hidden, M10-T31). The detail under the table and its texts
//   (M10-T10-AC2–AC4) are gone with D-089.
// - Accessible name of a seat: «<nome>, di turno da 3 h, 2 pacchetti in
//   coda», «<nome>, di turno: pacchetto appena arrivato, 1 pacchetto in
//   coda» or «<nome>, ha scelto» (D-063, M10-T13-AC5); the own seat starts
//   with «<nome> (tu), …» (unchanged, M10-T31-AC7).
//
// Time: the test rewrites GET /table so `now` is a fixed instant and each
// lit seat's head pack arrived `age` ms before it. The browser runs in
// Europe/Rome (the user's zone is synced from the browser) and its own clock
// is fixed on another day and hour: the page must use the server time.

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

// 9 Nov 2026, 17:32 in Rome (CET, UTC+1).
const SERVER_NOW = Date.UTC(2026, 10, 9, 16, 32, 0);
// The browser clock: another year, day and hour than the server.
const BROWSER_NOW = new Date(Date.UTC(2027, 1, 3, 5, 7, 0));

test.use({ timezoneId: "Europe/Rome" });

// The age of a lit seat that the test does not set.
const DEFAULT_AGE_MS = 4 * HOUR_MS;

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

// Taps a seat (with D-089 a tap opens its aria-hidden bubble, M10-T31):
// the accessible names must not change with it.
async function tapSeat(page: Page, seatNo: number): Promise<void> {
  await seatOf(page, seatNo).click();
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

// M10-T10-AC1 (the wait under a lit seat) is struck by D-080: see
// m10-t23-seat-timer-ring.

// ---- AC2 / AC3 / AC4 -----------------------------------------------------

// M10-T10-AC2, AC3 and AC4 (the detail under the table) are struck by D-089:
// see m10-t31-seat-bubble.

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
    // With a bubble open, too.
    await tapSeat(view, third.seatNo);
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
    await tapSeat(view, third.seatNo);
    await expectNoOldTexts(view);
  });
});
