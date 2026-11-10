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

// Acceptance tests for M10-T22 (AC1..AC5), Playwright project "dev": the
// dropdown «Raggruppa» of «Le mie carte» (D-079; A-068, A-023; M10-T18).
// The draft is seeded and played through the API (fixtures.ts): no request
// leaves localhost. Seed, GET /pool rewriter, locators and the A-023 mirror
// are the ones of m10-t18-picked-filter (a spec file cannot be imported
// without registering its tests).
//
// The fixture cube has no multi-type card, no planeswalker and no battle:
// GET /pool is answered with the type lines (and a few names and one cmc) of
// the cards rewritten, so every type section, multi-type cards, a card
// without a type line, case and accents in the names all show up.
//
// UI contract (texts in Italian), inside the dialog «Le mie carte»:
// - a native <select> with the accessible name «Raggruppa» (a real <label>)
//   and exactly two options, «Colore» and «Tipo»; «Colore» at every open;
// - «Colore»: the A-023 sections (h3 Bianco … Terre), as before; «A–Z» or
//   «Costo»: one flat list, no section headings (M10-T18);
// - «Tipo»: h3 sections in this order, only the non-empty ones: Creature,
//   Planeswalker, Istantanei, Stregonerie, Artefatti, Incantesimi,
//   Battaglie, Terre, then «Altro». A card goes to the first section among
//   its front-face types (cardTypes). Inside a section: the A-023 order
//   (no sort), or «A–Z» / «Costo» when chosen;
// - the filter «Tipo», the sort and the grouping combine; the grouping holds
//   in «Immagini» and «Lista» and across view switches; closing the dialog
//   (X or Esc) goes back to «Colore»;
// - at 390×844 no horizontal scroll, the select at least 44 px tall, every
//   section heading with contrast ≥ 4.5:1 on its background.

const PHONE_WIDTH = 390;
const MIN_TOUCH = 44;
const MIN_CONTRAST = 4.5;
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

// ---- Card types (mirror of cardTypes, A-068) ---------------------------------

const FILTER_TYPES = [
  { word: "Creature", label: "Creature" },
  { word: "Instant", label: "Istantanei" },
  { word: "Sorcery", label: "Stregonerie" },
  { word: "Artifact", label: "Artefatti" },
  { word: "Enchantment", label: "Incantesimi" },
  { word: "Planeswalker", label: "Planeswalker" },
  { word: "Land", label: "Terre" },
  { word: "Battle", label: "Battaglie" },
] as const;
type FilterLabel = (typeof FILTER_TYPES)[number]["label"];

function frontWords(card: PackCardView): Set<string> {
  const front = (card.typeLine ?? "").split(" // ")[0] ?? "";
  return new Set((front.split("—")[0] ?? "").split(/\s+/));
}

function withType(
  cards: readonly PackCardView[],
  label: FilterLabel,
): PackCardView[] {
  const word = FILTER_TYPES.find((t) => t.label === label)?.word ?? "";
  return cards.filter((card) => frontWords(card).has(word));
}

function expectedFilterNames(cards: readonly PackCardView[]): string[] {
  return [
    `Tutte (${cards.length})`,
    ...FILTER_TYPES.flatMap(({ label }) => {
      const n = withType(cards, label).length;
      return n === 0 ? [] : [`${label} (${n})`];
    }),
  ];
}

// ---- Type sections (D-079) ----------------------------------------------------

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

// The A-023 order as one sequence.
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

// The type sections, each keeping the order of `sequence`.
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

function expectedColour(cards: readonly PackCardView[], sort: Sort): Expected {
  if (sort === "none") {
    return fromSections(colourSections(cards));
  }
  return { names: ordered(cards, sort).map((c) => c.name), headings: [] };
}

