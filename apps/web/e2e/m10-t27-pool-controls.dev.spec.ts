import type { Locator, Page } from "@playwright/test";
import { poolText } from "../../../packages/shared/src/pool-text.ts";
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

// Acceptance tests for M10-T27 (AC1..AC4), Playwright project "dev": the
// controls of «Le mie carte» on the pool page of a finished draft,
// /d/<id>/pool «Le tue carte» (D-084; D-079, A-068, A-023; M10-T22,
// M10-T18-AC4, M10-T24; changes the screen of M6-T4 T4a).
// The drafts are seeded and played through the API (fixtures.ts): no request
// leaves localhost. GET /pool is answered with rewritten type lines, names
// and one cmc, as in m10-t22-picked-group, so every type section, multi-type
// cards, a card without a type line, case and accents in names show up. The
// A-023 / D-079 / M10-T18 mirrors are copies of m10-t22-picked-group (a spec
// file cannot be imported without registering its tests).
//
// UI contract (texts in Italian), on /d/<id>/pool:
// - the same controls as the dialog «Le mie carte», in the same order (top
//   to bottom: «Vista», «Raggruppa», «Ordina») and with the same look
//   (computed styles equal to the dialog's): a group «Vista» with
//   «Immagini» / «Lista» (aria-pressed); a native <select> with a real
//   <label> «Raggruppa» and the options «Colore» / «Tipo»; a group «Ordine»
//   with the visible label «Ordina» and «A–Z» / «Costo» (aria-pressed; a
//   tap on the active one goes back to no sort). No type filter row;
// - at open: «Lista», «Colore», no sort: the A-023 sections, as M6-T4-AC1;
// - «Colore» + «A–Z»/«Costo»: one flat list, no section headings; «Tipo»:
//   sections Creature … Terre, «Altro», each keeping the chosen order;
//   choices hold across view switches;
// - «Lista»: rows [data-testid="pool-card"] with [data-testid="card-name"];
//   «Immagini»: card images whose alt is the card name;
// - «Copia lista» copies every card in the order of the screen, one line
//   `1 <name>` per card (poolText), no section headings;
// - at 390×844 no horizontal scroll; buttons and select at least 44 px tall.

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

// ---- Type sections (mirror of cardTypes and D-079) ---------------------------

function frontWords(card: PackCardView): Set<string> {
  const front = (card.typeLine ?? "").split(" // ")[0] ?? "";
  return new Set((front.split("—")[0] ?? "").split(/\s+/));
}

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

const SECTION_HEADINGS: readonly string[] = [
  ...new Set<string>([...COLOUR_GROUPS, ...TYPE_SECTION_LABELS]),
];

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
type Grouping = "Colore" | "Tipo";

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

type ShownSection = { heading: string; names: string[] };

// The expected screen: sections with their cards; a flat list is one
// section with the empty heading.
function expectedScreen(
  cards: readonly PackCardView[],
  grouping: Grouping,
  sort: Sort,
): ShownSection[] {
  const sections =
    grouping === "Tipo"
      ? typeSections(ordered(cards, sort))
      : sort === "none"
        ? colourSections(cards)
        : [{ heading: "", cards: ordered(cards, sort) }];
  return sections.map((s) => ({
    heading: s.heading,
    names: s.cards.map((c) => c.name),
  }));
}

const flatNames = (sections: readonly ShownSection[]): string[] =>
  sections.flatMap((s) => s.names);

// ---- Seed --------------------------------------------------------------------

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

type Seeded = { view: Page; draftId: string; pool: PackCardView[] };

// 2 players, one pack of 12 each, 2 cards per pick, played to the end: 12 cards
// each. The pool the app sees is the rewritten one.
async function seedFinishedPool(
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
    picksPerPass: 2,
  });
  const view = playerAt(run, 0).page;
  const pool = rewritten(await getPoolViaApi(view, run.draftId));
  expect(pool).toHaveLength(POOL_SIZE);
  expect(new Set(pool.map((card) => card.name)).size, "unique names").toBe(
    POOL_SIZE,
  );
  await rewritePool(view, run.draftId);
  return { view, draftId: run.draftId, pool };
}

// ---- Clipboard stub (as in m10-t15a-menu-pages) ------------------------------

