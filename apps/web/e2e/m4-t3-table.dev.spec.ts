import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getTableViaApi,
  pickViaApi,
  returnToForeground,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
  type TableBody,
} from "./fixtures";

// Acceptance tests for M4-T3, Playwright project "dev": the oval table and
// the info bar of a running draft (requirements: Interfaccia > Vista del
// tavolo, Barra informazioni; design: API dell'app; A-011, A-012, A-017,
// A-021, D-040, D-041). The drafts are seeded and played through the API
// (fixtures.ts): no request leaves localhost.
//
// UI contract (texts in Italian), draft page /d/<id> with status running or
// done, for every member of the group:
// - an element with aria-label «Tavolo» holds one seat per player. A seat is
//   a <button data-seat="<seatNo>" data-lit="true|false">, with the avatar
//   initials and, below them, the display name of the player (A-021: global
//   name, else username). The DOM text holds the full name; CSS may cut it.
// - A lit seat always shows its wait, without «da» (D-060, M10-T10-AC1):
//   «ora», «5 min», «3 h», «2 g», computed with the server time (`now` of
//   GET /table, D-041). An unlit seat shows no wait.
// - The own seat carries a «tu» marker and sits at the bottom; the other
//   seats follow in seat order, clockwise (D-041).
// - Tapping a seat toggles a detail: aria-expanded "false" ↔ "true" (A-012).
// - The oval rim is [data-testid="table-oval"], border-radius 50%.
// - Players only: <dl aria-label="Informazioni"> with the terms (<dt>) and
//   values (<dd>) «Pacchetto» («r di R»), «Pick» («p di P», decisions,
//   A-011), «Direzione» (an arrow ↻ or ↺), «Carte prese», «Carte in mano»,
//   «Pacchetti in coda» (head pack included, A-017). With packs in the queue
//   a link «Scegli le carte» to /d/<id>/pick, otherwise the text «In attesa
//   di un pacchetto».
// - A member who does not play reads «Non giochi in questo draft» and has
//   no info bar.
// - The page loads GET /table again every 30 s and when it returns to the
//   foreground (D-041).

const PHONE_WIDTH = 390;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const POLL_MS = 30_000;
const OWN_SEAT_MARKER = /^\(?tu\)?$/;

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatsOf(page: Page): Locator {
  return tableOf(page).locator("button[data-seat]");
}

function seatOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`button[data-seat="${seatNo}"]`);
}

function waitTextOf(seat: Locator): Locator {
  return seat.getByText(/^(ora|\d+ (min|h|g))$/);
}

function infoBarOf(page: Page): Locator {
  return page.locator('dl[aria-label="Informazioni"]');
}

// The <dd> right after the <dt> with exactly this text.
function infoValue(page: Page, term: string): Locator {
  return infoBarOf(page).locator(
    `xpath=.//dt[normalize-space()="${term}"]/following-sibling::dd[1]`,
  );
}

async function openTable(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(seatsOf(page).first()).toBeVisible();
}

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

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

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