function expectedType(cards: readonly PackCardView[], sort: Sort): Expected {
  return fromSections(typeSections(ordered(cards, sort)));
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

// 2 players, one pack of 14, 2 cards per pick, 6 sweeps: 12 picked cards and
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
    packSize: 14,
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

const imagesToggle = (dialog: Locator) => button(viewGroup(dialog), "Immagini");
const listToggle = (dialog: Locator) => button(viewGroup(dialog), "Lista");
const closeButton = (dialog: Locator) => button(dialog, "Chiudi le mie carte");
const azButton = (dialog: Locator) => button(sortGroup(dialog), "A–Z");
const costButton = (dialog: Locator) => button(sortGroup(dialog), "Costo");

function filterButton(
  dialog: Locator,
  cards: readonly PackCardView[],
  label: FilterLabel | "Tutte",
): Locator {
  const n = label === "Tutte" ? cards.length : withType(cards, label).length;
  return button(typeGroup(dialog), `${label} (${n})`);
}

const sectionHeadings = (dialog: Locator) =>
  dialog.getByRole("heading", { level: 3 });

async function shownHeadings(dialog: Locator): Promise<string[]> {
  return (await sectionHeadings(dialog).allTextContents()).map((t) => t.trim());
}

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

async function chooseGroup(
  dialog: Locator,
  label: "Colore" | "Tipo",
): Promise<void> {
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

// Names and h3 headings on screen, plus which heading each card sits under.
async function shownSectionsOf(
  dialog: Locator,
  view: View,
): Promise<{ heading: string; names: string[] }[]> {
  const cardSelector = view === "grid" ? "img" : '[data-testid="card-name"]';
  return dialog.evaluate((root, selector) => {
    type El = {
      tagName: string;
      textContent: string | null;
      getAttribute: (name: string) => string | null;
      matches: (selector: string) => boolean;
    };
    const all = (
      root as unknown as { querySelectorAll: (s: string) => El[] }
    ).querySelectorAll(`h3, ${selector}`);
    const out: { heading: string; names: string[] }[] = [];
    for (const element of Array.from(all)) {
      if (element.tagName === "H3") {
        out.push({ heading: (element.textContent ?? "").trim(), names: [] });
        continue;
      }
      if (!element.matches(selector)) {
        continue;
      }
      const name =
        element.tagName === "IMG"
          ? (element.getAttribute("alt") ?? "")
          : (element.textContent ?? "").trim();
      if (out.length === 0) {
        out.push({ heading: "", names: [] });
      }
      out[out.length - 1]?.names.push(name);
    }
    return out;
  }, cardSelector);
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
  expect(await shownHeadings(dialog), `headings, ${what} (${view})`).toEqual(
    expected.headings,
  );
}

// The exact cards under each heading.
async function expectSections(
  dialog: Locator,
  sections: readonly Section[],
  what: string,
): Promise<void> {
  const view = await currentView(dialog);
  await expect
    .poll(() => shownSectionsOf(dialog, view), {
      message: `sections, ${what} (${view})`,
    })
    .toEqual(
      sections.map((s) => ({
        heading: s.heading,
        names: s.cards.map((c) => c.name),
      })),
    );
}

async function openPickedCards(view: Page, draftId: string): Promise<Locator> {
  await view.goto(`/d/${draftId}/pick`);
  await expect(myCardsButton(view)).toBeVisible();
  return reopen(view);
}

async function reopen(view: Page): Promise<Locator> {
  await myCardsButton(view).click();
  const dialog = dialogOf(view);
  await expect(dialog).toBeVisible();
  await expect(typeGroup(dialog)).toBeVisible();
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

// ---- Contrast (WCAG 2), as in m10-t13-table-essentials ------------------------

type Rgba = { r: number; g: number; b: number; a: number };

function parseColour(text: string): Rgba | null {
  const match =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
      text.trim(),
    );
  if (match === null) {
    return text.trim() === "transparent" ? { r: 0, g: 0, b: 0, a: 0 } : null;
  }
  const alphaText = match[4];
  let a = 1;
  if (alphaText !== undefined) {
    a = alphaText.endsWith("%")
      ? parseFloat(alphaText) / 100
      : parseFloat(alphaText);
  }
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a };
}

function requireColour(text: string, what: string): Rgba {
  const colour = parseColour(text);
  if (colour === null) {
    throw new Error(`${what}: not an rgb colour: ${text}`);
  }
  return colour;
}

function over(top: Rgba, bottom: Rgba): Rgba {
  return {
    r: top.a * top.r + (1 - top.a) * bottom.r,
    g: top.a * top.g + (1 - top.a) * bottom.g,
    b: top.a * top.b + (1 - top.a) * bottom.b,
    a: 1,
  };
}

function luminance(colour: Rgba): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(colour.r) +
    0.7152 * channel(colour.g) +
    0.0722 * channel(colour.b)
  );
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// The text colour and the background colours of the element and its
// ancestors, innermost first.
async function contrastOnBackground(text: Locator): Promise<number> {
  const { colour, layers } = await text.evaluate((element) => {
    type El = { parentElement: El | null };
    const page = globalThis as unknown as {
      getComputedStyle: (e: El) => {
        getPropertyValue: (name: string) => string;
      };
    };
    const out: string[] = [];
    for (
      let item: El | null = element as unknown as El;
      item !== null;
      item = item.parentElement
    ) {
      out.push(
        page.getComputedStyle(item).getPropertyValue("background-color"),
      );
    }
    return {
      colour: page
        .getComputedStyle(element as unknown as El)
        .getPropertyValue("color"),
      layers: out,
    };
  });
  const parsed = layers.map((layer) => requireColour(layer, "background"));
  const firstOpaque = parsed.findIndex((layer) => layer.a >= 1);
  const stack = firstOpaque < 0 ? parsed : parsed.slice(0, firstOpaque + 1);
  let background: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...stack].reverse()) {
    background = over(layer, background);
  }
  const foreground = over(requireColour(colour, "text colour"), background);
  return contrast(foreground, background);
}

