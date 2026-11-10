import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getPackViaApi,
  getPoolViaApi,
  pickViaApi,
  seedRunningDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T18 (AC4, AC5), Playwright project "dev": the
// sort of «Le mie carte» (D-072, A-068; D-049, A-023). M10-T18-AC2 and AC3
// (the «Tipo» filter row) are superseded by D-081 (M10-T24): their tests are
// gone and nothing here uses the filter. The drafts are seeded and played
// through the API (fixtures.ts): no request leaves localhost. The small
// locators and the A-023 mirror are the ones of d049-picked-cards (a spec
// file cannot be imported without registering its tests).
//
// GET /pool is answered with the type lines, a few names and one cmc of the
// first cards rewritten, so case and accents in the names, a null cmc and a
// land creature (in «Terre», A-023) show up.
//
// UI contract (texts in Italian), inside the dialog «Le mie carte»:
// - a group named «Ordine» with two buttons «A–Z» and «Costo», aria-pressed,
//   none pressed by default (the A-023 sections). «A–Z»: one flat list, no
//   section headings, Italian name order (localeCompare "it", sensitivity
//   "accent"), ties by cardIdx. «Costo»: one flat list, cmc ascending
//   (null = 0), then the same name order. A tap on the pressed one goes back
//   to the A-023 sections. The sort holds across view switches;
// - at 390×844 no horizontal page scroll, every sort button at least 44 px
//   tall, no request to /api/ while sorting (the pick screen behind may poll
//   GET /pack every 30 s, D-041: ignored).

const PHONE_WIDTH = 390;
const MIN_TOUCH = 44;
const POOL_SIZE = 12;

// ---- The rewritten pool ----------------------------------------------------

type Rewrite = Partial<Pick<PackCardView, "name" | "typeLine" | "cmc">>;

