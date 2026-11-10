import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  getPoolViaApi,
  pickViaApi,
  seedDoneDraft,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";
import { expectedFaces, expectedManaCostLabel } from "./mana-label";

// Acceptance tests for M10-T17 (AC3, AC4), Playwright project "dev": the
// mana symbols instead of the `{2}{W}{U}` text (D-071, A-067; D-054). The
// drafts are seeded and played through the API (fixtures.ts): no request
// leaves localhost. The small locators are the ones of d049-picked-cards and
// m6-t4 (a spec file cannot be imported without registering its tests).
//
// UI contract:
// - wherever the app shows a mana cost (the list view of «Le mie carte»,
//   PoolPage rows [data-testid="pool-card"], DeckPage rows
//   [data-testid="deck-card"], the text card .card-text when the image is
//   missing) the cost is one element [data-testid="mana-cost"] with
//   role="img" and the accessible name of manaCostLabel (mirrored in
//   mana-label.ts). Inside it one inline <svg> per known symbol, each hidden
//   from screen readers (aria-hidden="true" on the svg or on a wrapper inside
//   the cost), about as tall as the text. Unknown symbols stay text with their
//   braces; the two faces of a « // » card are separated by «//» on screen.
// - the symbols are drawn in the page: no request for .svg or font files.
// - the coloured symbols stand out on the light background: each symbol is
//   drawn with a <circle>, and every circle has a visible stroke (outline).
// - a long cost does not make the page scroll sideways at 390×844.

const PHONE_WIDTH = 390;
const IMAGE_HOST = "cards.scryfall.io";
const LONG_COST = "{X}{X}{W}{W}{U}{U}{B}{B}";
// Costs written over the pool of the AC4 tests, in pick order: the long one,
// hybrids, phyrexians, colourless, snow, two faces and an unknown symbol.
const REWRITTEN_COSTS = [
  LONG_COST,
  "{1}{R/W}{R/W}",
  "{2/W}{1}{B/P}",
  "{W/U/P}{C}{S}",
  "{3}{U} // {4}{U}{U}",
  "{2}{HW}",
] as const;
// Symbol assets the app must not load: the symbols are inside the app.
const SYMBOL_ASSET = /\.(svg|woff2?|ttf|otf|eot)$/i;

// ---- Helpers ----------------------------------------------------------------

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function hasCost(card: PackCardView): boolean {
  return expectedFaces(card.manaCost).length > 0;
}

// `sweeps` times, every seat with a pack picks once, in seat order.
async function pickSweeps(run: RunningDraft, sweeps: number): Promise<void> {
  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    for (const player of run.players) {
      const current = await getPackViaApi(player.page, run.draftId);
      if (current.pack !== null) {
        await pickViaApi(player.page, run.draftId);
      }
    }
  }
}

// Requests for symbol files (images or fonts) outside the card images.
function spySymbolAssets(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname === IMAGE_HOST) {
      return;
    }
    if (request.resourceType() === "font" || SYMBOL_ASSET.test(url.pathname)) {
      seen.push(request.url());
    }
  });
  return seen;
}