// ---- Tests ---------------------------------------------------------------------

test.describe("M10-T22 «Raggruppa» in «Le mie carte»", () => {
  test("M10-T22-AC1: a native <select> «Raggruppa» with exactly «Colore» and «Tipo», «Colore» at open; Vista, Tipo and Ordine unchanged", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t22_ac1",
    );
    const dialog = await openPickedCards(view, draftId);
    const select = groupSelect(dialog);
    await expect(select).toBeVisible();
    expect(
      await select.evaluate((element) => element.tagName),
      "native select",
    ).toBe("SELECT");
    // The name comes from a real <label> «Raggruppa».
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
    expect(await selectedLabel(select)).toBe("Colore");

    // Vista, Tipo and Ordine as in M10-T18.
    expect(await buttonNames(viewGroup(dialog))).toEqual(["Immagini", "Lista"]);
    await expect(imagesToggle(dialog)).toHaveAttribute("aria-pressed", "true");
    expect(await buttonNames(typeGroup(dialog))).toEqual(
      expectedFilterNames(pool),
    );
    expect(await pressedNames(typeGroup(dialog))).toEqual([
      `Tutte (${pool.length})`,
    ]);
    expect(await buttonNames(sortGroup(dialog))).toEqual(["A–Z", "Costo"]);
    expect(await pressedNames(sortGroup(dialog))).toEqual([]);
    await expectShown(dialog, expectedColour(pool, "none"), "at open");
    await view.screenshot({ path: "test-results/m10-t22-ac1-open.png" });

    // Choosing «Tipo» does not change the other controls.
    await chooseGroup(dialog, "Tipo");
    expect(await buttonNames(viewGroup(dialog))).toEqual(["Immagini", "Lista"]);
    expect(await buttonNames(typeGroup(dialog))).toEqual(
      expectedFilterNames(pool),
    );
    expect(await buttonNames(sortGroup(dialog))).toEqual(["A–Z", "Costo"]);
    await view.screenshot({ path: "test-results/m10-t22-ac1-type.png" });
  });

  test("M10-T22-AC2: with «Colore» the A-023 sections as today; «Colore» with «A–Z» or «Costo» stays one flat list", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t22_ac2",
    );
    const dialog = await openPickedCards(view, draftId);
    await expect(groupSelect(dialog)).toBeVisible();

    for (const viewName of ["grid", "list"] as const) {
      await setView(dialog, viewName);
      expect(await selectedLabel(groupSelect(dialog))).toBe("Colore");
      await expectSections(dialog, colourSections(pool), "Colore");
      await expectShown(dialog, expectedColour(pool, "none"), "Colore");

      await azButton(dialog).click();
      await expectShown(dialog, expectedColour(pool, "az"), "Colore, A–Z");
      await costButton(dialog).click();
      await expectShown(dialog, expectedColour(pool, "cost"), "Colore, Costo");
      await costButton(dialog).click();
      await expectShown(dialog, expectedColour(pool, "none"), "Colore again");

      // «Tipo» and back to «Colore»: the A-023 sections again.
      await chooseGroup(dialog, "Tipo");
      await chooseGroup(dialog, "Colore");
      await expectSections(dialog, colourSections(pool), "back to Colore");
    }
  });

  test("M10-T22-AC3: with «Tipo» the sections in order, only non-empty, «Altro» last, each card once in its first type; inside a section A-023, A–Z or Costo", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t22_ac3",
    );
    // The rewritten pool fills every section, «Altro» included.
    expect(typeSections(a023Order(pool)).map((s) => s.heading)).toEqual([
      ...TYPE_SECTION_LABELS,
    ]);
    // Multi-type cards land in their first section.
    const sectionOfName = (name: string) =>
      typeSectionOf(pool.find((c) => c.name === name) as PackCardView);
    expect(sectionOfName("zeta Bassa")).toBe("Creature");
    expect(sectionOfName("Alba Chiara")).toBe("Creature");
    expect(sectionOfName("Ùltima Rocca")).toBe("Artefatti");
    expect(sectionOfName("alba Scura")).toBe("Istantanei");
    expect(sectionOfName("Nessun Tipo")).toBe(OTHER);

    const dialog = await openPickedCards(view, draftId);
    await chooseGroup(dialog, "Tipo");

    for (const viewName of ["grid", "list"] as const) {
      await setView(dialog, viewName);
      for (const sort of ["none", "az", "cost"] as const) {
        if (sort === "az") {
          await azButton(dialog).click();
          await expect(azButton(dialog)).toHaveAttribute(
            "aria-pressed",
            "true",
          );
        } else if (sort === "cost") {
          await costButton(dialog).click();
          await expect(costButton(dialog)).toHaveAttribute(
            "aria-pressed",
            "true",
          );
        }
        const sections = typeSections(ordered(pool, sort));
        await expectSections(dialog, sections, `Tipo, ${sort}`);
        await expectShown(dialog, expectedType(pool, sort), `Tipo, ${sort}`);
        const names = await shownNames(dialog, viewName);
        expect(names, "each card once").toHaveLength(pool.length);
        expect(new Set(names).size, "each card once").toBe(pool.length);
        await view.screenshot({
          path: `test-results/m10-t22-ac3-${viewName}-${sort}.png`,
        });
      }
      // Back to no sort for the next view.
      await costButton(dialog).click();
      await expect(costButton(dialog)).toHaveAttribute("aria-pressed", "false");
    }

    // Only the non-empty sections: with «Creature» only its section.
    const creatures = withType(pool, "Creature");
    await filterButton(dialog, pool, "Creature").click();
    await expectSections(
      dialog,
      [{ heading: "Creature", cards: a023Order(creatures) }],
      "Tipo, Creature filter",
    );
  });

  test("M10-T22-AC4: grouping, filter and sort combine, hold across views, and the dropdown goes back to «Colore» after the X and after Esc", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t22_ac4",
    );
    let dialog = await openPickedCards(view, draftId);

    // «Artefatti» + «Tipo»: the Artifact Creature sits under Creature, the
    // Artifact Land and the plain Artifact under Artefatti.
    const artifacts = withType(pool, "Artefatti");
    expect(artifacts.map((c) => c.name).sort()).toEqual(
      ["zeta Bassa", "Ùltima Rocca", "ancora Ferro"].sort(),
    );
    await filterButton(dialog, pool, "Artefatti").click();
    await chooseGroup(dialog, "Tipo");
    const expectedArtifacts = typeSections(a023Order(artifacts));
    expect(expectedArtifacts.map((s) => s.heading)).toEqual([
      "Creature",
      "Artefatti",
    ]);
    expect(expectedArtifacts[0]?.cards.map((c) => c.name)).toEqual([
      "zeta Bassa",
    ]);
    await expectSections(dialog, expectedArtifacts, "Artefatti + Tipo");
    await view.screenshot({ path: "test-results/m10-t22-ac4-artifacts.png" });

    // Plus «A–Z»: same sections, names in order inside.
    await azButton(dialog).click();
    await expectSections(
      dialog,
      typeSections(nameOrder(artifacts)),
      "Artefatti + Tipo + A–Z",
    );

    // The list: grouping, filter and sort all hold.
    await setView(dialog, "list");
    expect(await selectedLabel(groupSelect(dialog))).toBe("Tipo");
    await expect(azButton(dialog)).toHaveAttribute("aria-pressed", "true");
    await expectSections(
      dialog,
      typeSections(nameOrder(artifacts)),
      "Artefatti + Tipo + A–Z, list",
    );

    // In the list: «Tutte» + «Costo», still by type; back to the images.
    await filterButton(dialog, pool, "Tutte").click();
    await costButton(dialog).click();
    await expectSections(
      dialog,
      typeSections(costOrder(pool)),
      "Tipo + Costo, list",
    );
    await setView(dialog, "grid");
    expect(await selectedLabel(groupSelect(dialog))).toBe("Tipo");
    await expectSections(
      dialog,
      typeSections(costOrder(pool)),
      "Tipo + Costo, images",
    );

    // «Colore» chosen in the images holds in the list.
    await chooseGroup(dialog, "Colore");
    await costButton(dialog).click();
    await setView(dialog, "list");
    expect(await selectedLabel(groupSelect(dialog))).toBe("Colore");
    await expectShown(dialog, expectedColour(pool, "none"), "Colore, list");
    await chooseGroup(dialog, "Tipo");
    await setView(dialog, "grid");
    expect(await selectedLabel(groupSelect(dialog))).toBe("Tipo");
    await expectShown(dialog, expectedType(pool, "none"), "Tipo, images");

    // The X: closed and opened again, back to «Colore».
    await closeButton(dialog).click();
    await expect(dialogOf(view)).toBeHidden();
    dialog = await reopen(view);
    expect(await selectedLabel(groupSelect(dialog))).toBe("Colore");
    await expectShown(dialog, expectedColour(pool, "none"), "after the X");

    // Esc: the same.
    await chooseGroup(dialog, "Tipo");
    await expectShown(dialog, expectedType(pool, "none"), "Tipo before Esc");
    await view.keyboard.press("Escape");
    await expect(dialogOf(view)).toBeHidden();
    dialog = await reopen(view);
    expect(await selectedLabel(groupSelect(dialog))).toBe("Colore");
    await expectShown(dialog, expectedColour(pool, "none"), "after Esc");
  });

  test("M10-T22-AC5: at 390×844 no horizontal scroll with «Colore» and «Tipo» in both views, the select at least 44 px tall, section headings with contrast ≥ 4.5:1", async ({
    page,
    openContext,
  }) => {
    const { view, draftId, pool } = await seedPool(
      page,
      openContext,
      "t22_ac5",
    );
    const dialog = await openPickedCards(view, draftId);
    const select = groupSelect(dialog);
    await expect(select).toBeVisible();
    const box = await select.boundingBox();
    expect(box, "box of the select").not.toBeNull();
    expect(box?.height ?? 0, "height of the select").toBeGreaterThanOrEqual(
      MIN_TOUCH,
    );
    expect(box?.width ?? 0, "width of the select").toBeLessThanOrEqual(
      PHONE_WIDTH,
    );

    for (const group of ["Colore", "Tipo"] as const) {
      await chooseGroup(dialog, group);
      for (const viewName of ["grid", "list"] as const) {
        await setView(dialog, viewName);
        const expected =
          group === "Colore"
            ? expectedColour(pool, "none")
            : expectedType(pool, "none");
        await expectShown(dialog, expected, `${group}, ${viewName}`);
        await expectFitsPhoneWidth(view, `${group}, ${viewName}`);
        const headings = await sectionHeadings(dialog).all();
        expect(headings.length).toBe(expected.headings.length);
        for (const heading of headings) {
          await heading.scrollIntoViewIfNeeded();
          const text = (await heading.textContent()) ?? "";
          expect(
            await contrastOnBackground(heading),
            `contrast of «${text.trim()}», ${group}, ${viewName}`,
          ).toBeGreaterThanOrEqual(MIN_CONTRAST);
        }
        await view.screenshot({
          path: `test-results/m10-t22-ac5-${group}-${viewName}.png`,
        });
      }
    }
  });
});