// Angle of a point around a centre in screen coordinates (y down), in
// degrees 0..360: a growing angle turns clockwise on the screen.
function screenAngle(
  point: { x: number; y: number },
  centre: { x: number; y: number },
): number {
  const degrees =
    (Math.atan2(point.y - centre.y, point.x - centre.x) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M4-T3 oval table", () => {
  test("M4-T3-AC1: the table is an oval with one seat per player and the name under each seat", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac1",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const viewer = playerAt(run, 0);
    await openTable(viewer.page, run.draftId);
    const view = viewer.page;

    // The oval rim.
    const oval = view.getByTestId("table-oval");
    await expect(oval).toBeVisible();
    expect(await computedStyle(oval, "border-radius")).toBe("50%");
    const ovalBox = await boxOf(oval);
    // An oval, not a circle.
    expect(Math.abs(ovalBox.width / ovalBox.height - 1)).toBeGreaterThan(0.1);

    // One seat per player, each with the display name below the avatar.
    await expect(seatsOf(view)).toHaveCount(run.players.length);
    for (const player of run.players) {
      const seat = seatOf(view, player.seatNo);
      await expect(seat).toHaveCount(1);
      const name = seat.getByText(displayNameOf(player.name), { exact: true });
      await expect(name).toBeVisible();
      const seatBox = await boxOf(seat);
      const nameBox = await boxOf(name);
      expect(centreOf(nameBox).y).toBeGreaterThan(centreOf(seatBox).y);
    }

    // The own seat carries «tu»; the others do not.
    for (const player of run.players) {
      await expect(
        seatOf(view, player.seatNo).getByText(OWN_SEAT_MARKER),
      ).toHaveCount(player.seatNo === viewer.seatNo ? 1 : 0);
    }

    // The seat centres lie on an ellipse around the centre of the oval:
    // least-squares fit of x²·u + y²·v = 1 (axes 1/√u, 1/√v).
    const centre = centreOf(ovalBox);
    const points: { seatNo: number; x: number; y: number }[] = [];
    for (const player of run.players) {
      const c = centreOf(await boxOf(seatOf(view, player.seatNo)));
      points.push({ seatNo: player.seatNo, x: c.x, y: c.y });
    }
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    let sx = 0;
    let sy = 0;
    for (const p of points) {
      const x2 = (p.x - centre.x) ** 2;
      const y2 = (p.y - centre.y) ** 2;
      sxx += x2 * x2;
      sxy += x2 * y2;
      syy += y2 * y2;
      sx += x2;
      sy += y2;
    }
    const det = sxx * syy - sxy * sxy;
    expect(Math.abs(det)).toBeGreaterThan(0);
    const u = (sx * syy - sy * sxy) / det;
    const v = (sy * sxx - sx * sxy) / det;
    expect(u).toBeGreaterThan(0);
    expect(v).toBeGreaterThan(0);
    const semiX = 1 / Math.sqrt(u);
    const semiY = 1 / Math.sqrt(v);
    expect(semiX / (ovalBox.width / 2)).toBeGreaterThan(0.5);
    expect(semiX / (ovalBox.width / 2)).toBeLessThan(1.8);
    expect(semiY / (ovalBox.height / 2)).toBeGreaterThan(0.5);
    expect(semiY / (ovalBox.height / 2)).toBeLessThan(1.8);
    for (const p of points) {
      const r =
        ((p.x - centre.x) / semiX) ** 2 + ((p.y - centre.y) / semiY) ** 2;
      expect(Math.abs(r - 1), `seat ${p.seatNo} off the ellipse`).toBeLessThan(
        0.3,
      );
    }

    // D-041: the own seat at the bottom, the others clockwise in seat order.
    const own = points.find((p) => p.seatNo === viewer.seatNo);
    if (own === undefined) {
      throw new Error("own seat not measured");
    }
    for (const p of points) {
      expect(p.y).toBeLessThanOrEqual(own.y);
    }
    expect(Math.abs(own.x - centre.x)).toBeLessThan(ovalBox.width / 4);
    const ownAngle = screenAngle(own, centre);
    const n = run.players.length;
    let previous = 0;
    for (let k = 1; k < n; k += 1) {
      const seatNo = (viewer.seatNo + k) % n;
      const point = points.find((p) => p.seatNo === seatNo);
      if (point === undefined) {
        throw new Error(`seat ${seatNo} not measured`);
      }
      const relative = (screenAngle(point, centre) - ownAngle + 360) % 360;
      expect(relative, `seat ${seatNo} clockwise`).toBeGreaterThan(previous);
      previous = relative;
    }

    // Seats do not overlap.
    const boxes = await Promise.all(
      run.players.map((player) => boxOf(seatOf(view, player.seatNo))),
    );
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (a === undefined || b === undefined) {
          throw new Error("missing box");
        }
        expect(overlaps(a, b), `seats ${i} and ${j} overlap`).toBe(false);
      }
    }

    await view.screenshot({
      path: "test-results/m4-t3-ac1-table.png",
      fullPage: true,
    });
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M4-T3 lit seats", () => {
  test("M4-T3-AC2: a seat is lit while the player has packs in the queue, unlit otherwise", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac2",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const picker = playerAt(run, 0);
    const neighbour = playerAt(run, 1);
    const other = playerAt(run, 2);
    const view = other.page;

    // At the start every seat has its own pack.
    await openTable(view, run.draftId);
    for (const player of run.players) {
      await expect(seatOf(view, player.seatNo)).toHaveAttribute(
        "data-lit",
        "true",
      );
    }

    // The picker picks: its pack goes to the next seat (round 1: seat + 1).
    await pickViaApi(picker.page, run.draftId);
    const table = await getTableViaApi(view, run.draftId);
    expect(table.seats[picker.seatNo]?.queueLength).toBe(0);
    expect(table.seats[neighbour.seatNo]?.queueLength).toBe(2);

    await openTable(view, run.draftId);
    await expect(seatOf(view, picker.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(seatOf(view, neighbour.seatNo)).toHaveAttribute(
      "data-lit",
      "true",
    );
    await expect(seatOf(view, other.seatNo)).toHaveAttribute(
      "data-lit",
      "true",
    );
    await view.screenshot({
      path: "test-results/m4-t3-ac2-one-unlit.png",
      fullPage: true,
    });

    // The neighbour picks twice: its queue is empty, the picker's is not.
    await pickViaApi(neighbour.page, run.draftId);
    await pickViaApi(neighbour.page, run.draftId);
    await openTable(view, run.draftId);
    await expect(seatOf(view, neighbour.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await expect(seatOf(view, other.seatNo)).toHaveAttribute(
      "data-lit",
      "true",
    );
    await expect(seatOf(view, picker.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
  });
});

// ---- AC3 ------------------------------------------------------------------

test.describe("M4-T3 wait times", () => {
  test("M4-T3-AC3: every lit seat always shows how long the player has been waiting, unlit seats show none", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac3",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const picker = playerAt(run, 0);
    const view = playerAt(run, 2).page;

    await pickViaApi(picker.page, run.draftId);
    await openTable(view, run.draftId);
    for (const player of run.players) {
      const seat = seatOf(view, player.seatNo);
      if (player.seatNo === picker.seatNo) {
        await expect(seat).toHaveAttribute("data-lit", "false");
        await expect(waitTextOf(seat)).toHaveCount(0);
      } else {
        await expect(seat).toHaveAttribute("data-lit", "true");
        // Always visible: no tap needed (A-012).
        await expect(waitTextOf(seat)).toBeVisible();
      }
    }

    // Tapping a seat toggles its detail (A-012).
    const tapped = seatOf(view, picker.seatNo);
    await expect(tapped).toHaveAttribute("aria-expanded", "false");
    await tapped.click();
    await expect(tapped).toHaveAttribute("aria-expanded", "true");
    await tapped.click();
    await expect(tapped).toHaveAttribute("aria-expanded", "false");
  });

  test("M4-T3-AC3: the wait is computed with the server time («3 h», «5 min»)", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac3_time",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const view = playerAt(run, 0).page;
    const threeHours = playerAt(run, 0).seatNo;
    const fiveMinutes = playerAt(run, 1).seatNo;
    const justNow = playerAt(run, 2).seatNo;

    // The server answers as if the packs arrived 3 h, 5 min and 10 s ago.
    await view.route("**/api/drafts/*/table", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as TableBody;
      const ages = new Map<number, number>([
        [threeHours, 3 * HOUR_MS],
        [fiveMinutes, 5 * MINUTE_MS],
        [justNow, 10_000],
      ]);
      const seats = body.seats.map((seat) => {
        const age = ages.get(seat.seatNo);
        return age === undefined || seat.headArrivedAt === null
          ? seat
          : { ...seat, headArrivedAt: body.now - age };
      });
      await route.fulfill({ response, json: { ...body, seats } });
    });

    await openTable(view, run.draftId);
    await expect(
      seatOf(view, threeHours).getByText("3 h", { exact: true }),
    ).toBeVisible();
    await expect(
      seatOf(view, fiveMinutes).getByText("5 min", { exact: true }),
    ).toBeVisible();
    await expect(waitTextOf(seatOf(view, justNow))).toBeVisible();
    await view.screenshot({
      path: "test-results/m4-t3-ac3-waits.png",
      fullPage: true,
    });
  });
});

// ---- AC4 ------------------------------------------------------------------

async function expectInfoBar(
  page: Page,
  values: {
    pack: string;
    pick: string;
    taken: string;
    inHand: string;
    queued: string;
  },
): Promise<void> {
  await expect(infoBarOf(page)).toBeVisible();
  await expect(infoValue(page, "Pacchetto")).toHaveText(values.pack);
  await expect(infoValue(page, "Pick")).toHaveText(values.pick);
  await expect(infoValue(page, "Direzione")).toHaveText(/[↻↺]/);
  await expect(infoValue(page, "Carte prese")).toHaveText(values.taken);
  await expect(infoValue(page, "Carte in mano")).toHaveText(values.inHand);
  await expect(infoValue(page, "Pacchetti in coda")).toHaveText(values.queued);
}

async function expectInfoBarFollowsApi(
  page: Page,
  draftId: string,
): Promise<void> {
  const table = await getTableViaApi(page, draftId);
  if (table.me === null) {
    throw new Error("the viewer has no seat");
  }
  const { info } = table.me;
  await expectInfoBar(page, {
    pack: `${info.round} di ${info.totalRounds}`,
    pick: `${info.pick} di ${info.totalPicks}`,
    taken: String(info.cardsTaken),
    inHand: String(info.cardsInHand),
    queued: String(info.packsInQueue),
  });
}

test.describe("M4-T3 info bar", () => {
  test("M4-T3-AC4: the bar shows pack and pick, direction, cards taken, cards in hand and queued packs", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac4",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const viewer = playerAt(run, 0);
    const upstream = playerAt(run, run.players.length - 1);
    const view = viewer.page;
    const pickLink = view.getByRole("link", { name: "Scegli le carte" });
    const waiting = view.getByText("In attesa di un pacchetto");

    // Start: pack 1 of 2, pick 1 of 5, nothing taken, 5 cards, 1 pack.
    await openTable(view, run.draftId);
    await expectInfoBar(view, {
      pack: "1 di 2",
      pick: "1 di 5",
      taken: "0",
      inHand: "5",
      queued: "1",
    });
    await expectInfoBarFollowsApi(view, run.draftId);
    await expect(pickLink).toHaveAttribute("href", `/d/${run.draftId}/pick`);
    await expect(waiting).toHaveCount(0);
    await view.screenshot({
      path: "test-results/m4-t3-ac4-start.png",
      fullPage: true,
    });

    // The viewer picks: pick 2 of 5, 1 taken, no pack in hand.
    await pickViaApi(view, run.draftId);
    await openTable(view, run.draftId);
    await expectInfoBar(view, {
      pack: "1 di 2",
      pick: "2 di 5",
      taken: "1",
      inHand: "0",
      queued: "0",
    });
    await expectInfoBarFollowsApi(view, run.draftId);
    await expect(pickLink).toHaveCount(0);
    await expect(waiting).toBeVisible();
    await view.screenshot({
      path: "test-results/m4-t3-ac4-waiting.png",
      fullPage: true,
    });

    // The upstream seat picks: its pack (4 cards) reaches the viewer.
    await pickViaApi(upstream.page, run.draftId);
    await openTable(view, run.draftId);
    await expectInfoBar(view, {
      pack: "1 di 2",
      pick: "2 di 5",
      taken: "1",
      inHand: "4",
      queued: "1",
    });
    await expectInfoBarFollowsApi(view, run.draftId);
    await expect(pickLink).toBeVisible();
    await expect(waiting).toHaveCount(0);
  });

  test("M4-T3-AC4: a member who does not play sees the table without the info bar", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac4_np",
      players: 3,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
      adminPlays: false,
    });
    await openTable(page, run.draftId);
    await expect(seatsOf(page)).toHaveCount(run.players.length);
    await expect(page.getByText("Non giochi in questo draft")).toBeVisible();
    await expect(infoBarOf(page)).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Scegli le carte" }),
    ).toHaveCount(0);
    await expect(tableOf(page).getByText(OWN_SEAT_MARKER)).toHaveCount(0);
  });
});