// navigator.clipboard.writeText records every call in
// window.__clipboardWrites and resolves.
const CLIPBOARD_STUB = `
  window.__clipboardWrites = [];
  Object.defineProperty(Clipboard.prototype, "writeText", {
    configurable: true,
    writable: true,
    value: function writeText(text) {
      window.__clipboardWrites.push(String(text));
      return Promise.resolve();
    },
  });
`;

async function clipboardWrites(page: Page): Promise<string[]> {
  return page.evaluate<string[]>("window.__clipboardWrites ?? []");
}

// ---- Locators ----------------------------------------------------------------

function button(scope: Page | Locator, name: string | RegExp): Locator {
  return scope.getByRole("button", {
    name,
    exact: typeof name === "string",
  });
}

function groupNamed(scope: Page | Locator, name: string): Locator {
  return scope.getByRole("group", { name, exact: true });
}

const viewGroup = (scope: Page | Locator) => groupNamed(scope, "Vista");
const sortGroup = (scope: Page | Locator) => groupNamed(scope, "Ordine");
const groupSelect = (scope: Page | Locator) =>
  scope.getByRole("combobox", { name: "Raggruppa", exact: true });
const imagesToggle = (scope: Page | Locator) =>
  button(viewGroup(scope), "Immagini");
const listToggle = (scope: Page | Locator) => button(viewGroup(scope), "Lista");
const azButton = (scope: Page | Locator) => button(sortGroup(scope), "A–Z");
const costButton = (scope: Page | Locator) => button(sortGroup(scope), "Costo");
const copyButton = (page: Page) => button(page, "Copia lista");

async function buttonNames(group: Locator): Promise<string[]> {
  return (await group.getByRole("button").allInnerTexts()).map((text) =>
    text.replace(/\s+/g, " ").trim(),
  );
}

