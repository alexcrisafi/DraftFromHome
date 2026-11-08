import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getMatchesViaApi,
  getPoolViaApi,
  groupOf,
  loginAs,
  reportResultViaApi,
  saveDeckViaApi,
  seedDoneDraft,
  test,
  uniqueUserName,
  type MatchResultInput,
  type RunningDraft,
  type SeededUser,
} from "./fixtures";

// Acceptance test for M8-T3 (T3a: AC1, D-046), Playwright project "dev": the
// statistics page of a group (requirements: Statistiche; design:
// Statistiche, API dell'app; A-028..A-035, D-046). Two drafts are seeded in
// the same group with the same 4 people and played to the end through the
// API (fixtures.ts: seedDoneDraft, `group` option); 3 of the 4 save a deck
// and every match is reported. The expected values come from
// GET /api/groups/:id/stats (M8-T1):
// `{ players, pickOrder, firstPicks, colors, mainCards }`.
//
// UI contract (texts in Italian; constants in apps/web/src/stats-view.ts):
// - group page /g/<id>: a link «Statistiche» (href /g/<id>/stats), below
//   the drafts section (heading «Draft»);
// - page /g/<id>/stats, one column. Each list is a <section> with an <h2>;
//   each row of a list is an <li> (not nested in another <li>) or a table
//   row <tr> with <td> cells:
//   - «Giocatori»: one row per player of `players`, with the name (display
//     name, else username), the match record «V-P-S» as `W-D-L` (e.g.
//     «2-1-0»), the game win rate and «<n> draft» (e.g. «2 draft»); the
//     colours of each of the player's decks as a chip whose exact text is
//     the colour key (e.g. «WU», «C»), under the name;
//   - «Colori dei mazzi»: one row per entry of `colors`: the colour key as a
//     chip (exact text), «<n> mazzi» («1 mazzo»), `W-D-L`, the win rate;
//   - «Primi pick»: the first 10 of `firstPicks` by count (desc), with the
//     card name and the count as a number;
//   - «Posizione media di pick»: the first 20 by average pick (asc) of the
//     cards with at least MIN_PICKS = 2 picks, with the name, the average
//     with 1 decimal («2.5» or «2,5») and the number of picks;
//   - «Carte nel main»: the first 20 by win rate (desc) of the cards with at
//     least MIN_MATCHES = 3 matches (won + drawn + lost), with the name, the
//     win rate and the number of matches;
//   - percentages as `Math.round(x * 100)` followed by «%», «—» for null;
//   - a legend «V-P-S = vinte, pareggiate, perse»;
//   - empty state (no done draft): «Nessun draft concluso.»
// - no horizontal scroll at 390×844; long names are ellipsised or wrap,
//   never clipped or pushed off screen.

const PHONE_WIDTH = 390;
// Seeding two drafts of 4 players and 6 matches each takes a while.
const TEST_TIMEOUT_MS = 240_000;

// Mirrors of the constants of apps/web/src/stats-view.ts (A-029).
const MIN_PICKS = 2;
const MIN_MATCHES = 3;
const TOP_FIRST_PICKS = 10;
const TOP_PICK_ORDER = 20;
const TOP_MAIN_CARDS = 20;

const EMPTY_TEXT = "Nessun draft concluso.";
const LEGEND_TEXT = "V-P-S = vinte, pareggiate, perse";
const SECTION_TITLES = [
  "Giocatori",
  "Colori dei mazzi",
  "Primi pick",
  "Posizione media di pick",
  "Carte nel main",
] as const;

// 4 players, 2 packs of 14, pick 2 (D-047: Pick 3 is gone): 14 decisions
// per seat, 28-card pools and 112 cards per draft, so the two drafts share
// some cards (pick order with at least 2 picks). Each deck plays 3 matches
// per draft, so every main card reaches MIN_MATCHES.
const CONFIG = { players: 4, packsPerPlayer: 2, packSize: 14, picksPerPass: 2 };

// 17 characters: the admin's user name is `${PREFIX}_admin_<8 hex>`, the
// longest dev-login allows (32), with no space to break on.
const PREFIX = "m8t3_stats_longer";

// The deck colours of each person, by creation order (admin first); the
// last one saves no deck (A-004).
const DECK_PAIRS: readonly (readonly string[] | null)[] = [
  ["W", "U"],
  ["B", "R"],
  ["G", "W"],
  null,
];