// ---- AC5 ------------------------------------------------------------------

test.describe("M4-T3 refresh", () => {
  test("M4-T3-AC5: the page loads the table every 30 seconds and when it returns to the foreground", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac5",
      players: 3,
      packsPerPlayer: 2,
      packSize: 5,
      picksPerPass: 1,
    });
    const first = playerAt(run, 0);
    const second = playerAt(run, 1);
    const view = playerAt(run, 2).page;
    const tablePath = `/api/drafts/${run.draftId}/table`;
    let tableCalls = 0;
    view.on("request", (request) => {
      if (
        request.method() === "GET" &&
        pathnameOf(request.url()) === tablePath
      ) {
        tableCalls += 1;
      }
    });

    await view.clock.install();
    await openTable(view, run.draftId);
    await expect(seatOf(view, first.seatNo)).toHaveAttribute(
      "data-lit",
      "true",
    );
    await view.waitForLoadState("networkidle");
    // From here the page time moves only when the test says so.
    await view.clock.pauseAt(Date.now() + 1_000);
    const loaded = tableCalls;
    expect(loaded).toBeGreaterThan(0);

    // Every 30 s: one more GET, and the page shows the new state.
    await pickViaApi(first.page, run.draftId);
    await view.clock.runFor(POLL_MS);
    await expect.poll(() => tableCalls).toBe(loaded + 1);
    await expect(seatOf(view, first.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
    await view.clock.runFor(POLL_MS);
    await expect.poll(() => tableCalls).toBe(loaded + 2);

    // Back to the foreground: one more GET, without waiting 30 s.
    const beforeForeground = tableCalls;
    await expect(seatOf(view, second.seatNo)).toHaveAttribute(
      "data-lit",
      "true",
    );
    await pickViaApi(second.page, run.draftId);
    await pickViaApi(second.page, run.draftId);
    await returnToForeground(view);
    await expect
      .poll(() => tableCalls)
      .toBeGreaterThanOrEqual(beforeForeground + 1);
    await expect(seatOf(view, second.seatNo)).toHaveAttribute(
      "data-lit",
      "false",
    );
  });
});

