import type { Locator, Page, Route } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  pickViaApi,
  seedDoneDraft,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T25, Playwright project "dev": after the pick,
// to the table or to the list (D-082). The drafts are seeded and played
// through the API (fixtures.ts): no request leaves localhost.
//
// UI contract, page /d/<id>/pick, after «Conferma» or an autopick (POST
// /autopick at the zero, or GET /pack answering like a pick):
// - queued = 0 and the draft not over: the app goes by itself to the table
//   /d/<id>, with history replace: «In attesa del prossimo pacchetto» never
//   shows and the browser back does not return to /d/<id>/pick (AC1);
// - the pick ends the draft: the app goes by itself to /d/<id>/pool («Le
//   tue carte», «Copia lista»), with history replace (AC2);
// - queued > 0: unchanged, «Hai un altro pacchetto (N in coda).» and «Apri
//   il prossimo pacchetto» on /d/<id>/pick (AC3, D-076, M10-T9-AC30);
// - wherever the app says the draft is over (table, pick page) the text is
//   «Il draft è finito!» (AC4).
// The waiting screen stays for /d/<id>/pick opened directly with no pack.
//
// Time: for the autopick, GET /pack is rewritten so the pack has 5 s left
// and the browser clock is installed and moved by the test, never by
// waiting. POST /autopick is answered by the test after the matching real
// pick through the API, so the server state follows.

test.describe.configure({ timeout: 60_000 });

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const PICK_TIMER_MS = 15 * MINUTE_MS;

const WAITING_TEXT = "In attesa del prossimo pacchetto";
const DONE_TEXT = "Il draft è finito!";
const AUTOPICKED_TEXT = "L'app ha scelto per te.";
const NEXT_PACK_BUTTON = "Apri il prossimo pacchetto";

type DraftShape = {
  players: number;
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
};

// 3 players: with no pick upstream seat 0 has nothing after its first pick.
const THREE: DraftShape = {
  players: 3,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

const TINY: DraftShape = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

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

function seed(
  page: Page,
  openContext: Parameters<typeof seedRunningDraft>[0]["openContext"],
  prefix: string,
  shape: DraftShape,
): Promise<RunningDraft> {
  return seedRunningDraft({ page, openContext, prefix, ...shape });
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

// ---- Locators ---------------------------------------------------------------

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

function button(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

const confirmButton = (page: Page) => button(page, "Conferma");
const nextPackButton = (page: Page) => button(page, NEXT_PACK_BUTTON);

function waitingHeading(page: Page): Locator {
  return page.getByRole("heading", { name: WAITING_TEXT });
}

function queueText(queued: number): string {
  return `Hai un altro pacchetto (${String(queued)} in coda).`;
}

async function selectFirst(page: Page): Promise<void> {
  await expect(gridItems(page).first()).toHaveAttribute(
    "data-selected",
    "false",
  );
  await gridItems(page).first().click();
  await expect(gridItems(page).first()).toHaveAttribute(
    "data-selected",
    "true",
  );
}

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(gridItems(page).first()).toBeVisible();
}

async function expectPath(page: Page, path: string, what: string) {
  await expect.poll(() => pathnameOf(page.url()), { message: what }).toBe(path);
}

// ---- What the page has shown --------------------------------------------

// Records, from the first paint, whether a heading ever said «In attesa del
// prossimo pacchetto» or that the draft is over: the app must go to the
// table or the list without passing through those screens.
const WATCH_SCREENS_SCRIPT = `(() => {
  const waiting = ${JSON.stringify(WAITING_TEXT)};
  globalThis.__m10t25 = { waiting: false, done: false };
  const check = () => {
    for (const node of document.querySelectorAll("h1, h2")) {
      const text = node.textContent || "";
      if (text.includes(waiting)) globalThis.__m10t25.waiting = true;
      if (/^Il draft è finito/.test(text.trim())) globalThis.__m10t25.done = true;
    }
  };
  new MutationObserver(check).observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
  });
})();`;

type Seen = { waiting: boolean; done: boolean };

async function watchScreens(page: Page): Promise<void> {
  await page.addInitScript(WATCH_SCREENS_SCRIPT);
}

async function screensSeen(page: Page): Promise<Seen> {
  return page.evaluate<Seen>(
    "globalThis.__m10t25 ?? { waiting: false, done: false }",
  );
}

// ---- Server time and the autopick ---------------------------------------

// durationMs: the pack's time (M10-T26), 15 min here.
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

// Routes are never removed (see m10-t9-pick-timer): after each test every
// handler still running is awaited and the handlers only fall back.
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

function pickedBody(seatPickNo: number, autopicked: boolean, queued: number) {
  return { pack: null, picked: { seatPickNo, autopicked }, queued };
}

// POST /autopick: the real pick is made through the API (the server's
// state follows), then the answer `body` is given. Returns the calls.
async function routeAutopick(
  page: Page,
  draftId: string,
  fake: FakeTimer,
  body: unknown,
): Promise<number[]> {
  const calls: number[] = [];
  await routeOn(page, "**/api/drafts/*/autopick", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    calls.push(calls.length + 1);
    await pickViaApi(page, draftId);
    fake.override = { pack: null };
    await route.fulfill({ json: body });
  });
  return calls;
}

async function installClock(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + SECOND_MS);
}

