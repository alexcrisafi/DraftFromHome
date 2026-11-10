import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getPoolViaApi,
  seedDoneDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance test for M6-T4 (T4b: AC2), Playwright project "dev": the deck
// screen on a phone (requirements: Fine del draft, Mazzi; design: Mazzi, API
// dell'app; A-004, A-022, D-041, D-042, DEV-008). The draft is seeded and
// played to the end through the API (fixtures.ts, seedDoneDraft: 2 players,
// 1 pack of 5 cards, pick 1).
//
// UI contract (texts in Italian):
// - finished table /d/<id>: a player sees the link «Costruisci il mazzo»
//   (/d/<id>/deck);
// - deck /d/<id>/deck (changed by M10-T28, D-085): the tabs «Main (N)» and
//   «Side (N)» (role="tab", aria-selected), one row per card name in the
//   open tab, [data-testid="deck-card"][data-card-idx="<first cardIdx>"],
//   with the card name; a tap on a row moves one copy to the other tab (the
//   fixture pool has unique names, so one row per card);
// - basic lands W, U, B, R, G (A-022): one group per colour (a <fieldset>
//   with a <legend>, or role="group" with an accessible name) named
//   «Pianure», «Isole», «Paludi», «Montagne», «Foreste», with the buttons
//   «Aggiungi <name>» («+») and «Togli <name>» («−») and the count in
//   [data-testid="basic-count"];
// - the tab «Main (N)», N = main cards + basic lands (M10-T28);
// - «Salva mazzo» sends PUT /deck {main, basics} (the side is the rest of
//   the pool, D-042) and then shows «Mazzo salvato»;
// - the screen loads the saved deck (GET /deck, DEV-008).
// Without a saved deck every card starts in the side (A-004).
// Card images are not required on this screen; if shown, they come from
// cards.scryfall.io and the local image of routeCardImages.

const PHONE_WIDTH = 390;

const BASICS = [
  { color: "W", label: "Pianure" },
  { color: "U", label: "Isole" },
  { color: "B", label: "Paludi" },
  { color: "R", label: "Montagne" },
  { color: "G", label: "Foreste" },
] as const;
type BasicColor = (typeof BASICS)[number]["color"];
type Basics = Record<BasicColor, number>;

type SavedDeck = {
  main: number[];
  side: number[];
  basics: Basics;
  updatedAt: number;
};

const EXPECTED_BASICS: Basics = { W: 2, U: 1, B: 0, R: 0, G: 0 };
const MAIN_CARDS = 3;

// ---- Helpers ----------------------------------------------------------------

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function nonAdminPlayer(run: RunningDraft): SeededPlayer {
  const player = run.players.find((p) => p.userId !== run.admin.userId);
  if (player === undefined) {
    throw new Error("no player besides the admin");
  }
  return player;
}

function byIdx(a: number, b: number): number {
  return a - b;
}