// GET /pool answers with the first cards' costs replaced by `costs`.
async function rewritePoolCosts(
  page: Page,
  draftId: string,
  costs: readonly string[],
): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/drafts/${draftId}/pool`,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { cards: PackCardView[] };
      body.cards = withCosts(body.cards, costs);
      await route.fulfill({ response, json: body });
    },
  );
}

function withCosts(
  cards: readonly PackCardView[],
  costs: readonly string[],
): PackCardView[] {
  return cards.map((card, i) => ({
    ...card,
    manaCost: costs[i] ?? card.manaCost,
  }));
}

function byName(cards: readonly PackCardView[]): Map<string, PackCardView> {
  const map = new Map<string, PackCardView>();
  for (const card of cards) {
    if (map.has(card.name)) {
      throw new Error(`two pool cards named ${card.name}`);
    }
    map.set(card.name, card);
  }
  return map;
}

// ---- Locators ---------------------------------------------------------------

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Le mie carte", exact: true });
}

function myCardsButton(page: Page, count: number): Locator {
  return page.getByRole("button", {
    name: `Le mie carte (${count})`,
    exact: true,
  });
}

function listToggle(dialog: Locator): Locator {
  return dialog
    .getByRole("group", { name: "Vista", exact: true })
    .getByRole("button", { name: "Lista", exact: true });
}

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

function costOf(scope: Locator): Locator {
  return scope.getByTestId("mana-cost");
}

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(gridItems(page).first()).toBeVisible();
}

// Opens «Le mie carte» on the pick screen and switches to the list.
async function openMyCardsList(
  page: Page,
  draftId: string,
  count: number,
): Promise<Locator> {
  await openPick(page, draftId);
  await myCardsButton(page, count).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await listToggle(dialog).click();
  await expect(listToggle(dialog)).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("pool-card")).toHaveCount(count);
  return dialog;
}

// ---- Checks -----------------------------------------------------------------

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type PageStyle = { getPropertyValue(property: string): string };
type PageWindow = { getComputedStyle(target: unknown): PageStyle };

// The cost of `row` is a row of in-app SVG symbols (AC3) named for screen
// readers with manaCostLabel, the single symbols hidden (AC4).
async function expectSymbolCost(
  row: Locator,
  manaCost: string | null,
  what: string,
): Promise<void> {
  const faces = expectedFaces(manaCost);
  if (faces.length === 0) {
    await expect(costOf(row), `${what}: no cost`).toHaveCount(0);
    return;
  }
  const symbols = faces.flat();
  const unknown = symbols.filter((symbol) => !symbol.known);
  const cost = costOf(row);
  await expect(cost, `${what}: one cost`).toHaveCount(1);
  await expect(cost, `${what}: role`).toHaveAttribute("role", "img");
  await expect(cost, `${what}: accessible name`).toHaveAccessibleName(
    expectedManaCostLabel(manaCost),
  );
  await expect(cost.locator("svg"), `${what}: one svg per symbol`).toHaveCount(
    symbols.length - unknown.length,
  );

  // No `{W}` on screen, only the unknown symbols keep their braces.
  let text = await row.innerText();
  for (const symbol of unknown) {
    expect(text, `${what}: unknown ${symbol.text} shown`).toContain(
      symbol.text,
    );
    text = text.replace(symbol.text, "");
  }
  expect(text, `${what}: no braces on screen`).not.toMatch(/[{}]/);
  if (faces.length > 1) {
    expect(await cost.innerText(), `${what}: faces separated`).toContain("//");
  }

  // Each svg is hidden from screen readers, by itself or by a wrapper
  // inside the cost.
  const hidden = await cost.evaluate((element) =>
    [...element.querySelectorAll("svg")].map((svg) => {
      const wrapper = svg.closest('[aria-hidden="true"]');
      return wrapper !== null && element.contains(wrapper);
    }),
  );
  expect(hidden, `${what}: svgs aria-hidden`).not.toContain(false);

  // As tall as the text: between 0.75 and 1.5 times the font size.
  const sizes = await cost.evaluate((element) => {
    const fontSize = parseFloat(
      (globalThis as unknown as PageWindow)
        .getComputedStyle(element)
        .getPropertyValue("font-size"),
    );
    return [...element.querySelectorAll("svg")].map(
      (svg) => svg.getBoundingClientRect().height / fontSize,
    );
  });
  for (const ratio of sizes) {
    expect(ratio, `${what}: svg height / font size`).toBeGreaterThanOrEqual(
      0.75,
    );
    expect(ratio, `${what}: svg height / font size`).toBeLessThanOrEqual(1.5);
  }
}

// Every symbol of the cost is drawn with a circle, and every circle has a
// visible outline (AC4).
async function expectOutlinedCircles(
  cost: Locator,
  what: string,
): Promise<void> {
  const svgs = await cost.evaluate((element) =>
    [...element.querySelectorAll("svg")].map((svg) =>
      [...svg.querySelectorAll("circle")].map((circle) => {
        const style = (globalThis as unknown as PageWindow).getComputedStyle(
          circle,
        );
        return {
          stroke: style.getPropertyValue("stroke"),
          width: parseFloat(style.getPropertyValue("stroke-width")),
        };
      }),
    ),
  );
  expect(svgs.length, `${what}: symbols`).toBeGreaterThan(0);
  for (const [i, circles] of svgs.entries()) {
    expect(
      circles.length,
      `${what}: circles of symbol ${i + 1}`,
    ).toBeGreaterThan(0);
    for (const circle of circles) {
      expect(circle.stroke, `${what}: stroke of symbol ${i + 1}`).not.toMatch(
        /^(|none|transparent|rgba\(0, 0, 0, 0\))$/,
      );
      expect(
        circle.width,
        `${what}: stroke width of symbol ${i + 1}`,
      ).toBeGreaterThan(0);
    }
  }
}

// No horizontal scroll at the phone width: the page, an open dialog and
// every symbol of the long cost stay inside it.
async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, "page scrollWidth").toBeLessThanOrEqual(PHONE_WIDTH);
  }
  const dialog = await page.evaluate<[number, number] | null>(
    "(() => { const d = document.querySelector('dialog[open]'); return d === null ? null : [d.scrollWidth, d.clientWidth]; })()",
  );
  if (dialog !== null) {
    const [scrollWidth, clientWidth] = dialog;
    expect(scrollWidth, "dialog scrollWidth").toBeLessThanOrEqual(clientWidth);
  }
}

async function expectInsidePhone(
  locator: Locator,
  what: string,
): Promise<void> {
  const rights = await locator.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().right),
  );
  for (const right of rights) {
    expect(right, `${what}: right edge`).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// ---- M10-T17-AC3 ------------------------------------------------------------

test.describe("M10-T17-AC3: the costs are in-app SVG symbols", () => {
  test("M10-T17-AC3: the list view of «Le mie carte» shows each cost as SVG symbols, without braces and without symbol requests", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m10t17_list",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const assets = spySymbolAssets(view);
    await pickSweeps(run, 3);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(pool).toHaveLength(6);
    expect(
      pool.filter(hasCost).length,
      "pool cards with a cost",
    ).toBeGreaterThan(0);
    const cards = byName(pool);

    const dialog = await openMyCardsList(view, run.draftId, pool.length);
    const rows = dialog.getByTestId("pool-card");
    for (let i = 0; i < pool.length; i += 1) {
      const row = rows.nth(i);
      const name = (await row.getByTestId("card-name").innerText()).trim();
      const card = cards.get(name);
      if (card === undefined) {
        throw new Error(`row ${i + 1}: unknown card ${name}`);
      }
      await expectSymbolCost(row, card.manaCost, name);
    }
    await view.screenshot({ path: "test-results/m10-t17-ac3-my-cards.png" });
    expect(assets, "requests for symbol files").toEqual([]);
  });

  test("M10-T17-AC3: the pool and deck pages show each cost as SVG symbols, without braces and without symbol requests", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t17_pool",
    });
    const view = playerAt(run, 0).page;
    const assets = spySymbolAssets(view);
    const pool = await getPoolViaApi(view, run.draftId);
    expect(
      pool.filter(hasCost).length,
      "pool cards with a cost",
    ).toBeGreaterThan(0);
    const cards = byName(pool);

    await view.goto(`/d/${run.draftId}/pool`);
    const poolRows = view.getByTestId("pool-card");
    await expect(poolRows).toHaveCount(pool.length);
    for (let i = 0; i < pool.length; i += 1) {
      const row = poolRows.nth(i);
      const name = (await row.getByTestId("card-name").innerText()).trim();
      const card = cards.get(name);
      if (card === undefined) {
        throw new Error(`pool row ${i + 1}: unknown card ${name}`);
      }
      await expectSymbolCost(row, card.manaCost, `pool: ${name}`);
    }
    await view.screenshot({ path: "test-results/m10-t17-ac3-pool.png" });

    await view.goto(`/d/${run.draftId}/deck`);
    await expect(view.getByTestId("deck-card")).toHaveCount(pool.length);
    for (const card of pool) {
      const row = view.locator(
        `[data-testid="deck-card"][data-card-idx="${card.cardIdx}"]`,
      );
      await expectSymbolCost(row, card.manaCost, `deck: ${card.name}`);
    }
    await view.screenshot({ path: "test-results/m10-t17-ac3-deck.png" });
    expect(assets, "requests for symbol files").toEqual([]);
  });

  test("M10-T17-AC3: without card images the text cards of the pick screen show the costs as SVG symbols", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m10t17_text",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    const assets = spySymbolAssets(view);
    // A page route runs before the context routes: every image is missing.
    await view.route(`https://${IMAGE_HOST}/**`, (route) =>
      route.fulfill({ status: 404, body: "" }),
    );
    const current = await getPackViaApi(view, run.draftId);
    if (current.pack === null) {
      throw new Error("the seat has no pack");
    }
    const pack = current.pack.cards;
    expect(
      pack.filter(hasCost).length,
      "pack cards with a cost",
    ).toBeGreaterThan(0);

    await openPick(view, run.draftId);
    await expect(gridItems(view)).toHaveCount(pack.length);
    for (const [i, card] of pack.entries()) {
      const textCard = gridItems(view).nth(i).locator(".card-text");
      await expect(textCard, `text card of ${card.name}`).toBeVisible();
      await expect(textCard).toContainText(card.name);
      await expectSymbolCost(
        textCard,
        card.manaCost,
        `text card: ${card.name}`,
      );
    }
    await view.screenshot({ path: "test-results/m10-t17-ac3-text-cards.png" });
    expect(assets, "requests for symbol files").toEqual([]);
  });
});

