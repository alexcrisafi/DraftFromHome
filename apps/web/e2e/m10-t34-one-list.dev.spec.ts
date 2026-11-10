import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getMatchesViaApi,
  getPlayersViaApi,
  reportResultViaApi,
  seedDoneDraft,
  test,
  type MatchView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T34 (D-092, changes the M7-T4 page), Playwright
// project "dev", 390×844: «Partite» is a single list.
//
// UI contract (texts in Italian):
// - /d/<id>/matches: h1 «Partite e classifica»; then the region (a
//   <section> named by its heading) «Partite» with every match once, under
//   the headings «Turno N» in ascending order; then the region «Classifica»
//   with the standings table. No «Le tue partite», no «Tutte le partite»,
//   no sentence on the scoring («3 punti per la vittoria…»);
// - a match is [data-testid="match"] with data-match-id and data-status;
//   in the viewer's own matches the viewer's side reads «Tu», in its own
//   element, bold (computed font-weight >= 700); the opponent keeps the
//   display name. Other matches show both names and no «Tu»;
// - «Inserisci risultato» on the viewer's own pending matches only;
//   «Modifica» for the draft admin on every match, never for a player.
//
// Draft: seedDoneDraft with 3 players, the admin among them: 3 matches, one
// per round, each player in 2 of them.

const PHONE_WIDTH = 390;
const MIN_TOUCH_PX = 44;
const TEST_TIMEOUT_MS = 120_000;

const PAGE_TITLE = "Partite e classifica";
const MATCHES = "Partite";
const STANDINGS = "Classifica";
const OLD_HEADINGS = ["Le tue partite", "Tutte le partite"];
const YOU = "Tu";
const REPORT_BUTTON = "Inserisci risultato";
const EDIT_BUTTON = "Modifica";
const SCORING_SENTENCE = /punti per la vittoria|3 punti/i;
const BOLD_WEIGHT = 700;

type Names = ReadonlyMap<string, string>;

// ---- Helpers ----------------------------------------------------------------

function nonAdminPlayers(run: RunningDraft): [SeededPlayer, SeededPlayer] {
  const others = run.players.filter((p) => p.userId !== run.admin.userId);
  const [first, second] = others;
  if (others.length !== 2 || first === undefined || second === undefined) {
    throw new Error("expected two players besides the admin");
  }
  return [first, second];
}

async function playerNames(run: RunningDraft): Promise<Names> {
  const players = await getPlayersViaApi(run.admin.page, run.draftId);
  return new Map(
    players.map((p) => [p.userId, p.displayName ?? p.username] as const),
  );
}

function nameOf(names: Names, userId: string): string {
  const name = names.get(userId);
  if (name === undefined) {
    throw new Error(`no player ${userId}`);
  }
  return name;
}

function involves(match: MatchView, userId: string): boolean {
  return match.homeUserId === userId || match.awayUserId === userId;
}

function opponentOf(match: MatchView, userId: string): string {
  return match.homeUserId === userId ? match.awayUserId : match.homeUserId;
}

