import type { BrowserContext, Locator, Page, Request } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T11, Playwright project "dev": the quick tap in
// the grid of the pick screen (D-061, A-053, A-056; changes D-053). The
// drafts are seeded through the API (fixtures.ts). Card images of
// cards.scryfall.io are served by the local 488×680 image (routeCardImages):
// no request leaves localhost.
//
// UI contract (texts in Italian), pick screen /d/<id>/pick:
// - the overview grid (the default): one <button data-selected="true|false">
//   per card, in pack order, holding the card <img> (alt = card name). The
//   accessible name is «Nome» or «Nome, selezionata»; no aria-pressed. A
//   selected card has the accessible description «Tocca di nuovo per
//   vederla a schermo intero». Every grid button has the computed
//   `touch-action: manipulation`;
// - a tap (or Enter / Space) on an unselected card selects it and the
//   overview stays: the purple outline of M4-T4-AC12 and «Selezionate k di
//   n» update, nothing is sent to the server. With n = 1 the selection moves
//   to the new card; with n = 2 the new card is added while fewer than 2 are
//   selected, otherwise it takes the place of the first one chosen (A-053);
// - a tap on a selected card opens it alone, in [data-testid="card-frame"],
//   with the counter «i / N», «Carta precedente», «Carta successiva»; the
//   selection does not change;
// - full screen: on a selected card a button «Deseleziona», on an unselected
//   one «Seleziona» (same rules as the grid, A-056); both go back to the
//   overview. No «Selezionata» button, no aria-pressed on either.
//   The X «Chiudi la carta» (D-073) goes back without a change. After
//   «Seleziona», «Deseleziona» or «Chiudi la carta» the focus is
//   on that card in the grid;
// - «Conferma» in [data-testid="confirm-bar"] sends POST /picks
//   {seatPickNo, cardIdxs} (M4-T4-AC13 unchanged).

const SELECTED_DESCRIPTION = "Tocca di nuovo per vederla a schermo intero";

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

async function packCards(page: Page, draftId: string): Promise<PackCardView[]> {
  const body = await getPackViaApi(page, draftId);
  if (body.pack === null) {
    throw new Error("the seat has no pack");
  }
  return body.pack.cards;
}

function cardAt(cards: readonly PackCardView[], index: number): PackCardView {
  const card = cards[index];
  if (card === undefined) {
    throw new Error(`no card at ${index}`);
  }
  return card;
}

function picksRequest(page: Page, draftId: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      pathnameOf(request.url()) === `/api/drafts/${draftId}/picks`,
  );
}

// Every API request of the page from now on, except the polling of the pack
// (GET /pack every 30 s and back in the foreground, D-041).
function spyApiRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const path = pathnameOf(request.url());
    if (!path.startsWith("/api/")) {
      return;
    }
    if (request.method() === "GET" && path.endsWith("/pack")) {
      return;
    }
    seen.push(`${request.method()} ${path}`);
  });
  return seen;
}

// ---- Locators ---------------------------------------------------------------