// ---- M10-T17-AC4 ------------------------------------------------------------

test.describe("M10-T17-AC4: screen readers, outlines and a long cost", () => {
  test("M10-T17-AC4: in «Le mie carte» each cost is named with manaCostLabel, its symbols are hidden and outlined, and a long cost fits 390×844", async ({
    page,
    openContext,
  }) => {
    const run = await seedRunningDraft({
      page,
      openContext,
      prefix: "m10t17_a11y",
      players: 2,
      packsPerPlayer: 1,
      packSize: 10,
      picksPerPass: 2,
    });
    const view = playerAt(run, 0).page;
    await pickSweeps(run, 3);
    const pool = withCosts(
      await getPoolViaApi(view, run.draftId),
      REWRITTEN_COSTS,
    );
    expect(pool).toHaveLength(REWRITTEN_COSTS.length);
    const cards = byName(pool);
    await rewritePoolCosts(view, run.draftId, REWRITTEN_COSTS);

    const dialog = await openMyCardsList(view, run.draftId, pool.length);
    const rows = dialog.getByTestId("pool-card");
    let longRow: Locator | undefined;
    for (let i = 0; i < pool.length; i += 1) {
      const row = rows.nth(i);
      const name = (await row.getByTestId("card-name").innerText()).trim();
      const card = cards.get(name);
      if (card === undefined) {
        throw new Error(`row ${i + 1}: unknown card ${name}`);
      }
      await expectSymbolCost(row, card.manaCost, name);
      if (card.manaCost === LONG_COST) {
        longRow = row;
      }
    }
    if (longRow === undefined) {
      throw new Error("no row with the long cost");
    }

    // The coloured symbols of the long cost have an outline.
    await expectOutlinedCircles(costOf(longRow), "long cost");
    // The long cost stays inside the phone width.
    await expectFitsPhoneWidth(view);
    await expectInsidePhone(costOf(longRow), "long cost");
    await expectInsidePhone(costOf(longRow).locator("svg"), "long cost symbol");
    await view.screenshot({ path: "test-results/m10-t17-ac4-my-cards.png" });
  });

  test("M10-T17-AC4: on the pool and deck pages a long cost is named with manaCostLabel and fits 390×844", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m10t17_long",
      packSize: REWRITTEN_COSTS.length,
    });
    const view = playerAt(run, 0).page;
    const pool = withCosts(
      await getPoolViaApi(view, run.draftId),
      REWRITTEN_COSTS,
    );
    expect(pool).toHaveLength(REWRITTEN_COSTS.length);
    const long = pool[0];
    if (long === undefined || long.manaCost !== LONG_COST) {
      throw new Error("the long cost is not on the first card");
    }
    await rewritePoolCosts(view, run.draftId, REWRITTEN_COSTS);

    await view.goto(`/d/${run.draftId}/pool`);
    await expect(view.getByTestId("pool-card")).toHaveCount(pool.length);
    const poolRow = view.getByTestId("pool-card").filter({
      has: view.getByTestId("card-name").getByText(long.name, { exact: true }),
    });
    await expectSymbolCost(poolRow, LONG_COST, "pool: long cost");
    await expectOutlinedCircles(costOf(poolRow), "pool: long cost");
    await expectFitsPhoneWidth(view);
    await expectInsidePhone(
      costOf(poolRow).locator("svg"),
      "pool: long cost symbol",
    );
    await view.screenshot({ path: "test-results/m10-t17-ac4-pool.png" });

    await view.goto(`/d/${run.draftId}/deck`);
    await expect(view.getByTestId("deck-card")).toHaveCount(pool.length);
    const deckRow = view.locator(
      `[data-testid="deck-card"][data-card-idx="${long.cardIdx}"]`,
    );
    await expectSymbolCost(deckRow, LONG_COST, "deck: long cost");
    await expectFitsPhoneWidth(view);
    await expectInsidePhone(
      costOf(deckRow).locator("svg"),
      "deck: long cost symbol",
    );
    await view.screenshot({ path: "test-results/m10-t17-ac4-deck.png" });
  });
});