async function openMatches(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}/matches`);
  await expect(
    page.getByRole("heading", { name: PAGE_TITLE, exact: true }),
  ).toBeVisible();
}

const region = (page: Page, name: string): Locator =>
  page.getByRole("region", { name, exact: true });

const matchRow = (scope: Page | Locator, matchId: string): Locator =>
  scope.locator(`[data-testid="match"][data-match-id="${matchId}"]`);

const button = (scope: Page | Locator, name: string): Locator =>
  scope.getByRole("button", { name, exact: true });

const youIn = (row: Locator): Locator => row.getByText(YOU, { exact: true });

// Match id -> round of the last «Turno N» heading before it, in DOM order.
async function shownRounds(scope: Locator): Promise<Map<string, number>> {
  const items = scope.locator(
    'h1, h2, h3, h4, h5, h6, [role="heading"], [data-testid="match"]',
  );
  const rounds = new Map<string, number>();
  const headingOrder: number[] = [];
  let round: number | null = null;
  const count = await items.count();
  for (let i = 0; i < count; i += 1) {
    const item = items.nth(i);
    const matchId = await item.getAttribute("data-match-id");
    if ((await item.getAttribute("data-testid")) === "match" && matchId) {
      if (round === null) {
        throw new Error(`match ${matchId} before any «Turno N» heading`);
      }
      if (rounds.has(matchId)) {
        throw new Error(`match ${matchId} shown twice`);
      }
      rounds.set(matchId, round);
      continue;
    }
    const heading = /^Turno (\d+)$/.exec(
      ((await item.textContent()) ?? "").trim(),
    );
    if (heading?.[1] !== undefined) {
      round = Number(heading[1]);
      headingOrder.push(round);
    }
  }
  expect(headingOrder, "«Turno N» headings ascending").toEqual(
    [...headingOrder].sort((a, b) => a - b),
  );
  return rounds;
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

// Every visible button of the page is at least 44 px tall.
async function expectTallButtons(page: Page): Promise<void> {
  const buttons = page.getByRole("button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const item = buttons.nth(i);
    if (!(await item.isVisible())) {
      continue;
    }
    const box = await item.boundingBox();
    const label = (await item.textContent())?.trim() ?? "";
    expect(box, `button «${label}»`).not.toBeNull();
    expect(
      box?.height ?? 0,
      `height of the button «${label}»`,
    ).toBeGreaterThanOrEqual(MIN_TOUCH_PX - 0.5);
  }
}

// The e2e tsconfig has no DOM lib: the window as the page sees it.
type PageWindow = {
  getComputedStyle(element: unknown): { fontWeight: string };
};

async function fontWeight(locator: Locator): Promise<number> {
  return locator.evaluate((element) =>
    Number(
      (globalThis as unknown as PageWindow).getComputedStyle(element)
        .fontWeight,
    ),
  );
}

// One list, by round, each match once; no old headings.
async function expectOneList(
  page: Page,
  matches: readonly MatchView[],
): Promise<void> {
  for (const heading of OLD_HEADINGS) {
    await expect(page.getByText(heading, { exact: true })).toHaveCount(0);
    await expect(region(page, heading)).toHaveCount(0);
  }
  const list = region(page, MATCHES);
  await expect(list).toBeVisible();
  await expect(
    list.getByRole("heading", { name: MATCHES, exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("match")).toHaveCount(matches.length);
  for (const match of matches) {
    await expect(matchRow(page, match.id)).toHaveCount(1);
  }
  expect(await shownRounds(list)).toEqual(
    new Map(matches.map((m) => [m.id, m.round] as const)),
  );
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T34 one list", () => {
  test("M10-T34-AC1: one list «Partite» by round, each match once, no «Le tue partite» or «Tutte le partite»", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m10t34a",
    });
    const [player] = nonAdminPlayers(run);
    const matches = await getMatchesViaApi(player.page, run.draftId);
    expect(matches).toHaveLength(3);
    expect(new Set(matches.map((m) => m.round)).size).toBe(3);

    // A player and the admin see the same single list.
    for (const viewer of [player.page, run.admin.page]) {
      await openMatches(viewer, run.draftId);
      await expectOneList(viewer, matches);
    }
  });

  // ---- AC2 ------------------------------------------------------------------

  test("M10-T34-AC2: «Tu» in bold in own matches; report and edit buttons only where permitted", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m10t34b",
    });
    const [player, other] = nonAdminPlayers(run);
    const names = await playerNames(run);
    const matches = await getMatchesViaApi(player.page, run.draftId);
    const own = matches.filter((m) => involves(m, player.userId));
    const notOwn = matches.filter((m) => !involves(m, player.userId));
    expect(own).toHaveLength(2);
    expect(notOwn).toHaveLength(1);

    // One own match already has a result: no «Inserisci risultato» there.
    const reported = own.find((m) => involves(m, other.userId));
    if (reported === undefined) {
      throw new Error("no match between the two non-admin players");
    }
    await reportResultViaApi(other.page, reported.id, {
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
    });

    // The player.
    const pp = player.page;
    await openMatches(pp, run.draftId);
    for (const match of own) {
      const row = matchRow(pp, match.id);
      const you = youIn(row);
      await expect(you).toHaveCount(1);
      await expect(you).toBeVisible();
      expect(await fontWeight(you), "«Tu» is bold").toBeGreaterThanOrEqual(
        BOLD_WEIGHT,
      );
      await expect(row).not.toContainText(nameOf(names, player.userId));
      await expect(row).toContainText(
        nameOf(names, opponentOf(match, player.userId)),
      );
      await expect(button(row, EDIT_BUTTON)).toHaveCount(0);
      await expect(button(row, REPORT_BUTTON)).toHaveCount(
        match.id === reported.id ? 0 : 1,
      );
    }
    for (const match of notOwn) {
      const row = matchRow(pp, match.id);
      await expect(youIn(row)).toHaveCount(0);
      await expect(row).toContainText(nameOf(names, match.homeUserId));
      await expect(row).toContainText(nameOf(names, match.awayUserId));
      await expect(button(row, REPORT_BUTTON)).toHaveCount(0);
      await expect(button(row, EDIT_BUTTON)).toHaveCount(0);
    }
    await expect(button(pp, EDIT_BUTTON)).toHaveCount(0);
    await expect(button(pp, REPORT_BUTTON)).toHaveCount(1);

    // The admin: «Modifica» on every match, «Tu» only in their own.
    const ap = run.admin.page;
    await openMatches(ap, run.draftId);
    for (const match of matches) {
      const row = matchRow(ap, match.id);
      const mine = involves(match, run.admin.userId);
      await expect(button(row, EDIT_BUTTON)).toHaveCount(1);
      await expect(youIn(row)).toHaveCount(mine ? 1 : 0);
      await expect(button(row, REPORT_BUTTON)).toHaveCount(
        mine && match.status === "pending" ? 1 : 0,
      );
      if (mine) {
        expect(await fontWeight(youIn(row))).toBeGreaterThanOrEqual(
          BOLD_WEIGHT,
        );
        await expect(row).not.toContainText(nameOf(names, run.admin.userId));
      } else {
        await expect(row).toContainText(nameOf(names, match.homeUserId));
        await expect(row).toContainText(nameOf(names, match.awayUserId));
      }
    }
  });

  // ---- AC3 ------------------------------------------------------------------

  test("M10-T34-AC3: «Classifica» comes after the list, no scoring sentence", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m10t34c",
    });
    const [player] = nonAdminPlayers(run);
    const pp = player.page;
    await openMatches(pp, run.draftId);

    const list = region(pp, MATCHES);
    const standings = region(pp, STANDINGS);
    await expect(list).toBeVisible();
    await expect(standings).toBeVisible();
    await expect(
      standings.getByRole("table", { name: STANDINGS, exact: true }),
    ).toBeVisible();

    // DOM order: the standings follow the list.
    const inOrder = await pp
      .locator('[data-testid="match"], table[aria-label="Classifica"]')
      .evaluateAll((items) =>
        items.map((item) =>
          (item as { tagName: string }).tagName === "TABLE" ? "table" : "match",
        ),
      );
    expect(inOrder.at(-1), "«Classifica» after every match").toBe("table");
    expect(inOrder.filter((kind) => kind === "table")).toHaveLength(1);

    // On screen: the standings start below the end of the last match.
    const lastMatch = list.getByTestId("match").last();
    const lastBox = await lastMatch.boundingBox();
    const standingsBox = await standings.boundingBox();
    expect(lastBox).not.toBeNull();
    expect(standingsBox).not.toBeNull();
    expect(standingsBox?.y ?? 0).toBeGreaterThanOrEqual(
      (lastBox?.y ?? 0) + (lastBox?.height ?? 0),
    );

    await expect(pp.getByText(SCORING_SENTENCE)).toHaveCount(0);
  });

  // ---- AC4 ------------------------------------------------------------------

  test("M10-T34-AC4: at 390×844 no horizontal scroll, buttons at least 44 px tall", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m10t34d",
    });
    const [player] = nonAdminPlayers(run);
    const matches = await getMatchesViaApi(player.page, run.draftId);

    for (const viewer of [player.page, run.admin.page]) {
      expect(viewer.viewportSize()).toEqual({ width: 390, height: 844 });
      await openMatches(viewer, run.draftId);
      await expect(viewer.getByTestId("match").first()).toBeVisible();
      await expectFitsPhoneWidth(viewer);
      await expectTallButtons(viewer);
    }

    // With the result form open as well.
    const pp = player.page;
    const pending = matches.find(
      (m) => involves(m, player.userId) && m.status === "pending",
    );
    if (pending === undefined) {
      throw new Error("the player has no pending match");
    }
    await button(matchRow(pp, pending.id).first(), REPORT_BUTTON).click();
    await expect(button(pp, "Salva")).toBeVisible();
    await expectFitsPhoneWidth(pp);
    await expectTallButtons(pp);
    await pp.screenshot({
      path: "test-results/m10-t34-one-list.png",
      fullPage: true,
    });
  });
});