function button(page: Page, name: string | RegExp): Locator {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

const selectButton = (page: Page) => button(page, "Seleziona");
const unselectButton = (page: Page) => button(page, "Deseleziona");
const oldSelectedButton = (page: Page) => button(page, "Selezionata");
const nextButton = (page: Page) => button(page, "Carta successiva");
const previousButton = (page: Page) => button(page, "Carta precedente");
// The X «Chiudi la carta» of the single view (D-073, M10-T15-AC16).
const backToOverview = (page: Page) => button(page, "Chiudi la carta");

function confirmButton(page: Page): Locator {
  return page
    .getByTestId("confirm-bar")
    .getByRole("button", { name: "Conferma", exact: true });
}

function frameOf(page: Page): Locator {
  return page.getByTestId("card-frame");
}

function frameImage(page: Page): Locator {
  return frameOf(page).locator("img");
}

function gridItems(page: Page): Locator {
  return page.locator("main button[data-selected]").filter({ visible: true });
}

function gridItem(page: Page, index: number): Locator {
  return gridItems(page).nth(index);
}

function selectedText(page: Page, k: number, n: number): Locator {
  return page.getByText(new RegExp(`Selezionate ${k} di ${n}(?!\\d)`)).first();
}

function counter(page: Page, i: number, total: number): Locator {
  return page.getByText(new RegExp(`^${i} / ${total}$`));
}

async function openPick(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pick`);
  await expect(gridItems(page).first()).toBeVisible();
}

// The overview of `names` (pack order), no single frame, exactly the cards
// at `selected` selected, with their accessible names.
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
    await expect(
      gridItem(page, i),
      `accessible name of card ${i + 1}`,
    ).toHaveAccessibleName(isSelected ? `${name}, selezionata` : name);
  }
}

// The single view of card `index` (0-based) of `names`.
async function expectSingle(
  page: Page,
  names: readonly string[],
  index: number,
): Promise<void> {
  await expect(frameImage(page)).toHaveCount(1);
  await expect(frameImage(page)).toHaveAttribute("alt", names[index] ?? "?");
  await expect(counter(page, index + 1, names.length)).toBeVisible();
  await expect(gridItems(page)).toHaveCount(0);
}

// ---- Style ------------------------------------------------------------------

type PageStyle = { getPropertyValue(property: string): string };
type PageWindow = { getComputedStyle(target: unknown): PageStyle };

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

// Nothing focused: a focus ring must not count as a selection outline.
async function blurActive(page: Page): Promise<void> {
  await page.evaluate(
    "(() => { const active = document.activeElement; if (active && active !== document.body && typeof active.blur === 'function') { active.blur(); } })()",
  );
}

async function seedPick(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  picksPerPass: number,
  packSize: number,
): Promise<{ run: RunningDraft; view: Page; cards: PackCardView[] }> {
  const run = await seedRunningDraft({
    page,
    openContext,
    prefix,
    players: 2,
    packsPerPlayer: 1,
    packSize,
    picksPerPass,
  });
  const view = playerAt(run, 0).page;
  const cards = await packCards(view, run.draftId);
  expect(cards).toHaveLength(packSize);
  await openPick(view, run.draftId);
  return { run, view, cards };
}

// ---- AC1 ----------------------------------------------------------------------

test.describe("M10-T11 a tap selects", () => {
  test("M10-T11-AC1: a tap on an unselected card selects it and the overview stays, with the purple outline and «Selezionate k di n»; no request; touch-action manipulation", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac1",
      1,
      5,
    );
    const names = cards.map((card) => card.name);
    await expectOverview(view, names, []);
    await expect(selectedText(view, 0, 1)).toBeVisible();

    // A quick double tap does not zoom the page: every grid card leaves
    // double taps to the app.
    for (let i = 0; i < names.length; i += 1) {
      expect(
        await computedStyle(gridItem(view, i), "touch-action"),
        `touch-action of grid card ${i + 1}`,
      ).toBe("manipulation");
    }

    const requests = spyApiRequests(view);
    await gridItem(view, 1).tap();

    // Still the overview, card 2 selected.
    await expectOverview(view, names, [1]);
    await expect(selectedText(view, 1, 1)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    // The outline of M4-T4-AC12, in --color-primary.
    await blurActive(view);
    const primary = await primaryColour(view);
    expect(await computedStyle(gridItem(view, 1), "outline-style")).toBe(
      "solid",
    );
    expect(await computedStyle(gridItem(view, 1), "outline-color")).toBe(
      primary,
    );
    expect(await computedStyle(gridItem(view, 0), "outline-style")).toBe(
      "none",
    );
    await view.screenshot({ path: "test-results/m10-t11-ac1-selected.png" });

    // Nothing went to the server.
    expect(requests, "API requests after the tap").toEqual([]);
  });
});

// ---- AC2 ----------------------------------------------------------------------

test.describe("M10-T11 a tap on the selected card opens it", () => {
  test("M10-T11-AC2: a tap on a selected card opens it full screen with «i / N»; the selection does not change", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac2",
      1,
      5,
    );
    const names = cards.map((card) => card.name);

    await gridItem(view, 2).tap();
    await expectOverview(view, names, [2]);

    // The second tap on the same card: full screen, card 3 of 5.
    await gridItem(view, 2).tap();
    await expectSingle(view, names, 2);
    await expect(selectedText(view, 1, 1)).toBeVisible();
    await expect(unselectButton(view)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();
    await view.screenshot({ path: "test-results/m10-t11-ac2-single.png" });

    // Back to the overview: the same selection.
    await backToOverview(view).click();
    await expectOverview(view, names, [2]);
    await expect(selectedText(view, 1, 1)).toBeVisible();
  });

  test("M10-T11-AC2: with Pick 2 and two cards selected, a tap on one of them opens it and keeps both", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac2_p2",
      2,
      6,
    );
    const names = cards.map((card) => card.name);

    await gridItem(view, 0).tap();
    await gridItem(view, 4).tap();
    await expectOverview(view, names, [0, 4]);

    await gridItem(view, 0).tap();
    await expectSingle(view, names, 0);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await backToOverview(view).click();
    await expectOverview(view, names, [0, 4]);
    await expect(selectedText(view, 2, 2)).toBeVisible();
  });
});

// ---- AC3 ----------------------------------------------------------------------

test.describe("M10-T11 Pick 1", () => {
  test("M10-T11-AC3: with Pick 1 a tap on another card moves the selection: one card stays selected", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac3",
      1,
      5,
    );
    const names = cards.map((card) => card.name);

    await gridItem(view, 0).tap();
    await expectOverview(view, names, [0]);
    await expect(selectedText(view, 1, 1)).toBeVisible();

    await gridItem(view, 3).tap();
    await expectOverview(view, names, [3]);
    await expect(selectedText(view, 1, 1)).toBeVisible();

    await gridItem(view, 1).tap();
    await expectOverview(view, names, [1]);
    await expect(selectedText(view, 1, 1)).toBeVisible();
    await expect(view.locator('main button[data-selected="true"]')).toHaveCount(
      1,
    );
  });
});

// ---- AC4 ----------------------------------------------------------------------

test.describe("M10-T11 Pick 2", () => {
  test("M10-T11-AC4: with Pick 2 a tap adds the card while fewer than 2 are selected, then the new card takes the place of the first one chosen; never more than 2", async ({
    page,
    openContext,
  }) => {
    const { run, view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac4",
      2,
      6,
    );
    const names = cards.map((card) => card.name);
    const selectedItems = view.locator('main button[data-selected="true"]');

    await gridItem(view, 0).tap();
    await expectOverview(view, names, [0]);
    await expect(selectedText(view, 1, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeDisabled();

    await gridItem(view, 1).tap();
    await expectOverview(view, names, [0, 1]);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(confirmButton(view)).toBeEnabled();

    // Two selected: card 3 takes the place of card 1, the first chosen.
    await gridItem(view, 2).tap();
    await expectOverview(view, names, [1, 2]);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(selectedItems).toHaveCount(2);

    // Then card 4 takes the place of card 2, now the first chosen.
    await gridItem(view, 3).tap();
    await expectOverview(view, names, [2, 3]);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(selectedItems).toHaveCount(2);

    // The order of choice counts, not the order of the grid: 6 then 1
    // replace 3 and 4 in the order they were chosen.
    await gridItem(view, 5).tap();
    await expectOverview(view, names, [3, 5]);
    await gridItem(view, 0).tap();
    await expectOverview(view, names, [0, 5]);
    await expect(selectedItems).toHaveCount(2);
    await expect(selectedText(view, 2, 2)).toBeVisible();

    // The confirm sends exactly those two.
    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).click();
    const body = (await sent).postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect([...body.cardIdxs].sort((a, b) => a - b)).toEqual(
      [cardAt(cards, 0).cardIdx, cardAt(cards, 5).cardIdx].sort(
        (a, b) => a - b,
      ),
    );
  });
});

// ---- AC5 ----------------------------------------------------------------------

test.describe("M10-T11 full screen buttons", () => {
  test("M10-T11-AC5: full screen, «Deseleziona» removes the selection and goes back; «Seleziona» with Pick 2 adds, or replaces the first chosen (A-056), and goes back; no «Selezionata»", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac5",
      2,
      6,
    );
    const names = cards.map((card) => card.name);

    // «Deseleziona» on a selected card.
    await gridItem(view, 0).tap();
    await gridItem(view, 0).tap();
    await expectSingle(view, names, 0);
    await expect(unselectButton(view)).toBeVisible();
    await expect(unselectButton(view)).not.toHaveAttribute("aria-pressed");
    await expect(selectButton(view)).toHaveCount(0);
    await expect(oldSelectedButton(view)).toHaveCount(0);
    await view.screenshot({ path: "test-results/m10-t11-ac5-unselect.png" });
    await unselectButton(view).click();
    await expectOverview(view, names, []);
    await expect(selectedText(view, 0, 2)).toBeVisible();

    // One selected: «Seleziona» on another card adds it.
    await gridItem(view, 0).tap();
    await gridItem(view, 0).tap();
    await expectSingle(view, names, 0);
    await nextButton(view).click();
    await expectSingle(view, names, 1);
    await expect(selectButton(view)).toBeVisible();
    await expect(selectButton(view)).toBeEnabled();
    await expect(selectButton(view)).not.toHaveAttribute("aria-pressed");
    await expect(unselectButton(view)).toHaveCount(0);
    await expect(oldSelectedButton(view)).toHaveCount(0);
    await selectButton(view).click();
    await expectOverview(view, names, [0, 1]);
    await expect(selectedText(view, 2, 2)).toBeVisible();

    // Two selected: «Seleziona» on card 4 takes the place of card 1.
    await gridItem(view, 1).tap();
    await expectSingle(view, names, 1);
    await nextButton(view).click();
    await nextButton(view).click();
    await expectSingle(view, names, 3);
    await expect(selectButton(view)).toBeEnabled();
    await view.screenshot({
      path: "test-results/m10-t11-ac5-select-full.png",
    });
    await selectButton(view).click();
    await expectOverview(view, names, [1, 3]);
    await expect(selectedText(view, 2, 2)).toBeVisible();
    await expect(view.locator('main button[data-selected="true"]')).toHaveCount(
      2,
    );
  });

  test("M10-T11-AC5: with Pick 1, «Seleziona» on another card reached with the arrows moves the selection and goes back", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac5_p1",
      1,
      5,
    );
    const names = cards.map((card) => card.name);

    await gridItem(view, 3).tap();
    await gridItem(view, 3).tap();
    await expectSingle(view, names, 3);
    await expect(unselectButton(view)).toBeVisible();
    await previousButton(view).click();
    await previousButton(view).click();
    await expectSingle(view, names, 1);
    await expect(selectButton(view)).toBeEnabled();
    await expect(oldSelectedButton(view)).toHaveCount(0);
    await selectButton(view).click();
    await expectOverview(view, names, [1]);
    await expect(selectedText(view, 1, 1)).toBeVisible();
  });
});

// ---- AC6 ----------------------------------------------------------------------

test.describe("M10-T11 a pick in two taps", () => {
  test("M10-T11-AC6: with Pick 1 a pick takes two taps, a card and «Conferma», which sends POST /picks with that card", async ({
    page,
    openContext,
  }) => {
    const { run, view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac6",
      1,
      5,
    );
    const chosen = cardAt(cards, 2);

    // Tap 1: the card.
    await gridItem(view, 2).tap();
    await expect(frameOf(view)).toHaveCount(0);
    await expect(confirmButton(view)).toBeEnabled();

    // Tap 2: «Conferma».
    const sent = picksRequest(view, run.draftId);
    await confirmButton(view).tap();
    const request = await sent;
    const body = request.postDataJSON() as {
      seatPickNo: number;
      cardIdxs: number[];
    };
    expect(body).toEqual({ seatPickNo: 1, cardIdxs: [chosen.cardIdx] });
    const response = await request.response();
    expect(response?.status()).toBe(200);
  });
});

// ---- AC7 ----------------------------------------------------------------------

test.describe("M10-T11 keyboard and accessibility", () => {
  test("M10-T11-AC7: Tab reaches every grid card; Enter or Space act as a tap; names «Nome» / «Nome, selezionata», the description of a selected card, focus back on the grid card", async ({
    page,
    openContext,
  }) => {
    const { view, cards } = await seedPick(
      page,
      openContext,
      "m10t11_ac7",
      1,
      5,
    );
    const names = cards.map((card) => card.name);

    // Tab goes through every grid card, in order.
    await gridItem(view, 0).focus();
    await expect(gridItem(view, 0)).toBeFocused();
    for (let i = 1; i < names.length; i += 1) {
      await view.keyboard.press("Tab");
      await expect(gridItem(view, i), `Tab to card ${i + 1}`).toBeFocused();
    }

    // Names and descriptions with nothing selected; no aria-pressed.
    for (let i = 0; i < names.length; i += 1) {
      await expect(gridItem(view, i)).toHaveAccessibleName(names[i] ?? "?");
      await expect(gridItem(view, i)).not.toHaveAccessibleDescription(
        SELECTED_DESCRIPTION,
      );
      await expect(gridItem(view, i)).not.toHaveAttribute("aria-pressed");
    }

    // Enter on card 2: selected, the overview stays, the focus too.
    await gridItem(view, 1).focus();
    await view.keyboard.press("Enter");
    await expectOverview(view, names, [1]);
    await expect(gridItem(view, 1)).toBeFocused();
    await expect(gridItem(view, 1)).toHaveAccessibleName(
      `${names[1] ?? "?"}, selezionata`,
    );
    await expect(gridItem(view, 1)).toHaveAccessibleDescription(
      SELECTED_DESCRIPTION,
    );
    await expect(gridItem(view, 1)).not.toHaveAttribute("aria-pressed");
    await expect(gridItem(view, 0)).not.toHaveAccessibleDescription(
      SELECTED_DESCRIPTION,
    );

    // Space on the selected card: full screen.
    await view.keyboard.press("Space");
    await expectSingle(view, names, 1);

    // The X «Chiudi la carta»: the focus on card 2 in the grid.
    await backToOverview(view).click();
    await expectOverview(view, names, [1]);
    await expect(
      gridItem(view, 1),
      "focus after «Chiudi la carta»",
    ).toBeFocused();

    // Enter on the selected card also opens it; «Deseleziona» brings the
    // focus back to card 2.
    await view.keyboard.press("Enter");
    await expectSingle(view, names, 1);
    await unselectButton(view).click();
    await expectOverview(view, names, []);
    await expect(gridItem(view, 1), "focus after «Deseleziona»").toBeFocused();
    await expect(gridItem(view, 1)).not.toHaveAccessibleDescription(
      SELECTED_DESCRIPTION,
    );

    // Space on an unselected card selects it, like a tap.
    await gridItem(view, 3).focus();
    await view.keyboard.press("Space");
    await expectOverview(view, names, [3]);
    await expect(gridItem(view, 3)).toBeFocused();

    // «Seleziona» on card 5, reached with the arrows: the focus on card 5.
    await view.keyboard.press("Enter");
    await expectSingle(view, names, 3);
    await nextButton(view).click();
    await expectSingle(view, names, 4);
    await selectButton(view).click();
    await expectOverview(view, names, [4]);
    await expect(gridItem(view, 4), "focus after «Seleziona»").toBeFocused();
    await view.screenshot({ path: "test-results/m10-t11-ac7-keyboard.png" });
  });
});