// Applied to the first cards of GET /pool, in pick order.
const REWRITES: readonly Rewrite[] = [
  { typeLine: "Artifact Creature — Golem", name: "zeta Bassa" },
  { typeLine: "Legendary Planeswalker — Jace", name: "Èco Rapida", cmc: null },
  { typeLine: "Battle — Siege", name: "eco Lenta" },
  { typeLine: "Land Creature — Forest Dryad", name: "Alba Chiara" },
  { typeLine: "Kindred Instant — Elf", name: "alba Scura" },
  { typeLine: "Enchantment — Aura" },
  { typeLine: null },
  { typeLine: "Instant // Sorcery" },
  { typeLine: "Sorcery" },
  { typeLine: "Artifact" },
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

// ---- Expected order ---------------------------------------------------------

const GROUPS = [
  "Bianco",
  "Blu",
  "Nero",
  "Rosso",
  "Verde",
  "Multicolore",
  "Incolore",
  "Terre",
] as const;
type Group = (typeof GROUPS)[number];

const SINGLE_COLOR_GROUP: Readonly<Record<string, Group>> = {
  W: "Bianco",
  U: "Blu",
  B: "Nero",
  R: "Rosso",
  G: "Verde",
};

function groupOf(card: PackCardView): Group {
  const frontType = (card.typeLine ?? "").split(" // ")[0] ?? "";
  if (frontType.includes("Land")) {
    return "Terre";
  }
  if (card.colors.length === 1) {
    const group = SINGLE_COLOR_GROUP[card.colors[0] ?? ""];
    if (group === undefined) {
      throw new Error(`unknown colour ${String(card.colors[0])}`);
    }
    return group;
  }
  return card.colors.length > 1 ? "Multicolore" : "Incolore";
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function compareInGroup(a: PackCardView, b: PackCardView): number {
  const byCost = (a.cmc ?? 0) - (b.cmc ?? 0);
  return byCost !== 0 ? byCost : compareCodeUnits(a.name, b.name);
}

type Expected = { names: string[]; headings: string[] };

// Default: the A-023 sections.
function sectioned(cards: readonly PackCardView[]): Expected {
  const groups = GROUPS.flatMap((group) => {
    const inGroup = cards
      .filter((card) => groupOf(card) === group)
      .sort(compareInGroup);
    return inGroup.length === 0 ? [] : [{ group, cards: inGroup }];
  });
  return {
    names: groups.flatMap((g) => g.cards.map((card) => card.name)),
    headings: groups.map((g) => g.group),
  };
}

function compareNamesIt(a: PackCardView, b: PackCardView): number {
  return (
    a.name.localeCompare(b.name, "it", { sensitivity: "accent" }) ||
    a.cardIdx - b.cardIdx
  );
}

function byName(cards: readonly PackCardView[]): Expected {
  return {
    names: [...cards].sort(compareNamesIt).map((card) => card.name),
    headings: [],
  };
}

function byCost(cards: readonly PackCardView[]): Expected {
  return {
    names: [...cards]
      .sort((a, b) => (a.cmc ?? 0) - (b.cmc ?? 0) || compareNamesIt(a, b))
      .map((card) => card.name),
    headings: [],
  };
}

// ---- Helpers ----------------------------------------------------------------

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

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

type Seeded = { view: Page; draftId: string; pool: PackCardView[] };

// 2 players, one pack of 16, 2 cards per pick, 6 sweeps: 12 picked cards and
// a pack still in hand. The pool the app sees is the rewritten one.
async function seedPool(
  page: Page,
  openContext: Parameters<typeof seedRunningDraft>[0]["openContext"],
  prefix: string,
): Promise<Seeded> {
  const run = await seedRunningDraft({
    page,
    openContext,
    prefix,
    players: 2,
    packsPerPlayer: 1,
    // 16, not 14: after 6 sweeps 4 cards stay, so no forced pick (A-078).
    packSize: 16,
    picksPerPass: 2,
  });
  const view = playerAt(run, 0).page;
  await pickSweeps(run, 6);
  const pool = rewritten(await getPoolViaApi(view, run.draftId));
  expect(pool).toHaveLength(POOL_SIZE);
  expect(new Set(pool.map((card) => card.name)).size, "unique names").toBe(
    POOL_SIZE,
  );
  await rewritePool(view, run.draftId);
  return { view, draftId: run.draftId, pool };
}

// ---- Locators ---------------------------------------------------------------

function button(scope: Page | Locator, name: string | RegExp): Locator {
  return scope.getByRole("button", {
    name,
    exact: typeof name === "string",
  });
}

const myCardsButton = (page: Page) => button(page, /^Le mie carte \(\d+\)$/);

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Le mie carte", exact: true });
}

function groupNamed(dialog: Locator, name: string): Locator {
  return dialog.getByRole("group", { name, exact: true });
}

const viewGroup = (dialog: Locator) => groupNamed(dialog, "Vista");
const sortGroup = (dialog: Locator) => groupNamed(dialog, "Ordine");

const imagesToggle = (dialog: Locator) => button(viewGroup(dialog), "Immagini");
const listToggle = (dialog: Locator) => button(viewGroup(dialog), "Lista");

const azButton = (dialog: Locator) => button(sortGroup(dialog), "A–Z");
const costButton = (dialog: Locator) => button(sortGroup(dialog), "Costo");

const groupHeadingNames: ReadonlySet<string> = new Set(GROUPS);

async function shownGroupHeadings(dialog: Locator): Promise<string[]> {
  const texts = await dialog.getByRole("heading").allTextContents();
  return texts
    .map((text) => text.trim())
    .filter((text) => groupHeadingNames.has(text));
}

async function buttonNames(group: Locator): Promise<string[]> {
  return (await group.getByRole("button").allInnerTexts()).map((text) =>
    text.replace(/\s+/g, " ").trim(),
  );
}

type View = "grid" | "list";

async function currentView(dialog: Locator): Promise<View> {
  return (await listToggle(dialog).getAttribute("aria-pressed")) === "true"
    ? "list"
    : "grid";
}

// The card names on screen, in order: image alts in «Immagini», row names
// in «Lista».
async function shownNames(dialog: Locator, view: View): Promise<string[]> {
  if (view === "grid") {
    return dialog
      .locator("img")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("alt") ?? ""),
      );
  }
  return (
    await dialog
      .getByTestId("pool-card")
      .getByTestId("card-name")
      .allTextContents()
  ).map((text) => text.trim());
}

async function expectShown(
  dialog: Locator,
  expected: Expected,
  what: string,
): Promise<void> {
  const view = await currentView(dialog);
  await expect
    .poll(() => shownNames(dialog, view), { message: `${what} (${view})` })
    .toEqual(expected.names);
  expect(
    await shownGroupHeadings(dialog),
    `headings, ${what} (${view})`,
  ).toEqual(expected.headings);
}