async function advance(page: Page, fake: FakeTimer, ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(SECOND_MS, left);
    fake.serverNow += step;
    await page.clock.runFor(step);
    left -= step;
  }
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T25 nothing in the queue: the table", () => {
  test("M10-T25-AC1: after «Conferma» with 0 packs in the queue the app goes to /d/<id> by itself, never showing «In attesa del prossimo pacchetto»; back does not return to the pick page", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac1_conf", THREE);
    const view = playerAt(run, 0).page;
    await watchScreens(view);

    // From the table, as a player does: «Scegli le carte».
    await view.goto(`/d/${run.draftId}`);
    await view
      .getByRole("link", { name: "Scegli le carte", exact: true })
      .click();
    await expectPath(view, `/d/${run.draftId}/pick`, "on the pick page");
    await expect(gridItems(view).first()).toBeVisible();
    await selectFirst(view);
    const answered = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(view).click();
    const picked = (await (await answered).json()) as { queued: number };
    expect(picked.queued).toBe(0);

    await expectPath(view, `/d/${run.draftId}`, "on the table after the pick");
    await expect(view.locator("[data-seat]").first()).toBeVisible();
    await expect(waitingHeading(view)).toHaveCount(0);
    expect((await screensSeen(view)).waiting, "waiting screen shown").toBe(
      false,
    );
    await view.screenshot({ path: "test-results/m10-t25-ac1-table.png" });

    // Back: not the empty pick page (history replace).
    await view.goBack();
    await expect
      .poll(() => pathnameOf(view.url()), { message: "after back" })
      .not.toBe(`/d/${run.draftId}/pick`);
    await expect(waitingHeading(view)).toHaveCount(0);
  });

  test("M10-T25-AC1: after an autopick at the zero with 0 packs in the queue the app goes to /d/<id> by itself, never showing the waiting screen; back does not return to the pick page", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac1_auto", THREE);
    const view = playerAt(run, 0).page;
    await watchScreens(view);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(
      view,
      run.draftId,
      fake,
      pickedBody(1, true, 0),
    );
    await installClock(view);

    await view.goto(`/d/${run.draftId}`);
    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await expectPath(view, `/d/${run.draftId}`, "on the table after autopick");
    await expect(waitingHeading(view)).toHaveCount(0);
    expect((await screensSeen(view)).waiting, "waiting screen shown").toBe(
      false,
    );

    await view.goBack();
    await expect
      .poll(() => pathnameOf(view.url()), { message: "after back" })
      .not.toBe(`/d/${run.draftId}/pick`);
    await expect(waitingHeading(view)).toHaveCount(0);
  });

  test("M10-T25-AC1: when GET /pack answers like a pick (the server autopicked an expired pack) with 0 in the queue, the app goes to /d/<id>", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac1_get", THREE);
    const view = playerAt(run, 0).page;
    await watchScreens(view);
    // The server state: pick 1 made by the app, nothing left in the queue.
    await pickViaApi(view, run.draftId);
    const fake = fakeTimerWithLeft(PICK_TIMER_MS);
    fake.override = pickedBody(1, true, 0);
    await fakePackTimer(view, fake);

    await view.goto(`/d/${run.draftId}/pick`);
    await expectPath(view, `/d/${run.draftId}`, "on the table");
    await expect(waitingHeading(view)).toHaveCount(0);
    expect((await screensSeen(view)).waiting, "waiting screen shown").toBe(
      false,
    );
  });

  // Not a pick: the waiting screen stays for a direct entry with no pack.
  test("M10-T25-AC1: /d/<id>/pick opened directly with no pack still shows «In attesa del prossimo pacchetto» and stays there", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac1_direct", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(view, run.draftId);

    await view.goto(`/d/${run.draftId}/pick`);
    await expect(waitingHeading(view)).toBeVisible();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M10-T25 the last pick: the list", () => {
  test("M10-T25-AC2: after «Conferma» on the last pick of the draft the app goes to /d/<id>/pool («Le tue carte», «Copia lista») by itself; back does not return to the pick page", async ({
    page,
    openContext,
  }) => {
    const { run, last } = await seedOnePickFromTheEnd(
      page,
      openContext,
      "m10t25_ac2_conf",
    );
    const view = last.page;
    await watchScreens(view);

    await view.goto(`/d/${run.draftId}`);
    await openPick(view, run.draftId);
    await selectFirst(view);
    const answered = view.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathnameOf(response.url()) === `/api/drafts/${run.draftId}/picks`,
    );
    await confirmButton(view).click();
    const picked = (await (await answered).json()) as { queued: number };
    expect(picked.queued).toBe(0);

    await expectPath(view, `/d/${run.draftId}/pool`, "on the own list");
    await expect(
      view.getByRole("heading", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
    await expect(button(view, "Copia lista")).toBeVisible();
    await expect(waitingHeading(view)).toHaveCount(0);
    const seen = await screensSeen(view);
    expect(seen.waiting, "waiting screen shown").toBe(false);
    expect(seen.done, "pick page «Il draft è finito» shown").toBe(false);
    await view.screenshot({ path: "test-results/m10-t25-ac2-pool.png" });

    await view.goBack();
    await expect
      .poll(() => pathnameOf(view.url()), { message: "after back" })
      .not.toBe(`/d/${run.draftId}/pick`);
  });

  test("M10-T25-AC2: after a final autopick the app goes to /d/<id>/pool by itself", async ({
    page,
    openContext,
  }) => {
    const { run, last } = await seedOnePickFromTheEnd(
      page,
      openContext,
      "m10t25_ac2_auto",
    );
    const view = last.page;
    await watchScreens(view);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(
      view,
      run.draftId,
      fake,
      pickedBody(TINY.packSize, true, 0),
    );
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await expectPath(view, `/d/${run.draftId}/pool`, "on the own list");
    await expect(
      view.getByRole("heading", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
    const seen = await screensSeen(view);
    expect(seen.waiting, "waiting screen shown").toBe(false);
    expect(seen.done, "pick page «Il draft è finito» shown").toBe(false);
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M10-T25 packs in the queue: unchanged", () => {
  test("M10-T25-AC3: after «Conferma» with a pack in the queue the page stays on /d/<id>/pick with «Hai un altro pacchetto (1 in coda).» and «Apri il prossimo pacchetto»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac3_conf", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);

    await openPick(view, run.draftId);
    await selectFirst(view);
    await confirmButton(view).click();

    await expect(view.getByText(queueText(1), { exact: true })).toBeVisible();
    await expect(nextPackButton(view)).toBeVisible();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);

    await nextPackButton(view).click();
    await expect(gridItems(view)).toHaveCount(4);
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
  });

  test("M10-T25-AC3: after an autopick with a pack in the queue the page stays on /d/<id>/pick with «L'app ha scelto per te.» and «Apri il prossimo pacchetto»", async ({
    page,
    openContext,
  }) => {
    const run = await seed(page, openContext, "m10t25_ac3_auto", THREE);
    const view = playerAt(run, 0).page;
    await pickViaApi(upstreamOfFirst(run).page, run.draftId);
    const fake = fakeTimerWithLeft(5 * SECOND_MS);
    await fakePackTimer(view, fake);
    const autopicks = await routeAutopick(
      view,
      run.draftId,
      fake,
      pickedBody(1, true, 1),
    );
    await installClock(view);

    await openPick(view, run.draftId);
    await advance(view, fake, 6 * SECOND_MS);
    await expect.poll(() => autopicks.length).toBe(1);

    await expect(
      view.getByText(AUTOPICKED_TEXT, { exact: true }),
    ).toBeVisible();
    await expect(view.getByText(queueText(1), { exact: true })).toBeVisible();
    await expect(nextPackButton(view)).toBeVisible();
    expect(pathnameOf(view.url())).toBe(`/d/${run.draftId}/pick`);
  });
});

// ---- AC4 --------------------------------------------------------------------

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

test.describe("M10-T25 a finished draft says it once", () => {
  test("M10-T25-AC4: the table centre of a finished draft reads «Il draft è finito!» (not «Draft finito»), for a player and for the admin who does not play", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t25_ac4_centre",
      adminPlays: false,
    });
    for (const view of [playerAt(run, 0).page, run.admin.page]) {
      await view.goto(`/d/${run.draftId}`);
      await expect(tableOf(view).locator("[data-seat]").first()).toBeVisible();
      await expect(
        tableOf(view).getByText(DONE_TEXT, { exact: true }),
      ).toBeVisible();
      await expect(view.getByText("Draft finito", { exact: true })).toHaveCount(
        0,
      );
    }
    await playerAt(run, 0).page.screenshot({
      path: "test-results/m10-t25-ac4-table.png",
    });
  });

  test("M10-T25-AC4: under the table of a finished draft there is no «Il draft è finito.» paragraph: the sentence is said once, in the centre, for a player and for the admin who does not play", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t25_ac4_once",
      adminPlays: false,
    });
    for (const view of [playerAt(run, 0).page, run.admin.page]) {
      await view.goto(`/d/${run.draftId}`);
      await expect(tableOf(view).locator("[data-seat]").first()).toBeVisible();
      await expect(
        view.getByText("Il draft è finito.", { exact: true }),
      ).toHaveCount(0);
      await expect(view.getByText(/^Il draft è finito/)).toHaveCount(1);
      await expect(tableOf(view).getByText(/^Il draft è finito/)).toHaveCount(
        1,
      );
    }
  });

  test("M10-T25-AC4: under the table of a finished draft a player has no «Pick X di Y» line", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t25_ac4_line",
    });
    const view = playerAt(run, 0).page;
    await view.goto(`/d/${run.draftId}`);
    await expect(tableOf(view).locator("[data-seat]").first()).toBeVisible();
    // The way to the cards is there: the page is the finished table.
    await expect(
      view.getByRole("link", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
    await expect(view.getByText(/\bPick \d+ di \d+/)).toHaveCount(0);
  });

  test("M10-T25-AC4: /d/<id>/pick of a finished draft goes to /d/<id> by itself, with history replace, never showing a «Il draft è finito» heading", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t25_ac4_pick",
    });
    const view = playerAt(run, 0).page;
    await watchScreens(view);

    await view.goto(`/d/${run.draftId}`);
    await expect(tableOf(view).locator("[data-seat]").first()).toBeVisible();
    const before = await view.evaluate<number>("history.length");

    await view.goto(`/d/${run.draftId}/pick`);
    await expectPath(view, `/d/${run.draftId}`, "on the table");
    await expect(tableOf(view).locator("[data-seat]").first()).toBeVisible();
    expect((await screensSeen(view)).done, "done heading shown").toBe(false);
    await expect(
      view.getByRole("heading", { name: /^Il draft è finito/ }),
    ).toHaveCount(0);
    // The pick entry was replaced: one entry more than the table, not two.
    expect(await view.evaluate<number>("history.length")).toBe(before + 1);
  });
});