// The results reported in each draft, match by match.
const RESULTS: readonly MatchResultInput[] = [
  { gamesHome: 2, gamesAway: 0, gamesDraw: 0 },
  { gamesHome: 2, gamesAway: 1, gamesDraw: 0 },
  { gamesHome: 1, gamesAway: 1, gamesDraw: 1 },
  { gamesHome: 0, gamesAway: 2, gamesDraw: 0 },
  { gamesHome: 1, gamesAway: 2, gamesDraw: 0 },
  { gamesHome: 2, gamesAway: 0, gamesDraw: 1 },
];

// ---- Response of GET /api/groups/:id/stats (D-046) ---------------------------

type DeckEntry = { draftId: string; finishedAt: number; colors: string };

type PlayerStats = {
  userId: string;
  username: string;
  displayName: string | null;
  drafts: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  gameWinRate: number | null;
  decks: DeckEntry[];
};

type PickOrderEntry = {
  cardKey: string;
  name: string;
  avgPick: number;
  picks: number;
};

type FirstPickEntry = { cardKey: string; name: string; count: number };

type ColorStats = {
  colors: string;
  decks: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  winRate: number | null;
};

type MainCardStats = {
  cardKey: string;
  name: string;
  decks: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  winRate: number | null;
};

type GroupStats = {
  players: PlayerStats[];
  pickOrder: PickOrderEntry[];
  firstPicks: FirstPickEntry[];
  colors: ColorStats[];
  mainCards: MainCardStats[];
};

// ---- Helpers ----------------------------------------------------------------

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// `n` as a whole number in the text, not part of another number or decimal.
function hasNumber(text: string, n: number): boolean {
  return new RegExp(`(^|[^\\d.,])${n}([^\\d.,]|$)`).test(text);
}

