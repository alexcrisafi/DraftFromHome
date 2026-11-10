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

// Acceptance tests for M10-T24 (AC1..AC3), Playwright project "dev": the
// «Tipo» filter row leaves «Le mie carte» (D-081; it supersedes
// M10-T18-AC2 and AC3). The draft is seeded and played through the API
// (fixtures.ts): no request leaves localhost. Seed, GET /pool rewriter,
// locators and the A-023 / D-079 mirrors are the ones of
// m10-t22-picked-group (a spec file cannot be imported without registering
// its tests).
//
// GET /pool is answered with the type lines (and a few names and one cmc) of
// the cards rewritten, so every type section, multi-type cards, a card
// without a type line, case and accents in the names all show up.
//
// UI contract (texts in Italian), inside the dialog «Le mie carte»:
// - no group named «Tipo» and no filter button («Tutte (N)», «Creature (N)»,
//   «Istantanei (N)», …). On top (the head) the title «Le mie carte», the X
//   «Chiudi le mie carte» and the group «Vista» («Immagini» / «Lista»); then
//   exactly two control rows, in this order: the native <select> «Raggruppa»
//   («Colore» / «Tipo») and the group «Ordine» («A–Z» / «Costo»). The only
//   buttons of the dialog are X, «Immagini», «Lista», «A–Z», «Costo»; the
//   only combobox is «Raggruppa»;
// - every picked card is always on screen: no control of the dialog hides a
//   card. «Raggruppa» and «Ordina» behave as in M10-T22 and M10-T18-AC4 in
//   both views (A-023 sections, type sections, flat A–Z / Costo list);
// - at 390×844 no horizontal scroll. The cards start one row higher than
//   with the filter row: between the bottom of the head and the first
//   section heading (or card) there are only the «Raggruppa» row and the
//   «Ordine» row. Structural check: none of the vertical gaps head → select,
//   select → «Ordine», «Ordine» → first content is tall enough to hold
//   another 44 px row (each gap < 44 px), and the first content starts within
//   (select height + «Ordine» height + 2 × 44 px) of the head bottom.

const PHONE_WIDTH = 390;
const MIN_TOUCH = 44;
const POOL_SIZE = 12;

// ---- The rewritten pool ----------------------------------------------------

type Rewrite = Partial<Pick<PackCardView, "name" | "typeLine" | "cmc">>;