async function getDeckViaApi(
  page: Page,
  draftId: string,
): Promise<SavedDeck | null> {
  const res = await page.request.get(
    `/api/drafts/${encodeURIComponent(draftId)}/deck`,
  );
  expect(res.status(), `GET deck: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { deck: SavedDeck | null };
  return body.deck;
}

// No horizontal scroll at the phone width.
async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

const deckRow = (page: Page, cardIdx: number): Locator =>
  page.locator(`[data-testid="deck-card"][data-card-idx="${cardIdx}"]`);

const tab = (page: Page, which: "Main" | "Side"): Locator =>
  page.getByRole("tab", { name: new RegExp(`^${which} \\(\\d+\\)$`) });

async function openTab(page: Page, which: "Main" | "Side"): Promise<void> {
  await tab(page, which).click();
  await expect(tab(page, which)).toHaveAttribute("aria-selected", "true");
}

const basicGroup = (page: Page, label: string): Locator =>
  page.getByRole("group", { name: label, exact: true });

const basicCount = (page: Page, label: string): Locator =>
  basicGroup(page, label).getByTestId("basic-count");

// Taps the row of the card in its current tab: it moves to the other one.
async function moveCard(
  page: Page,
  cardIdx: number,
  from: "Main" | "Side",
): Promise<void> {
  await openTab(page, from);
  await deckRow(page, cardIdx).click();
  await expect(deckRow(page, cardIdx)).toHaveCount(0);
}

async function expectZone(
  page: Page,
  cardIdx: number,
  inMain: boolean,
): Promise<void> {
  await openTab(page, inMain ? "Main" : "Side");
  await expect(deckRow(page, cardIdx)).toBeVisible();
}

async function expectBasics(page: Page, basics: Basics): Promise<void> {
  for (const { color, label } of BASICS) {
    await expect(basicCount(page, label)).toHaveText(String(basics[color]));
  }
}

// ---- AC2 --------------------------------------------------------------------

test.describe("M6-T4 deck", () => {
  test("M6-T4-AC2: the player builds the deck (main, side, basics) from the phone", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({ page, openContext, prefix: "m6t4d" });
    const player = nonAdminPlayer(run);
    const pp = player.page;

    const pool = await getPoolViaApi(pp, run.draftId);
    expect(pool).toHaveLength(5);
    const poolIdxs = pool.map((card) => card.cardIdx);
    const mainIdxs = poolIdxs.slice(0, MAIN_CARDS);
    const sideIdxs = poolIdxs.slice(MAIN_CARDS);
    expect(await getDeckViaApi(pp, run.draftId)).toBeNull();

    // From the finished table to the deck.
    await pp.goto(`/d/${run.draftId}`);
    await expect(pp.getByText(/^Il draft è finito!$/)).toBeVisible();
    const deckLink = pp.getByRole("link", {
      name: "Costruisci il mazzo",
      exact: true,
    });
    await expect(deckLink).toBeVisible();
    await deckLink.click();
    await expect
      .poll(() => pathnameOf(pp.url()))
      .toBe(`/d/${run.draftId}/deck`);

    // One row per pool card, with its name, all in the side.
    await expect(tab(pp, "Side")).toHaveAttribute("aria-selected", "true");
    await expect(pp.getByTestId("deck-card")).toHaveCount(pool.length);
    for (const card of pool) {
      await expect(deckRow(pp, card.cardIdx)).toContainText(card.name);
    }

    // 3 cards in main, the rest in side.
    for (const cardIdx of mainIdxs) {
      await moveCard(pp, cardIdx, "Side");
    }
    for (const cardIdx of mainIdxs) {
      await expectZone(pp, cardIdx, true);
    }
    for (const cardIdx of sideIdxs) {
      await expectZone(pp, cardIdx, false);
    }

    // Basic lands: every colour starts at 0; Pianure 2 (+3, −1), Isole 1.
    await openTab(pp, "Main");
    await expectBasics(pp, { W: 0, U: 0, B: 0, R: 0, G: 0 });
    const plains = basicGroup(pp, "Pianure");
    for (let i = 0; i < 3; i += 1) {
      await plains
        .getByRole("button", { name: "Aggiungi Pianure", exact: true })
        .click();
    }
    await expect(basicCount(pp, "Pianure")).toHaveText("3");
    await plains
      .getByRole("button", { name: "Togli Pianure", exact: true })
      .click();
    await basicGroup(pp, "Isole")
      .getByRole("button", { name: "Aggiungi Isole", exact: true })
      .click();
    await expectBasics(pp, EXPECTED_BASICS);
    await expect(tab(pp, "Main")).toHaveAccessibleName("Main (6)");

    await expectFitsPhoneWidth(pp);
    await pp.screenshot({
      path: "test-results/m6-t4-deck.png",
      fullPage: true,
    });

    // «Salva mazzo» stores main and basics; the side is the rest.
    await pp.getByRole("button", { name: "Salva mazzo", exact: true }).click();
    await expect(pp.getByText("Mazzo salvato", { exact: true })).toBeVisible();
    const saved = await getDeckViaApi(pp, run.draftId);
    expect(saved).not.toBeNull();
    expect([...(saved?.main ?? [])].sort(byIdx)).toEqual(
      [...mainIdxs].sort(byIdx),
    );
    expect([...(saved?.side ?? [])].sort(byIdx)).toEqual(
      [...sideIdxs].sort(byIdx),
    );
    expect(saved?.basics).toEqual(EXPECTED_BASICS);

    // After a reload the screen shows the saved deck.
    await pp.reload();
    for (const cardIdx of mainIdxs) {
      await expectZone(pp, cardIdx, true);
    }
    for (const cardIdx of sideIdxs) {
      await expectZone(pp, cardIdx, false);
    }
    await openTab(pp, "Main");
    await expectBasics(pp, EXPECTED_BASICS);
    await expect(tab(pp, "Main")).toHaveAccessibleName("Main (6)");
    await pp.screenshot({
      path: "test-results/m6-t4-deck-reloaded.png",
      fullPage: true,
    });
  });
});
