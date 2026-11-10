import type { Locator, Page, Request } from "@playwright/test";
import {
  expect,
  getPoolViaApi,
  seedDoneDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T28 (AC1..AC6), Playwright project "dev": the deck
// page /d/<id>/deck with the tabs «Main» / «Side» and one row per card name
// (D-085, D-088; A-004, A-022, A-023; changes the screen of M6-T4 T4b).
// The draft is seeded and played through the API (fixtures.ts): 2 players,
// 1 pack of 8, pick 1, so each pool has 8 cards. GET /pool is answered with
// rewritten names, so the pool has duplicate names (as m10-t27): cardIdx
// stay the real ones, so PUT /deck accepts them.
//
// UI contract (texts in Italian):
// - role="tablist" with two role="tab", named exactly «Main (N)» and
//   «Side (N)» (N: main = pool cards in main + basic lands; side = the rest
//   of the pool); the open one has aria-selected="true"; one visible
//   role="tabpanel" with the rows of the open tab;
// - a row per card name, [data-testid="deck-card"], data-card-idx = the
//   first copy in pool order, with [data-testid="deck-card-count"] «3x»
//   before [data-testid="card-name"]; rows in A-023 order; a tap on the row
//   moves ONE copy (the first in pool order) to the other tab;
// - basic lands as today (group «Foreste», «Aggiungi Foreste» / «Togli
//   Foreste», max MAX_BASICS_PER_COLOR = 60), reachable with «Main» open;
//   in the main they are the row «8x Forest» (English card names);
// - «Salva mazzo» sends PUT /deck {main, basics}, then «Mazzo salvato».

const PHONE_WIDTH = 390;
const MIN_TOUCH = 44;
const POOL_SIZE = 8;
const MAX_BASICS = 60;

// ---- The rewritten pool ----------------------------------------------------

type Rewrite = Pick<
  PackCardView,
  "name" | "manaCost" | "typeLine" | "cmc" | "colors"
>;

const BOLT: Rewrite = {
  name: "Lightning Bolt",
  manaCost: "{R}",
  typeLine: "Instant",
  cmc: 1,
  colors: ["R"],
};
const ELVES: Rewrite = {
  name: "Llanowar Elves",
  manaCost: "{G}",
  typeLine: "Creature — Elf Druid",
  cmc: 1,
  colors: ["G"],
};
const COUNTER: Rewrite = {
  name: "Counterspell",
  manaCost: "{U}{U}",
  typeLine: "Instant",
  cmc: 2,
  colors: ["U"],
};
const RING: Rewrite = {
  name: "Sol Ring",
  manaCost: "{1}",
  typeLine: "Artifact",
  cmc: 1,
  colors: [],
};
const HELIX: Rewrite = {
  name: "Lightning Helix",
  manaCost: "{R}{W}",
  typeLine: "Instant",
  cmc: 2,
  colors: ["R", "W"],
};

// Applied to the cards of GET /pool, in pick order.
const REWRITES: readonly Rewrite[] = [
  BOLT,
  ELVES,
  BOLT,
  COUNTER,
  ELVES,
  BOLT,
  RING,
  HELIX,
];

// A-023: Blu, Rosso, Verde, Multicolore, Incolore.
const SIDE_ROWS_AT_OPEN = [
  "1x Counterspell",
  "3x Lightning Bolt",
  "2x Llanowar Elves",
  "1x Lightning Helix",
  "1x Sol Ring",
];

function rewritten(cards: readonly PackCardView[]): PackCardView[] {
  return cards.map((card, i) => ({ ...card, ...(REWRITES[i] ?? {}) }));
}

async function rewritePool(page: Page, draftId: string): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/drafts/${draftId}/pool`,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { cards: PackCardView[] };
      body.cards = rewritten(body.cards);
      await route.fulfill({ response, json: body });
    },
  );
}

// ---- Helpers ----------------------------------------------------------------

type SavedDeck = {
  main: number[];
  side: number[];
  basics: Record<"W" | "U" | "B" | "R" | "G", number>;
};

function byIdx(a: number, b: number): number {
  return a - b;
}

function nonAdminPlayer(run: RunningDraft): SeededPlayer {
  const player = run.players.find((p) => p.userId !== run.admin.userId);
  if (player === undefined) {
    throw new Error("no player besides the admin");
  }
  return player;
}

async function getDeckViaApi(
  page: Page,
  draftId: string,
): Promise<SavedDeck | null> {
  const res = await page.request.get(
    `/api/drafts/${encodeURIComponent(draftId)}/deck`,
  );
  expect(res.status(), `GET deck: ${await res.text()}`).toBe(200);
  return ((await res.json()) as { deck: SavedDeck | null }).deck;
}

type Seeded = { run: RunningDraft; pp: Page; pool: PackCardView[] };

async function seedDeck(
  page: Page,
  openContext: Parameters<typeof seedDoneDraft>[0]["openContext"],
  prefix: string,
): Promise<Seeded> {
  const run = await seedDoneDraft({
    page,
    openContext,
    prefix,
    players: 2,
    packsPerPlayer: 1,
    packSize: POOL_SIZE,
    picksPerPass: 1,
  });
  const pp = nonAdminPlayer(run).page;
  const pool = rewritten(await getPoolViaApi(pp, run.draftId));
  expect(pool).toHaveLength(POOL_SIZE);
  expect(await getDeckViaApi(pp, run.draftId)).toBeNull();
  await rewritePool(pp, run.draftId);
  await pp.goto(`/d/${run.draftId}/deck`);
  return { run, pp, pool };
}

function idxsOf(pool: readonly PackCardView[], name: string): number[] {
  return pool.filter((card) => card.name === name).map((c) => c.cardIdx);
}

const tab = (page: Page, which: "Main" | "Side"): Locator =>
  page.getByRole("tab", { name: new RegExp(`^${which} \\(\\d+\\)$`) });

const panel = (page: Page): Locator => page.getByRole("tabpanel");

const rows = (page: Page): Locator => panel(page).getByTestId("deck-card");

const rowOf = (page: Page, name: string): Locator =>
  rows(page).filter({
    has: page.getByTestId("card-name").getByText(name, { exact: true }),
  });

// "3x Lightning Bolt" for every row of the open tab, top to bottom.
async function rowTexts(page: Page): Promise<string[]> {
  const list = rows(page);
  const out: string[] = [];
  for (let i = 0; i < (await list.count()); i += 1) {
    const row = list.nth(i);
    const count = (await row.getByTestId("deck-card-count").innerText()).trim();
    const name = (await row.getByTestId("card-name").innerText()).trim();
    out.push(`${count} ${name}`);
  }
  return out;
}

async function expectTabs(
  page: Page,
  main: number,
  side: number,
  open: "Main" | "Side",
): Promise<void> {
  await expect(page.getByRole("tablist")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(tab(page, "Main")).toHaveAccessibleName(`Main (${main})`);
  await expect(tab(page, "Side")).toHaveAccessibleName(`Side (${side})`);
  await expect(tab(page, open)).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, open === "Main" ? "Side" : "Main")).toHaveAttribute(
    "aria-selected",
    "false",
  );
  await expect(panel(page)).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
}

async function expectRows(page: Page, texts: readonly string[]): Promise<void> {
  await expect(rows(page)).toHaveCount(texts.length);
  await expect.poll(() => rowTexts(page)).toEqual([...texts]);
}

async function openTab(page: Page, which: "Main" | "Side"): Promise<void> {
  await tab(page, which).click();
  await expect(tab(page, which)).toHaveAttribute("aria-selected", "true");
}

const forests = (page: Page): Locator =>
  page.getByRole("group", { name: "Foreste", exact: true });

async function addBasics(
  page: Page,
  label: string,
  times: number,
): Promise<void> {
  const add = page.getByRole("button", {
    name: `Aggiungi ${label}`,
    exact: true,
  });
  for (let i = 0; i < times; i += 1) {
    await add.click();
  }
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

async function expectTall(target: Locator, what: string): Promise<void> {
  const n = await target.count();
  expect(n, `${what}: present`).toBeGreaterThan(0);
  for (let i = 0; i < n; i += 1) {
    const box = await target.nth(i).boundingBox();
    expect(box, `${what} ${i + 1}: box`).not.toBeNull();
    expect(box?.height ?? 0, `${what} ${i + 1}: height`).toBeGreaterThanOrEqual(
      MIN_TOUCH,
    );
  }
}

// ---- Tests ------------------------------------------------------------------

test.describe("M10-T28 deck tabs", () => {
  test("M10-T28-AC1: two tabs «Main (N)» / «Side (N)», one open; without a saved deck «Side» is open with every card", async ({
    page,
    openContext,
  }) => {
    const { pp } = await seedDeck(page, openContext, "m10t28a");
    await expectTabs(pp, 0, POOL_SIZE, "Side");
    await expectRows(pp, SIDE_ROWS_AT_OPEN);

    await openTab(pp, "Main");
    await expectTabs(pp, 0, POOL_SIZE, "Main");
    await expect(rows(pp)).toHaveCount(0);
    await openTab(pp, "Side");
    await expectTabs(pp, 0, POOL_SIZE, "Side");
  });

  test("M10-T28-AC2 M10-T28-AC3: one row per name with «Nx», A-023 order; a tap moves one copy both ways, counts update at once", async ({
    page,
    openContext,
  }) => {
    const { pp, pool } = await seedDeck(page, openContext, "m10t28b");
    const bolts = idxsOf(pool, BOLT.name);
    expect(bolts).toHaveLength(3);

    // AC3: same name on one row, quantity first, for every card.
    await expectRows(pp, SIDE_ROWS_AT_OPEN);
    await expect(rowOf(pp, BOLT.name)).toHaveAttribute(
      "data-card-idx",
      String(bolts[0]),
    );

    // AC2: Side → Main, one copy.
    await rowOf(pp, BOLT.name).click();
    await expectTabs(pp, 1, POOL_SIZE - 1, "Side");
    await expect(
      rowOf(pp, BOLT.name).getByTestId("deck-card-count"),
    ).toHaveText("2x");
    await rowOf(pp, BOLT.name).click();
    await rowOf(pp, COUNTER.name).click();
    await expectTabs(pp, 3, POOL_SIZE - 3, "Side");
    await expectRows(pp, [
      "1x Lightning Bolt",
      "2x Llanowar Elves",
      "1x Lightning Helix",
      "1x Sol Ring",
    ]);

    await openTab(pp, "Main");
    await expectRows(pp, ["1x Counterspell", "2x Lightning Bolt"]);

    // AC2: Main → Side, one copy.
    await rowOf(pp, BOLT.name).click();
    await expectTabs(pp, 2, POOL_SIZE - 2, "Main");
    await expectRows(pp, ["1x Counterspell", "1x Lightning Bolt"]);
    await openTab(pp, "Side");
    await expect(
      rowOf(pp, BOLT.name).getByTestId("deck-card-count"),
    ).toHaveText("2x");
    await pp.screenshot({
      path: "test-results/m10-t28-side.png",
      fullPage: true,
    });
  });

  test("M10-T28-AC4 M10-T28-AC5: basics with + / − become «8x Forest» in the main; «Salva mazzo» sends {main, basics} and a reload shows the same tabs", async ({
    page,
    openContext,
  }) => {
    const { run, pp, pool } = await seedDeck(page, openContext, "m10t28c");
    const bolts = idxsOf(pool, BOLT.name);
    const elves = idxsOf(pool, ELVES.name);

    // Two bolts and one elf to the main.
    await rowOf(pp, BOLT.name).click();
    await rowOf(pp, BOLT.name).click();
    await rowOf(pp, ELVES.name).click();
    await expectTabs(pp, 3, 5, "Side");

    // AC4: basics in the main, as today.
    await openTab(pp, "Main");
    await expect(forests(pp).getByTestId("basic-count")).toHaveText("0");
    await addBasics(pp, "Foreste", 9);
    await pp
      .getByRole("button", { name: "Togli Foreste", exact: true })
      .click();
    await expect(forests(pp).getByTestId("basic-count")).toHaveText("8");
    await expectTabs(pp, 11, 5, "Main");
    await expectRows(pp, [
      "2x Lightning Bolt",
      "1x Llanowar Elves",
      "8x Forest",
    ]);

    // AC4: the maximum per colour is unchanged (60).
    await addBasics(pp, "Isole", MAX_BASICS);
    await expect(
      pp.getByRole("button", { name: "Aggiungi Isole", exact: true }),
    ).toBeDisabled();
    await expectTabs(pp, 11 + MAX_BASICS, 5, "Main");
    await expectRows(pp, [
      "2x Lightning Bolt",
      "1x Llanowar Elves",
      "8x Forest",
      `${MAX_BASICS}x Island`,
    ]);

    // Basics are not in the side.
    await openTab(pp, "Side");
    await expectRows(pp, [
      "1x Counterspell",
      "1x Lightning Bolt",
      "1x Llanowar Elves",
      "1x Lightning Helix",
      "1x Sol Ring",
    ]);

    // AC5: «Salva mazzo» sends {main, basics}; the copies that moved are
    // the first ones in pool order.
    const expectedMain = [...bolts.slice(0, 2), ...elves.slice(0, 1)].sort(
      byIdx,
    );
    const expectedBasics = { W: 0, U: MAX_BASICS, B: 0, R: 0, G: 8 };
    const putSeen = pp.waitForRequest(
      (req: Request) =>
        req.method() === "PUT" &&
        new URL(req.url()).pathname === `/api/drafts/${run.draftId}/deck`,
    );
    await pp.getByRole("button", { name: "Salva mazzo", exact: true }).click();
    const put = await putSeen;
    const sent = put.postDataJSON() as {
      main: number[];
      basics: Record<string, number>;
    };
    expect(Object.keys(sent).sort()).toEqual(["basics", "main"]);
    expect([...sent.main].sort(byIdx)).toEqual(expectedMain);
    expect(sent.basics).toEqual(expectedBasics);
    await expect(pp.getByText("Mazzo salvato", { exact: true })).toBeVisible();

    const saved = await getDeckViaApi(pp, run.draftId);
    expect([...(saved?.main ?? [])].sort(byIdx)).toEqual(expectedMain);
    expect([...(saved?.side ?? [])].sort(byIdx)).toEqual(
      pool
        .map((c) => c.cardIdx)
        .filter((idx) => !expectedMain.includes(idx))
        .sort(byIdx),
    );
    expect(saved?.basics).toEqual(expectedBasics);

    // AC5 + AC1: after a reload «Main» is open, same tabs and quantities.
    await pp.reload();
    await expectTabs(pp, 11 + MAX_BASICS, 5, "Main");
    await expectRows(pp, [
      "2x Lightning Bolt",
      "1x Llanowar Elves",
      "8x Forest",
      `${MAX_BASICS}x Island`,
    ]);
    await expect(forests(pp).getByTestId("basic-count")).toHaveText("8");
    await openTab(pp, "Side");
    await expectTabs(pp, 11 + MAX_BASICS, 5, "Side");
    await expect(rows(pp)).toHaveCount(5);
    await pp.screenshot({
      path: "test-results/m10-t28-reloaded.png",
      fullPage: true,
    });
  });

  test("M10-T28-AC6: at 390×844 no horizontal scroll; tabs, rows and buttons at least 44 px tall", async ({
    page,
    openContext,
  }) => {
    const { pp } = await seedDeck(page, openContext, "m10t28d");
    await expectTabs(pp, 0, POOL_SIZE, "Side");
    await expectFitsPhoneWidth(pp);
    await expectTall(pp.getByRole("tab"), "tab");
    await expectTall(rows(pp), "side row");
    await expectTall(
      pp.getByRole("button", { name: "Salva mazzo", exact: true }),
      "Salva mazzo",
    );

    await rowOf(pp, BOLT.name).click();
    await openTab(pp, "Main");
    await addBasics(pp, "Foreste", 8);
    await expectRows(pp, ["1x Lightning Bolt", "8x Forest"]);
    await expectFitsPhoneWidth(pp);
    await expectTall(rows(pp), "main row");
    await expectTall(pp.getByRole("button", { name: /^Aggiungi / }), "+");
    await expectTall(pp.getByRole("button", { name: /^Togli / }), "−");
    await expectTall(pp.getByRole("tab"), "tab");
    await pp.screenshot({
      path: "test-results/m10-t28-main.png",
      fullPage: true,
    });
  });
});