// Applied to the cards of GET /pool, in pick order.
const REWRITES: readonly Rewrite[] = [
  { typeLine: "Artifact Creature — Golem", name: "zeta Bassa" },
  { typeLine: "Legendary Planeswalker — Jace", name: "Èco Rapida", cmc: null },
  { typeLine: "Battle — Siege", name: "eco Lenta" },
  { typeLine: "Land Creature — Forest Dryad", name: "Alba Chiara" },
  { typeLine: "Kindred Instant — Elf", name: "alba Scura" },
  { typeLine: "Artifact Land", name: "Ùltima Rocca" },
  { typeLine: null, name: "Nessun Tipo" },
  { typeLine: "Instant // Sorcery" },
  { typeLine: "Sorcery" },
  { typeLine: "Artifact", name: "ancora Ferro" },
  { typeLine: "Basic Land — Forest" },
  { typeLine: "Enchantment — Aura" },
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

// ---- Type sections (mirror of D-079) ------------------------------------------

const TYPE_SECTIONS = [
  { word: "Creature", label: "Creature" },
  { word: "Planeswalker", label: "Planeswalker" },
  { word: "Instant", label: "Istantanei" },
  { word: "Sorcery", label: "Stregonerie" },
  { word: "Artifact", label: "Artefatti" },
  { word: "Enchantment", label: "Incantesimi" },
  { word: "Battle", label: "Battaglie" },
  { word: "Land", label: "Terre" },
] as const;
const OTHER = "Altro";
const TYPE_SECTION_LABELS: readonly string[] = [
  ...TYPE_SECTIONS.map((s) => s.label),
  OTHER,
];

// The labels the removed filter buttons had (M10-T18-AC2), plus «Tutte».
const OLD_FILTER_LABELS = [
  "Tutte",
  "Creature",
  "Istantanei",
  "Stregonerie",
  "Artefatti",
  "Incantesimi",
  "Planeswalker",
  "Terre",
  "Battaglie",
] as const;
const OLD_FILTER_NAME = new RegExp(
  `^(${OLD_FILTER_LABELS.join("|")}) \\(\\d+\\)$`,
);

function frontWords(card: PackCardView): Set<string> {
  const front = (card.typeLine ?? "").split(" // ")[0] ?? "";
  return new Set((front.split("—")[0] ?? "").split(/\s+/));
}

function typeSectionOf(card: PackCardView): string {
  const words = frontWords(card);
  return TYPE_SECTIONS.find((s) => words.has(s.word))?.label ?? OTHER;
}

// ---- Colour sections and orders (mirror of A-023 and M10-T18) ---------------

const COLOUR_GROUPS = [
  "Bianco",
  "Blu",
  "Nero",
  "Rosso",
  "Verde",
  "Multicolore",
  "Incolore",
  "Terre",
] as const;
type ColourGroup = (typeof COLOUR_GROUPS)[number];

const SINGLE_COLOR_GROUP: Readonly<Record<string, ColourGroup>> = {
  W: "Bianco",
  U: "Blu",
  B: "Nero",
  R: "Rosso",
  G: "Verde",
};

function colourGroupOf(card: PackCardView): ColourGroup {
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

function compareInColourGroup(a: PackCardView, b: PackCardView): number {
  const byCost = (a.cmc ?? 0) - (b.cmc ?? 0);
  return byCost !== 0 ? byCost : compareCodeUnits(a.name, b.name);
}

type Section = { heading: string; cards: PackCardView[] };

function colourSections(cards: readonly PackCardView[]): Section[] {
  return COLOUR_GROUPS.flatMap((heading) => {
    const inGroup = cards
      .filter((card) => colourGroupOf(card) === heading)
      .sort(compareInColourGroup);
    return inGroup.length === 0 ? [] : [{ heading, cards: inGroup }];
  });
}

function a023Order(cards: readonly PackCardView[]): PackCardView[] {
  return colourSections(cards).flatMap((s) => s.cards);
}

function compareNamesIt(a: PackCardView, b: PackCardView): number {
  return (
    a.name.localeCompare(b.name, "it", { sensitivity: "accent" }) ||
    a.cardIdx - b.cardIdx
  );
}

function nameOrder(cards: readonly PackCardView[]): PackCardView[] {
  return [...cards].sort(compareNamesIt);
}

function costOrder(cards: readonly PackCardView[]): PackCardView[] {
  return [...cards].sort(
    (a, b) => (a.cmc ?? 0) - (b.cmc ?? 0) || compareNamesIt(a, b),
  );
}

type Sort = "none" | "az" | "cost";

function ordered(cards: readonly PackCardView[], sort: Sort): PackCardView[] {
  if (sort === "az") {
    return nameOrder(cards);
  }
  return sort === "cost" ? costOrder(cards) : a023Order(cards);
}

function typeSections(sequence: readonly PackCardView[]): Section[] {
  return TYPE_SECTION_LABELS.flatMap((heading) => {
    const inSection = sequence.filter((c) => typeSectionOf(c) === heading);
    return inSection.length === 0 ? [] : [{ heading, cards: inSection }];
  });
}

type Expected = { names: string[]; headings: string[] };

function fromSections(sections: readonly Section[]): Expected {
  return {
    names: sections.flatMap((s) => s.cards.map((c) => c.name)),
    headings: sections.map((s) => s.heading),
  };
}

type Grouping = "Colore" | "Tipo";

function expected(
  cards: readonly PackCardView[],
  grouping: Grouping,
  sort: Sort,
): Expected {
  if (grouping === "Tipo") {
    return fromSections(typeSections(ordered(cards, sort)));
  }
  if (sort === "none") {
    return fromSections(colourSections(cards));
  }
  return { names: ordered(cards, sort).map((c) => c.name), headings: [] };
}

// ---- Seed --------------------------------------------------------------------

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

// ---- Locators ----------------------------------------------------------------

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
const typeGroup = (dialog: Locator) => groupNamed(dialog, "Tipo");
const sortGroup = (dialog: Locator) => groupNamed(dialog, "Ordine");
const groupSelect = (dialog: Locator) =>
  dialog.getByRole("combobox", { name: "Raggruppa", exact: true });
const titleOf = (dialog: Locator) =>
  dialog.getByRole("heading", { level: 2, name: "Le mie carte", exact: true });

const imagesToggle = (dialog: Locator) => button(viewGroup(dialog), "Immagini");
const listToggle = (dialog: Locator) => button(viewGroup(dialog), "Lista");
const closeButton = (dialog: Locator) => button(dialog, "Chiudi le mie carte");
const azButton = (dialog: Locator) => button(sortGroup(dialog), "A–Z");
const costButton = (dialog: Locator) => button(sortGroup(dialog), "Costo");

const sectionHeadings = (dialog: Locator) =>
  dialog.getByRole("heading", { level: 3 });

async function shownHeadings(dialog: Locator): Promise<string[]> {
  return (await sectionHeadings(dialog).allTextContents()).map((t) => t.trim());
}

async function buttonNames(scope: Locator): Promise<string[]> {
  return (await scope.getByRole("button").allInnerTexts()).map((text) =>
    text.replace(/\s+/g, " ").trim(),
  );
}

async function accessibleButtonNames(dialog: Locator): Promise<string[]> {
  const buttons = await dialog.getByRole("button").all();
  const names: string[] = [];
  for (const item of buttons) {
    const label = await item.getAttribute("aria-label");
    names.push((label ?? (await item.innerText())).replace(/\s+/g, " ").trim());
  }
  return names;
}

async function selectedLabel(select: Locator): Promise<string> {
  return select.evaluate((element) => {
    const el = element as unknown as {
      selectedIndex: number;
      options: { text: string }[];
    };
    return (el.options[el.selectedIndex]?.text ?? "").trim();
  });
}

async function chooseGroup(dialog: Locator, label: Grouping): Promise<void> {
  await groupSelect(dialog).selectOption({ label });
  await expect.poll(() => selectedLabel(groupSelect(dialog))).toBe(label);
}

type View = "grid" | "list";

async function currentView(dialog: Locator): Promise<View> {
  return (await listToggle(dialog).getAttribute("aria-pressed")) === "true"
    ? "list"
    : "grid";
}

async function setView(dialog: Locator, view: View): Promise<void> {
  await (view === "grid" ? imagesToggle : listToggle)(dialog).click();
  await expect
    .poll(() => currentView(dialog), { message: "current view" })
    .toBe(view);
}

async function setSort(dialog: Locator, sort: Sort): Promise<void> {
  for (const [key, locate] of [
    ["az", azButton],
    ["cost", costButton],
  ] as const) {
    const pressed =
      (await locate(dialog).getAttribute("aria-pressed")) === "true";
    if (pressed !== (sort === key)) {
      await locate(dialog).click();
    }
  }
  await expect(azButton(dialog)).toHaveAttribute(
    "aria-pressed",
    String(sort === "az"),
  );
  await expect(costButton(dialog)).toHaveAttribute(
    "aria-pressed",
    String(sort === "cost"),
  );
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
  want: Expected,
  what: string,
): Promise<void> {
  const view = await currentView(dialog);
  await expect
    .poll(() => shownNames(dialog, view), { message: `${what} (${view})` })
    .toEqual(want.names);
  expect(await shownHeadings(dialog), `headings, ${what} (${view})`).toEqual(
    want.headings,
  );
}

// Every picked card on screen, each once.
async function expectAllCards(
  dialog: Locator,
  pool: readonly PackCardView[],
  what: string,
): Promise<void> {
  const view = await currentView(dialog);
  const all = pool.map((c) => c.name).sort(compareCodeUnits);
  await expect
    .poll(
      async () => [...(await shownNames(dialog, view))].sort(compareCodeUnits),
      { message: `every picked card, ${what} (${view})` },
    )
    .toEqual(all);
}

async function openPickedCards(view: Page, draftId: string): Promise<Locator> {
  await view.goto(`/d/${draftId}/pick`);
  await expect(myCardsButton(view)).toBeVisible();
  await myCardsButton(view).click();
  const dialog = dialogOf(view);
  await expect(dialog).toBeVisible();
  await expect(groupSelect(dialog)).toBeVisible();
  await expect(sortGroup(dialog)).toBeVisible();
  return dialog;
}

async function expectFitsPhoneWidth(page: Page, what: string): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, `page scrollWidth, ${what}`).toBeLessThanOrEqual(PHONE_WIDTH);
  }
  const dialog = await page.evaluate<[number, number] | null>(
    "(() => { const d = document.querySelector('dialog[open]'); return d === null ? null : [d.scrollWidth, d.clientWidth]; })()",
  );
  if (dialog !== null) {
    const [scrollWidth, clientWidth] = dialog;
    expect(scrollWidth, `dialog scrollWidth, ${what}`).toBeLessThanOrEqual(
      clientWidth,
    );
    expect(clientWidth, `dialog width, ${what}`).toBeLessThanOrEqual(
      PHONE_WIDTH,
    );
  }
}