async function openPickedCards(view: Page, draftId: string): Promise<Locator> {
  await view.goto(`/d/${draftId}/pick`);
  await expect(myCardsButton(view)).toBeVisible();
  await myCardsButton(view).click();
  const dialog = dialogOf(view);
  await expect(dialog).toBeVisible();
  await expect(sortGroup(dialog)).toBeVisible();
  return dialog;
}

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
    expect(clientWidth, "dialog width").toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// ---- Tests ------------------------------------------------------------------

test.describe("M10-T18 sort in «Le mie carte»", () => {
  test("M10-T18-AC4: «A–Z» and «Costo» sort as one flat list in both views; a tap on the pressed one goes back to the A-023 sections", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t18_ac4",
    );
    // The rewritten names make the Italian order differ from code units.
    expect(byName(pool).names).not.toEqual(
      pool.map((card) => card.name).sort(compareCodeUnits),
    );

    const dialog = await openPickedCards(view, draftId);
    const sorts = sortGroup(dialog);
    await expect(sorts).toBeVisible();
    expect(await buttonNames(sorts)).toEqual(["A–Z", "Costo"]);
    await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "false");
    await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "false");
    await expectShown(dialog, sectioned(pool), "default");

    for (const viewName of ["grid", "list"] as const) {
      await (viewName === "grid" ? imagesToggle : listToggle)(dialog).click();
      expect(await currentView(dialog)).toBe(viewName);

      // «A–Z».
      await azButton(dialog).click();
      await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "true");
      await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "false");
      await expectShown(dialog, byName(pool), "A–Z");
      await view.screenshot({
        path: `test-results/m10-t18-ac4-az-${viewName}.png`,
      });

      // «Costo», straight from «A–Z».
      await costButton(dialog).click();
      await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "true");
      await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "false");
      await expectShown(dialog, byCost(pool), "Costo");
      await view.screenshot({
        path: `test-results/m10-t18-ac4-cost-${viewName}.png`,
      });

      // A tap on the pressed «Costo»: back to the sections.
      await costButton(dialog).click();
      await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "false");
      await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "false");
      await expectShown(dialog, sectioned(pool), "Costo tapped again");

      // A tap on the pressed «A–Z»: back to the sections.
      await azButton(dialog).click();
      await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "true");
      await azButton(dialog).click();
      await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "false");
      await expectShown(dialog, sectioned(pool), "A–Z tapped again");
    }

    // The sort holds across views.
    await costButton(dialog).click();
    await expectShown(dialog, byCost(pool), "by cost, list");
    await imagesToggle(dialog).click();
    await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "true");
    await expectShown(dialog, byCost(pool), "by cost, images");
    await azButton(dialog).click();
    await expectShown(dialog, byName(pool), "by name, images");
    await listToggle(dialog).click();
    await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "true");
    await expectShown(dialog, byName(pool), "by name, list");
  });

  test("M10-T18-AC5: at 390×844 no horizontal page scroll, sort buttons at least 44 px tall, no server request to sort", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t18_ac5",
    );
    const dialog = await openPickedCards(view, draftId);
    await expectShown(dialog, sectioned(pool), "loaded");

    // From here on, any /api/ request but the poll of the page behind.
    const requests: string[] = [];
    const pollPath = `/api/drafts/${draftId}/pack`;
    view.on("request", (request) => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith("/api/")) {
        return;
      }
      if (request.method() === "GET" && url.pathname === pollPath) {
        return;
      }
      requests.push(`${request.method()} ${url.pathname}`);
    });

    await expectFitsPhoneWidth(view);
    const controls = await sortGroup(dialog).getByRole("button").all();
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      const box = await control.boundingBox();
      const name = await control.innerText();
      expect(box, `box of ${name}`).not.toBeNull();
      expect(box?.height ?? 0, `height of ${name}`).toBeGreaterThanOrEqual(
        MIN_TOUCH,
      );
    }
    await view.screenshot({ path: "test-results/m10-t18-ac5-sort-row.png" });

    // Every sort, in both views.
    for (const viewName of ["grid", "list"] as const) {
      await (viewName === "grid" ? imagesToggle : listToggle)(dialog).click();
      await azButton(dialog).click();
      await expectShown(dialog, byName(pool), "A–Z");
      await expectFitsPhoneWidth(view);
      await costButton(dialog).click();
      await expectShown(dialog, byCost(pool), "Costo");
      await expectFitsPhoneWidth(view);
      await costButton(dialog).click();
      await expectShown(dialog, sectioned(pool), "default");
      await expectFitsPhoneWidth(view);
    }

    expect(requests, "requests to /api/ while sorting").toEqual([]);
  });
});