// ---- AC6 ------------------------------------------------------------------

test.describe("M4-T3 phone width", () => {
  test("M4-T3-AC6: at 390×844 the page has no horizontal scroll, with 8 players and long names", async ({
    page,
    openContext,
  }) => {
    // Eight users to seed: more time than the default.
    test.slow();
    // Prefix of 17 characters: the admin's name has 32, the others 29.
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m4t3_ac6_longname",
      players: 8,
      packsPerPlayer: 1,
      packSize: 5,
      picksPerPass: 1,
    });
    expect(run.admin.name).toHaveLength(32);
    // One unlit seat, so both kinds of seat are on the page.
    await pickViaApi(playerAt(run, 3).page, run.draftId);

    await openTable(page, run.draftId);
    await expect(seatsOf(page)).toHaveCount(8);
    await expect(infoBarOf(page)).toBeVisible();
    for (const player of run.players) {
      const seat = seatOf(page, player.seatNo);
      await expect(
        seat.getByText(displayNameOf(player.name), { exact: true }),
      ).toBeVisible();
      const box = await boxOf(seat);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE_WIDTH);
    }
    const widths = await page.evaluate<number[]>(
      "[document.documentElement.scrollWidth, document.body.scrollWidth]",
    );
    for (const width of widths) {
      expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
    }
    await page.screenshot({
      path: "test-results/m4-t3-ac6-eight-players.png",
      fullPage: true,
    });
  });
});