async function pressedNames(group: Locator): Promise<string[]> {
  const buttons = group.getByRole("button");
  const names: string[] = [];
  for (let i = 0; i < (await buttons.count()); i += 1) {
    const item = buttons.nth(i);
    if ((await item.getAttribute("aria-pressed")) === "true") {
      names.push((await item.innerText()).replace(/\s+/g, " ").trim());
    }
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

async function chooseGroup(page: Page, label: Grouping): Promise<void> {
  await groupSelect(page).selectOption({ label });
  await expect.poll(() => selectedLabel(groupSelect(page))).toBe(label);
}

async function chooseSort(page: Page, sort: Sort): Promise<void> {
  const wanted = sort === "az" ? ["A–Z"] : sort === "cost" ? ["Costo"] : [];
  const now = await pressedNames(sortGroup(page));
  if (JSON.stringify(now) === JSON.stringify(wanted)) {
    return;
  }
  if (sort === "none") {
    // A tap on the active one goes back to no sort (M10-T18-AC4).
    await (now[0] === "A–Z" ? azButton : costButton)(page).click();
  } else {
    await (sort === "az" ? azButton : costButton)(page).click();
  }
  await expect
    .poll(() => pressedNames(sortGroup(page)), { message: `sort ${sort}` })
    .toEqual(wanted);
}

type View = "grid" | "list";

async function currentView(page: Page): Promise<View> {
  return (await listToggle(page).getAttribute("aria-pressed")) === "true"
    ? "list"
    : "grid";
}

async function setView(page: Page, view: View): Promise<void> {
  await (view === "grid" ? imagesToggle : listToggle)(page).click();
  await expect
    .poll(() => currentView(page), { message: "current view" })
    .toBe(view);
}

// The section headings and card names on screen, in document order. Only
// headings with a section label count (not «Le tue carte»); in «Immagini»
// the cards are the images whose alt is a pool card name, in «Lista» the
// card names of the rows. Cards before any heading go to the "" section.
async function shownSections(
  page: Page,
  view: View,
  pool: readonly PackCardView[],
): Promise<ShownSection[]> {
  return page.evaluate(
    ({ view: v, headings, names }) => {
      type El = {
        tagName: string;
        textContent: string | null;
        getAttribute: (name: string) => string | null;
        closest: (selector: string) => El | null;
      };
      const doc = (
        globalThis as unknown as {
          document: { querySelectorAll: (s: string) => El[] };
        }
      ).document;
      const headingSet = new Set(headings);
      const nameSet = new Set(names);
      const cardSelector = v === "grid" ? "img" : '[data-testid="card-name"]';
      const all = Array.from(
        doc.querySelectorAll(`h1, h2, h3, h4, h5, h6, ${cardSelector}`),
      );
      const out: { heading: string; names: string[] }[] = [];
      for (const element of all) {
        if (/^H[1-6]$/.test(element.tagName)) {
          const text = (element.textContent ?? "").trim();
          if (headingSet.has(text)) {
            out.push({ heading: text, names: [] });
          }
          continue;
        }
        let name: string;
        if (element.tagName === "IMG") {
          name = element.getAttribute("alt") ?? "";
          if (!nameSet.has(name)) {
            continue;
          }
        } else {
          if (element.closest('[data-testid="pool-card"]') === null) {
            continue;
          }
          name = (element.textContent ?? "").trim();
        }
        if (out.length === 0) {
          out.push({ heading: "", names: [] });
        }
        out[out.length - 1]?.names.push(name);
      }
      return out;
    },
    {
      view,
      headings: [...SECTION_HEADINGS],
      names: pool.map((card) => card.name),
    },
  );
}

async function expectScreen(
  page: Page,
  pool: readonly PackCardView[],
  expected: readonly ShownSection[],
  what: string,
): Promise<void> {
  const view = await currentView(page);
  await expect
    .poll(() => shownSections(page, view, pool), {
      message: `${what} (${view})`,
    })
    .toEqual(expected);
}

async function openPool(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/pool`);
  await expect(
    page.getByRole("heading", { name: "Le tue carte", exact: true }),
  ).toBeVisible();
  await expect(groupSelect(page)).toBeVisible();
}

async function expectFitsPhoneWidth(page: Page, what: string): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width, `page scrollWidth, ${what}`).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

async function heightOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, "bounding box").not.toBeNull();
  return box?.height ?? 0;
}

async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, "bounding box").not.toBeNull();
  return box?.y ?? 0;
}

// ---- Look: computed styles ---------------------------------------------------

const LOOK_PROPERTIES = [
  "height",
  "font-family",
  "font-size",
  "font-weight",
  "color",
  "background-color",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "border-top-left-radius",
  "padding-top",
  "padding-left",
] as const;

async function lookOf(locator: Locator): Promise<Record<string, string>> {
  return locator.evaluate(
    (element, properties) => {
      const style = (
        globalThis as unknown as {
          getComputedStyle: (e: unknown) => {
            getPropertyValue: (name: string) => string;
          };
        }
      ).getComputedStyle(element);
      return Object.fromEntries(
        properties.map((p) => [p, style.getPropertyValue(p)]),
      );
    },
    LOOK_PROPERTIES as readonly string[],
  );
}

type Controls = {
  images: Locator;
  list: Locator;
  select: Locator;
  az: Locator;
  cost: Locator;
  groupLabel: Locator;
  sortLabel: Locator;
};

function controlsIn(scope: Page | Locator): Controls {
  return {
    images: imagesToggle(scope),
    list: listToggle(scope),
    select: groupSelect(scope),
    az: azButton(scope),
    cost: costButton(scope),
    groupLabel: scope.locator("label").filter({ hasText: /^Raggruppa$/ }),
    sortLabel: sortGroup(scope).getByText("Ordina", { exact: true }),
  };
}

async function looksOf(c: Controls): Promise<Record<string, unknown>> {
  return {
    images: await lookOf(c.images),
    list: await lookOf(c.list),
    select: await lookOf(c.select),
    az: await lookOf(c.az),
    cost: await lookOf(c.cost),
    groupLabel: await lookOf(c.groupLabel),
    sortLabel: await lookOf(c.sortLabel),
  };
}

// The dialog «Le mie carte» of a running draft, in «Lista» with no sort:
// the reference for the look of the controls.
async function referenceDialog(
  page: Page,
  openContext: Parameters<typeof seedRunningDraft>[0]["openContext"],
): Promise<Locator> {
  const run = await seedRunningDraft({
    page,
    openContext,
    prefix: "t27_ref",
    players: 2,
    packsPerPlayer: 1,
    packSize: 6,
    picksPerPass: 1,
  });
  for (const player of run.players) {
    const current = await getPackViaApi(player.page, run.draftId);
    if (current.pack !== null) {
      await pickViaApi(player.page, run.draftId);
    }
  }
  const view = playerAt(run, 0).page;
  await view.goto(`/d/${run.draftId}/pick`);
  const open = button(view, /^Le mie carte \(\d+\)$/);
  await expect(open).toBeVisible();
  await open.click();
  const dialog = view.getByRole("dialog", {
    name: "Le mie carte",
    exact: true,
  });
  await expect(groupSelect(dialog)).toBeVisible();
  await listToggle(dialog).click();
  await expect(listToggle(dialog)).toHaveAttribute("aria-pressed", "true");
  return dialog;
}

// ---- Tests ---------------------------------------------------------------------

test.describe("M10-T27 controls of «Le tue carte» at the end of the draft", () => {
  test("M10-T27-AC1: the pool page has Vista, Raggruppa and Ordina as in «Le mie carte», same order and look; at open Lista, Colore, no sort (A-023 sections)", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedFinishedPool(
      page,
      openContext,
      "t27_ac1",
    );
    await openPool(view, draftId);

    // The controls and their choices.
    expect(await buttonNames(viewGroup(view))).toEqual(["Immagini", "Lista"]);
    const select = groupSelect(view);
    expect(
      await select.evaluate((element) => element.tagName),
      "native select",
    ).toBe("SELECT");
    const labelText = await select.evaluate((element) => {
      const el = element as unknown as {
        labels: { textContent: string | null }[] | null;
      };
      return Array.from(el.labels ?? []).map((l) =>
        (l.textContent ?? "").trim(),
      );
    });
    expect(labelText, "label of the select").toEqual(["Raggruppa"]);
    expect(
      (await select.locator("option").allTextContents()).map((t) => t.trim()),
    ).toEqual(["Colore", "Tipo"]);
    expect(await buttonNames(sortGroup(view))).toEqual(["A–Z", "Costo"]);
    await expect(
      sortGroup(view).getByText("Ordina", { exact: true }),
    ).toBeVisible();
    // No type filter row (M10-T24).
    await expect(button(view, /^Tutte\b/)).toHaveCount(0);

    // At open: Lista, Colore, no sort, the A-023 sections.
    expect(await pressedNames(viewGroup(view))).toEqual(["Lista"]);
    expect(await selectedLabel(select)).toBe("Colore");
    expect(await pressedNames(sortGroup(view))).toEqual([]);
    await expectScreen(
      view,
      pool,
      expectedScreen(pool, "Colore", "none"),
      "at open",
    );

    // Same order as in the dialog: Vista, then Raggruppa, then Ordina.
    const vistaTop = await topOf(viewGroup(view));
    const selectTop = await topOf(select);
    const sortTop = await topOf(sortGroup(view));
    expect(vistaTop, "Vista above Raggruppa").toBeLessThan(selectTop);
    expect(selectTop, "Raggruppa above Ordina").toBeLessThan(sortTop);
    await view.screenshot({ path: "test-results/m10-t27-ac1-open.png" });

    // Same look as the dialog «Le mie carte», both in «Lista», no sort. The
    // reference draft is seeded in a new context: `page` may be the viewer.
    const poolLook = await looksOf(controlsIn(view));
    const refPage = await (await openContext()).newPage();
    const dialog = await referenceDialog(refPage, openContext);
    expect(poolLook, "look of the controls").toEqual(
      await looksOf(controlsIn(dialog)),
    );
  });

  test("M10-T27-AC2: Raggruppa and Ordina work as in M10-T22 and M10-T18-AC4, in both views", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedFinishedPool(
      page,
      openContext,
      "t27_ac2",
    );
    // The rewritten pool fills every type section, «Altro» included.
    expect(typeSections(a023Order(pool)).map((s) => s.heading)).toEqual([
      ...TYPE_SECTION_LABELS,
    ]);
    await openPool(view, draftId);

    for (const viewName of ["list", "grid"] as const) {
      await setView(view, viewName);
      for (const grouping of ["Colore", "Tipo"] as const) {
        await chooseGroup(view, grouping);
        for (const sort of ["none", "az", "cost", "none"] as const) {
          await chooseSort(view, sort);
          const expected = expectedScreen(pool, grouping, sort);
          await expectScreen(view, pool, expected, `${grouping}, ${sort}`);
          const names = flatNames(expected);
          expect(names, "each card once").toHaveLength(pool.length);
        }
        await view.screenshot({
          path: `test-results/m10-t27-ac2-${viewName}-${grouping}.png`,
          fullPage: true,
        });
      }
      await chooseGroup(view, "Colore");
    }

    // The choices hold across view switches.
    await chooseGroup(view, "Tipo");
    await chooseSort(view, "az");
    await setView(view, "list");
    expect(await selectedLabel(groupSelect(view))).toBe("Tipo");
    await expect(azButton(view)).toHaveAttribute("aria-pressed", "true");
    await expectScreen(
      view,
      pool,
      expectedScreen(pool, "Tipo", "az"),
      "Tipo + A–Z after switching to Lista",
    );
    await chooseSort(view, "cost");
    await setView(view, "grid");
    expect(await selectedLabel(groupSelect(view))).toBe("Tipo");
    await expect(costButton(view)).toHaveAttribute("aria-pressed", "true");
    await expectScreen(
      view,
      pool,
      expectedScreen(pool, "Tipo", "cost"),
      "Tipo + Costo after switching to Immagini",
    );
  });

  test("M10-T27-AC3: «Copia lista» copies every card in the order of the screen, one line «1 Nome» each, after changing grouping and sort", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedFinishedPool(
      page,
      openContext,
      "t27_ac3",
    );
    await view.addInitScript(CLIPBOARD_STUB);
    await openPool(view, draftId);
    await expect(copyButton(view)).toBeVisible();

    const cases: { view: View; grouping: Grouping; sort: Sort }[] = [
      { view: "list", grouping: "Colore", sort: "none" },
      { view: "list", grouping: "Colore", sort: "az" },
      { view: "list", grouping: "Colore", sort: "cost" },
      { view: "list", grouping: "Tipo", sort: "none" },
      { view: "list", grouping: "Tipo", sort: "az" },
      { view: "grid", grouping: "Tipo", sort: "cost" },
      { view: "grid", grouping: "Colore", sort: "az" },
      { view: "grid", grouping: "Colore", sort: "none" },
    ];
    let copies = 0;
    for (const c of cases) {
      const what = `${c.view}, ${c.grouping}, ${c.sort}`;
      if ((await currentView(view)) !== c.view) {
        await setView(view, c.view);
      }
      await chooseGroup(view, c.grouping);
      await chooseSort(view, c.sort);
      const expected = flatNames(expectedScreen(pool, c.grouping, c.sort));
      await expect
        .poll(async () => flatNames(await shownSections(view, c.view, pool)), {
          message: `screen, ${what}`,
        })
        .toEqual(expected);

      await copyButton(view).click();
      copies += 1;
      await expect
        .poll(async () => (await clipboardWrites(view)).length, {
          message: `copies, ${what}`,
        })
        .toBe(copies);
      const written = (await clipboardWrites(view)).at(-1);
      expect(written, `copied text, ${what}`).toBe(poolText(expected));
      // Every card, one line «1 Nome» each, no headings.
      expect(written?.split("\n").filter((l) => l !== "")).toHaveLength(
        pool.length,
      );
    }
  });

  test("M10-T27-AC4: at 390×844 no horizontal scroll; buttons and the select at least 44 px tall", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedFinishedPool(
      page,
      openContext,
      "t27_ac4",
    );
    await openPool(view, draftId);

    const controls: [string, Locator][] = [
      ["Immagini", imagesToggle(view)],
      ["Lista", listToggle(view)],
      ["Raggruppa", groupSelect(view)],
      ["A–Z", azButton(view)],
      ["Costo", costButton(view)],
      ["Copia lista", copyButton(view)],
    ];
    for (const [name, locator] of controls) {
      await expect(locator, name).toBeVisible();
      expect(
        await heightOf(locator),
        `height of «${name}»`,
      ).toBeGreaterThanOrEqual(MIN_TOUCH);
    }

    for (const viewName of ["list", "grid"] as const) {
      await setView(view, viewName);
      for (const grouping of ["Colore", "Tipo"] as const) {
        await chooseGroup(view, grouping);
        for (const sort of ["none", "cost"] as const) {
          await chooseSort(view, sort);
          const what = `${viewName}, ${grouping}, ${sort}`;
          await expectScreen(
            view,
            pool,
            expectedScreen(pool, grouping, sort),
            what,
          );
          await expectFitsPhoneWidth(view, what);
        }
        await chooseSort(view, "none");
        await view.screenshot({
          path: `test-results/m10-t27-ac4-${viewName}-${grouping}.png`,
          fullPage: true,
        });
      }
    }
  });
});