type Box = { top: number; bottom: number; height: number };

async function boxOf(locator: Locator, what: string): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, `box of ${what}`).not.toBeNull();
  const { y, height } = box ?? { y: 0, height: 0 };
  return { top: y, bottom: y + height, height };
}

// The bottom of the dialog head: the lowest of title, X and «Vista».
async function headBottom(dialog: Locator): Promise<number> {
  const boxes = [
    await boxOf(titleOf(dialog), "title"),
    await boxOf(closeButton(dialog), "X"),
    await boxOf(viewGroup(dialog), "Vista"),
  ];
  return Math.max(...boxes.map((b) => b.bottom));
}

// The top of the first section heading or card, whichever comes first.
async function firstContentTop(dialog: Locator, view: View): Promise<number> {
  const selector =
    view === "grid" ? "h3, img" : 'h3, [data-testid="pool-card"]';
  return boxOf(dialog.locator(selector).first(), "first content").then(
    (b) => b.top,
  );
}

// ---- Tests ---------------------------------------------------------------------

test.describe("M10-T24 no «Tipo» filter in «Le mie carte»", () => {
  test("M10-T24-AC1: no «Tipo» filter row nor its buttons; head with title, X and Vista, then «Raggruppa» and «Ordine», in this order", async ({
    page,
    openContext,
  }) => {
    const { view, draftId } = await seedPool(page, openContext, "t24_ac1");
    const dialog = await openPickedCards(view, draftId);
    await view.screenshot({ path: "test-results/m10-t24-ac1-open.png" });

    // No filter group, no filter button.
    await expect(typeGroup(dialog), "group «Tipo»").toHaveCount(0);
    await expect(button(dialog, OLD_FILTER_NAME), "filter buttons").toHaveCount(
      0,
    );
    await expect(
      dialog.getByRole("button", { name: /^Tutte\b/ }),
      "«Tutte»",
    ).toHaveCount(0);

    // The only controls of the dialog.
    expect(
      await accessibleButtonNames(dialog),
      "buttons of the dialog",
    ).toEqual(["Chiudi le mie carte", "Immagini", "Lista", "A–Z", "Costo"]);
    await expect(dialog.getByRole("combobox")).toHaveCount(1);
    await expect(groupSelect(dialog)).toBeVisible();
    expect(
      (await groupSelect(dialog).locator("option").allTextContents()).map((t) =>
        t.trim(),
      ),
    ).toEqual(["Colore", "Tipo"]);
    expect(await buttonNames(viewGroup(dialog))).toEqual(["Immagini", "Lista"]);
    expect(await buttonNames(sortGroup(dialog))).toEqual(["A–Z", "Costo"]);

    // The head on top, then «Raggruppa», then «Ordine», one below the other.
    const head = await headBottom(dialog);
    const select = await boxOf(groupSelect(dialog), "Raggruppa");
    const sort = await boxOf(sortGroup(dialog), "Ordine");
    expect(select.top, "«Raggruppa» below the head").toBeGreaterThanOrEqual(
      head - 1,
    );
    expect(sort.top, "«Ordine» below «Raggruppa»").toBeGreaterThanOrEqual(
      select.bottom - 1,
    );
    // Same order in the document (and so for screen readers).
    const selectBeforeSort = await dialog.evaluate((root) => {
      type El = { tagName: string; getAttribute: (n: string) => string | null };
      const all = Array.from(
        (
          root as unknown as { querySelectorAll: (s: string) => El[] }
        ).querySelectorAll("*"),
      );
      const selectAt = all.findIndex((e) => e.tagName === "SELECT");
      const sortAt = all.findIndex(
        (e) =>
          e.getAttribute("role") === "group" &&
          e.getAttribute("aria-label") === "Ordine",
      );
      return selectAt >= 0 && sortAt >= 0 && selectAt < sortAt;
    });
    expect(selectBeforeSort, "«Raggruppa» before «Ordine» in the DOM").toBe(
      true,
    );
  });

  test("M10-T24-AC2: every picked card always on screen, whatever control is used; «Raggruppa» and «Ordina» work as in M10-T22 and M10-T18-AC4 in both views", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t24_ac2",
    );
    const dialog = await openPickedCards(view, draftId);
    await expectAllCards(dialog, pool, "at open");

    // No control of the dialog (but the X) hides a card: tap each in turn.
    const count = await dialog.getByRole("button").count();
    for (let i = 0; i < count; i += 1) {
      const control = dialog.getByRole("button").nth(i);
      const name =
        (await control.getAttribute("aria-label")) ??
        (await control.innerText()).replace(/\s+/g, " ").trim();
      if (name === "Chiudi le mie carte") {
        continue;
      }
      await control.click();
      await expectAllCards(dialog, pool, `after «${name}»`);
    }
    await setSort(dialog, "none");
    await setView(dialog, "grid");

    // Grouping × sort × view: the expected order, sections and every card.
    for (const viewName of ["grid", "list"] as const) {
      await setView(dialog, viewName);
      for (const grouping of ["Colore", "Tipo"] as const) {
        await chooseGroup(dialog, grouping);
        for (const sort of ["none", "az", "cost"] as const) {
          await setSort(dialog, sort);
          const what = `${grouping}, ${sort}`;
          await expectShown(dialog, expected(pool, grouping, sort), what);
          await expectAllCards(dialog, pool, what);
        }
        await setSort(dialog, "none");
      }
      await view.screenshot({
        path: `test-results/m10-t24-ac2-${viewName}.png`,
      });
    }

    // The choice holds across a view switch.
    await chooseGroup(dialog, "Tipo");
    await setSort(dialog, "cost");
    await setView(dialog, "grid");
    expect(await selectedLabel(groupSelect(dialog))).toBe("Tipo");
    await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "true");
    await expectShown(dialog, expected(pool, "Tipo", "cost"), "after switch");
  });

  test("M10-T24-AC3: at 390×844 no horizontal scroll, and between the head and the first card only the «Raggruppa» and «Ordine» rows (cards one row higher)", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t24_ac3",
    );
    const dialog = await openPickedCards(view, draftId);

    for (const grouping of ["Colore", "Tipo"] as const) {
      await chooseGroup(dialog, grouping);
      for (const viewName of ["grid", "list"] as const) {
        await setView(dialog, viewName);
        const what = `${grouping}, ${viewName}`;
        await expectShown(dialog, expected(pool, grouping, "none"), what);
        await expectFitsPhoneWidth(view, what);

        // Measured at the top of the dialog.
        await dialog.evaluate((element) => {
          (element as unknown as { scrollTop: number }).scrollTop = 0;
        });
        const head = await headBottom(dialog);
        const select = await boxOf(groupSelect(dialog), "Raggruppa");
        const sort = await boxOf(sortGroup(dialog), "Ordine");
        const first = await firstContentTop(dialog, viewName);

        // No room for another 44 px row in any gap.
        expect(
          select.top - head,
          `gap head → «Raggruppa», ${what}`,
        ).toBeLessThan(MIN_TOUCH);
        expect(
          sort.top - select.bottom,
          `gap «Raggruppa» → «Ordine», ${what}`,
        ).toBeLessThan(MIN_TOUCH);
        expect(
          first - sort.bottom,
          `gap «Ordine» → first card, ${what}`,
        ).toBeLessThan(MIN_TOUCH);
        expect(
          first,
          `first card below «Ordine», ${what}`,
        ).toBeGreaterThanOrEqual(sort.bottom);
        // At most the two rows plus less than two rows of spacing.
        expect(first - head, `head → first card, ${what}`).toBeLessThan(
          select.height + sort.height + 2 * MIN_TOUCH,
        );
        await view.screenshot({
          path: `test-results/m10-t24-ac3-${grouping}-${viewName}.png`,
        });
      }
    }
  });
});