function percent(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

// The percentage as shown, matched as a whole token.
function percentPattern(rate: number | null): RegExp {
  return rate === null
    ? /—/
    : new RegExp(`(^|[^\\d])${escapeRegExp(percent(rate))}`);
}

function record(r: {
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
}): string {
  return `${r.matchesWon}-${r.matchesDrawn}-${r.matchesLost}`;
}

function matchesOf(card: MainCardStats): number {
  return card.matchesWon + card.matchesDrawn + card.matchesLost;
}

function nameOfPlayer(player: PlayerStats): string {
  return player.displayName ?? player.username;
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

// The texts of the page that are clipped: an element with its own text that
// is wider than its box without an ellipsis, that goes past the viewport,
// or that goes past an ancestor which hides its overflow.
async function clippedTexts(page: Page): Promise<string[]> {
  // The e2e code has no DOM lib: minimal types for the page objects.
  type Rect = { left: number; right: number; width: number; height: number };
  type El = {
    childNodes: ArrayLike<{ nodeType: number; textContent: string | null }>;
    parentElement: El | null;
    scrollWidth: number;
    clientWidth: number;
    textContent: string | null;
    tagName: string;
    getBoundingClientRect(): Rect;
  };
  type Style = {
    display: string;
    overflowX: string;
    textOverflow: string;
    whiteSpace: string;
  };
  type Win = {
    innerWidth: number;
    getComputedStyle(el: El): Style;
    document: { body: El; querySelectorAll(selector: string): ArrayLike<El> };
  };
  return page.evaluate(() => {
    const win = globalThis as unknown as Win;
    const TEXT_NODE = 3;
    const hides = (overflow: string): boolean =>
      overflow === "hidden" ||
      overflow === "clip" ||
      overflow === "auto" ||
      overflow === "scroll";
    const problems: string[] = [];
    for (const el of Array.from(win.document.querySelectorAll("body *"))) {
      const ownText = Array.from(el.childNodes)
        .filter((node) => node.nodeType === TEXT_NODE)
        .map((node) => node.textContent ?? "")
        .join("")
        .trim();
      if (ownText === "" || el.tagName === "SCRIPT" || el.tagName === "STYLE") {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        continue;
      }
      const style = win.getComputedStyle(el);
      const label = `${el.tagName.toLowerCase()} «${ownText}»`;
      if (rect.left < -0.5 || rect.right > win.innerWidth + 0.5) {
        problems.push(`${label} goes past the viewport`);
        continue;
      }
      const ellipsis =
        style.textOverflow === "ellipsis" && hides(style.overflowX);
      if (
        style.display !== "inline" &&
        el.scrollWidth > el.clientWidth + 1 &&
        !ellipsis
      ) {
        problems.push(`${label} is wider than its box without an ellipsis`);
        continue;
      }
      for (
        let parent = el.parentElement;
        parent !== null && parent !== win.document.body;
        parent = parent.parentElement
      ) {
        if (!hides(win.getComputedStyle(parent).overflowX)) {
          continue;
        }
        const box = parent.getBoundingClientRect();
        if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5) {
          problems.push(`${label} is cut by a ${parent.tagName.toLowerCase()}`);
          break;
        }
      }
    }
    return problems;
  });
}

async function getStatsViaApi(
  page: Page,
  groupId: string,
): Promise<GroupStats> {
  const response = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}/stats`,
  );
  expect(response.status(), `GET stats: ${await response.text()}`).toBe(200);
  return (await response.json()) as GroupStats;
}

const sectionOf = (page: Page, title: string): Locator =>
  page.locator("section").filter({
    has: page.getByRole("heading", { level: 2, name: title, exact: true }),
  });

// The rows of a list: <li> not nested in another <li>, or <tr> with cells.
const rowsOf = (section: Locator): Locator =>
  section.locator("li:not(li li), tr:has(td)");

async function rowTexts(section: Locator): Promise<string[]> {
  return (await rowsOf(section).allInnerTexts()).map((text) =>
    text.replace(/\s+/g, " ").trim(),
  );
}

// The entry whose name the row shows: the longest name found in the text
// (a double-faced name contains the name of its front face).
function entryOfRow<T extends { name: string }>(
  text: string,
  entries: readonly T[],
): T | undefined {
  let found: T | undefined;
  for (const entry of entries) {
    if (
      text.includes(entry.name) &&
      (found === undefined || entry.name.length > found.name.length)
    ) {
      found = entry;
    }
  }
  return found;
}

function sortedNumbers(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

// From the group page to the statistics, through the link.
async function openStats(page: Page, groupId: string): Promise<void> {
  await page.goto(`/g/${groupId}`);
  const draftsHeading = page.getByRole("heading", {
    level: 2,
    name: "Draft",
    exact: true,
  });
  await expect(draftsHeading).toBeVisible();
  const link = page.getByRole("link", { name: "Statistiche", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `/g/${groupId}/stats`);
  const headingBox = await draftsHeading.boundingBox();
  const linkBox = await link.boundingBox();
  expect(headingBox).not.toBeNull();
  expect(linkBox).not.toBeNull();
  expect(linkBox?.y ?? 0).toBeGreaterThan(headingBox?.y ?? 0);
  await link.click();
  await expect.poll(() => pathnameOf(page.url())).toBe(`/g/${groupId}/stats`);
}

// Every person of the group saves a deck of the cards of their pair of
// colours (DECK_PAIRS, by creation order), and the admin reports every
// match of the draft.
async function finishDraft(
  run: RunningDraft,
  people: readonly SeededUser[],
): Promise<void> {
  for (const [i, person] of people.entries()) {
    const pair = DECK_PAIRS[i];
    if (pair === undefined || pair === null) {
      continue;
    }
    const pool = await getPoolViaApi(person.page, run.draftId);
    const main = pool
      .filter(
        (card) =>
          card.colors.length > 0 &&
          card.colors.every((color) => pair.includes(color)),
      )
      .map((card) => card.cardIdx);
    await saveDeckViaApi(person.page, run.draftId, main);
  }
  const matches = await getMatchesViaApi(run.admin.page, run.draftId);
  // Round robin of 4 players.
  expect(matches).toHaveLength(RESULTS.length);
  for (const [i, match] of matches.entries()) {
    const result = RESULTS[i];
    if (result === undefined) {
      throw new Error(`no result for match ${i}`);
    }
    await reportResultViaApi(run.admin.page, match.id, result);
  }
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M8-T3 statistiche", () => {
  test("M8-T3-AC1: la pagina delle statistiche del gruppo si legge bene a 390×844", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);

    // Two done drafts in one group, with the same people.
    const first = await seedDoneDraft({
      page,
      openContext,
      prefix: PREFIX,
      ...CONFIG,
    });
    const group = groupOf(first);
    const people: SeededUser[] = [group.admin, ...group.members];
    expect(people).toHaveLength(CONFIG.players);
    const second = await seedDoneDraft({
      page,
      openContext,
      group,
      ...CONFIG,
    });
    expect(second.groupId).toBe(first.groupId);
    await finishDraft(first, people);
    await finishDraft(second, people);

    await openStats(page, group.groupId);
    for (const title of SECTION_TITLES) {
      await expect(
        page.getByRole("heading", { level: 2, name: title, exact: true }),
      ).toBeVisible();
    }
    await expect(page.getByText(LEGEND_TEXT, { exact: true })).toBeVisible();
    await expect(page.getByText(EMPTY_TEXT, { exact: true })).toHaveCount(0);

    const stats = await getStatsViaApi(page, group.groupId);

    // Giocatori: record, % game, drafts and deck colour chips.
    expect(stats.players).toHaveLength(CONFIG.players);
    const playersSection = sectionOf(page, "Giocatori");
    await expect(rowsOf(playersSection)).toHaveCount(stats.players.length);
    for (const player of stats.players) {
      const name = nameOfPlayer(player);
      const row = rowsOf(playersSection).filter({ hasText: name });
      await expect(row, name).toHaveCount(1);
      await expect(row.getByText(name, { exact: true })).toBeVisible();
      await expect(row).toContainText(record(player));
      await expect(row).toContainText(percentPattern(player.gameWinRate));
      await expect(row).toContainText(
        new RegExp(`(^|\\D)${player.drafts} draft`),
      );
      const chips = new Map<string, number>();
      for (const deck of player.decks) {
        chips.set(deck.colors, (chips.get(deck.colors) ?? 0) + 1);
      }
      for (const [colors, count] of chips) {
        await expect(
          row.getByText(colors, { exact: true }),
          `${name}: chip ${colors}`,
        ).toHaveCount(count);
        await expect(
          row.getByText(colors, { exact: true }).first(),
        ).toBeVisible();
      }
    }
    // The longest name: the admin's 32-character user name, no space.
    const admin = stats.players.find((p) => p.userId === group.admin.userId);
    expect(admin).toBeDefined();
    if (admin !== undefined) {
      await expect(
        playersSection.getByText(nameOfPlayer(admin), { exact: true }),
      ).toBeVisible();
    }

    // Colori dei mazzi: every combination.
    expect(stats.colors.length).toBeGreaterThan(0);
    const colorsSection = sectionOf(page, "Colori dei mazzi");
    await expect(rowsOf(colorsSection)).toHaveCount(stats.colors.length);
    for (const entry of stats.colors) {
      const row = rowsOf(colorsSection).filter({
        has: page.getByText(entry.colors, { exact: true }),
      });
      await expect(row, entry.colors).toHaveCount(1);
      await expect(row).toContainText(
        new RegExp(
          `(^|\\D)${entry.decks} ${entry.decks === 1 ? "mazzo" : "mazzi"}`,
        ),
      );
      await expect(row).toContainText(record(entry));
      await expect(row).toContainText(percentPattern(entry.winRate));
    }

    // Primi pick: top 10 by count, with the count.
    const firstPicksSection = sectionOf(page, "Primi pick");
    const firstPicksTop = [...stats.firstPicks]
      .sort((a, b) => b.count - a.count)
      .slice(0, TOP_FIRST_PICKS);
    expect(firstPicksTop.length).toBeGreaterThan(0);
    await expect(rowsOf(firstPicksSection)).toHaveCount(firstPicksTop.length);
    const firstPickRows = await rowTexts(firstPicksSection);
    const shownCounts: number[] = [];
    for (const text of firstPickRows) {
      const entry = entryOfRow(text, stats.firstPicks);
      expect(entry, `first pick row «${text}»`).toBeDefined();
      if (entry === undefined) {
        continue;
      }
      expect(
        hasNumber(text.replace(entry.name, " "), entry.count),
        `«${text}» shows ${entry.count}`,
      ).toBe(true);
      shownCounts.push(entry.count);
    }
    expect(shownCounts).toEqual([...shownCounts].sort((a, b) => b - a));
    expect(sortedNumbers(shownCounts)).toEqual(
      sortedNumbers(firstPicksTop.map((e) => e.count)),
    );

    // Posizione media di pick: top 20 of the cards with >= 2 picks.
    const pickOrderSection = sectionOf(page, "Posizione media di pick");
    const eligiblePicks = stats.pickOrder.filter((e) => e.picks >= MIN_PICKS);
    const pickOrderTop = [...eligiblePicks]
      .sort((a, b) => a.avgPick - b.avgPick)
      .slice(0, TOP_PICK_ORDER);
    expect(pickOrderTop.length).toBeGreaterThan(0);
    await expect(rowsOf(pickOrderSection)).toHaveCount(pickOrderTop.length);
    const pickOrderRows = await rowTexts(pickOrderSection);
    const shownAverages: number[] = [];
    for (const text of pickOrderRows) {
      const entry = entryOfRow(text, stats.pickOrder);
      expect(entry, `pick order row «${text}»`).toBeDefined();
      if (entry === undefined) {
        continue;
      }
      expect(
        entry.picks,
        `«${text}» has at least ${MIN_PICKS} picks`,
      ).toBeGreaterThanOrEqual(MIN_PICKS);
      const average = entry.avgPick.toFixed(1);
      const averagePattern = new RegExp(
        `(^|[^\\d])${escapeRegExp(average).replace("\\.", "[.,]")}([^\\d]|$)`,
      );
      expect(text, `«${text}» shows ${average}`).toMatch(averagePattern);
      const rest = text.replace(entry.name, " ").replace(averagePattern, " ");
      expect(
        hasNumber(rest, entry.picks),
        `«${text}» shows ${entry.picks}`,
      ).toBe(true);
      shownAverages.push(entry.avgPick);
    }
    expect(shownAverages).toEqual(sortedNumbers(shownAverages));
    expect(sortedNumbers(shownAverages)).toEqual(
      sortedNumbers(pickOrderTop.map((e) => e.avgPick)),
    );

    // Carte nel main: top 20 by win rate of the cards with >= 3 matches.
    const mainSection = sectionOf(page, "Carte nel main");
    const eligibleMain = stats.mainCards.filter(
      (e) => matchesOf(e) >= MIN_MATCHES,
    );
    const mainTop = [...eligibleMain]
      .sort((a, b) => (b.winRate ?? -1) - (a.winRate ?? -1))
      .slice(0, TOP_MAIN_CARDS);
    expect(mainTop.length).toBeGreaterThan(0);
    await expect(rowsOf(mainSection)).toHaveCount(mainTop.length);
    const mainRows = await rowTexts(mainSection);
    const shownRates: number[] = [];
    for (const text of mainRows) {
      const entry = entryOfRow(text, stats.mainCards);
      expect(entry, `main card row «${text}»`).toBeDefined();
      if (entry === undefined) {
        continue;
      }
      expect(
        matchesOf(entry),
        `«${text}» has at least ${MIN_MATCHES} matches`,
      ).toBeGreaterThanOrEqual(MIN_MATCHES);
      const pattern = percentPattern(entry.winRate);
      expect(text, `«${text}» shows ${percent(entry.winRate)}`).toMatch(
        pattern,
      );
      const rest = text.replace(entry.name, " ").replace(pattern, " ");
      expect(
        hasNumber(rest, matchesOf(entry)),
        `«${text}» shows ${matchesOf(entry)} matches`,
      ).toBe(true);
      shownRates.push(Math.round((entry.winRate ?? 0) * 100));
    }
    expect(shownRates).toEqual([...shownRates].sort((a, b) => b - a));
    expect(sortedNumbers(shownRates)).toEqual(
      sortedNumbers(mainTop.map((e) => Math.round((e.winRate ?? 0) * 100))),
    );

    // Readable at 390×844: no horizontal scroll, no clipped text.
    await expectFitsPhoneWidth(page);
    expect(await clippedTexts(page)).toEqual([]);
    await page.screenshot({
      path: "test-results/m8-t3-stats-top.png",
    });
    await page.screenshot({
      path: "test-results/m8-t3-stats-full.png",
      fullPage: true,
    });
  });

  test("M8-T3-AC1: un gruppo senza draft conclusi mostra «Nessun draft concluso.»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("m8t3_empty"));
    const response = await page.request.post("/api/groups", {
      data: { name: `Gruppo ${crypto.randomUUID().slice(0, 8)}` },
    });
    expect(response.status(), `POST group: ${await response.text()}`).toBe(201);
    const { id: groupId } = (await response.json()) as { id: string };

    await openStats(page, groupId);
    await expect(page.getByText(EMPTY_TEXT, { exact: true })).toBeVisible();
    await expectFitsPhoneWidth(page);
    expect(await clippedTexts(page)).toEqual([]);
    await page.screenshot({
      path: "test-results/m8-t3-stats-empty.png",
      fullPage: true,
    });
  });
});
