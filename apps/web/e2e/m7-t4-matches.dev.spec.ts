import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getMatchesViaApi,
  getPlayersViaApi,
  getStandingsViaApi,
  reportResultViaApi,
  returnToForeground,
  seedDoneDraft,
  test,
  type MatchResultInput,
  type MatchView,
  type RunningDraft,
  type SeededPlayer,
  type StandingView,
} from "./fixtures";

// Acceptance tests for M7-T4, Playwright project "dev": the matches and
// standings screen on a phone (requirements: Partite e risultati,
// Classifica; design: Mazzi, partite e classifica, API dell'app; A-002,
// A-003, A-025, D-041, D-043). The drafts are seeded and played to the end
// through the API (fixtures.ts, seedDoneDraft with 3 players, the admin
// among them: 3 matches, one per round, one player rests each round).
//
// UI contract (texts in Italian):
// - finished table /d/<id>: every member sees the link «Partite e
//   classifica» (/d/<id>/matches);
// - page /d/<id>/matches: heading «Partite e classifica»; regions (a
//   <section> with a heading) «Partite», grouped under the headings
//   «Turno N» (N = the round of GET /matches), then «Classifica» (D-092,
//   M10-T34: one list, each match once; in own matches the viewer's name is
//   «Tu»);
// - a match is a row [data-testid="match"] with data-match-id and
//   data-status (pending | reported | not_played); its text has
//   «<home name> – <away name>» (display name, else username) and the
//   status: «da giocare», «<home>–<away>» games (en dash, plus «· 1 patta» /
//   «· N patte» with draws) or «non giocata»; «modificato dall'admin» when
//   the admin edited the result;
// - «Inserisci risultato» on the user's own pending matches; «Modifica» for
//   the draft admin on every match; a player who is not the admin never
//   sees «Modifica». Both open an inline form with three steppers
//   (role="group" named «Game vinte da <home name>», «Game vinte da <away
//   name>», «Game patte»; buttons «Meno» and «Più»; the value in an
//   <output>), the button «Salva», enabled only for a valid result (A-025:
//   each side 0–2, not both 2, total 1–3 games with the draws), and the
//   button «Non giocata»;
// - standings: <table aria-label="Classifica"> with the columns «#»,
//   «Giocatore», «Punti», «V-P-S», «% game» (Math.round(rate × 100) + "%",
//   or «—» with no games), rows in the order of GET /standings;
// - the page refreshes every 30 s and on the return to the foreground
//   (D-041, D-043): the tests use returnToForeground, never a 30 s wait.

const PHONE_WIDTH = 390;
// Seeding a 3-player draft and driving several phones takes a while.
const TEST_TIMEOUT_MS = 120_000;
// Upper bound of the clicks on one stepper (values 0..3).
const MAX_STEPPER_CLICKS = 6;

const DONE_TEXT = /^Il draft è finito!$/;
const PAGE_TITLE = "Partite e classifica";
// One list since D-092 (M10-T34).
const MY_MATCHES = "Partite";
const ALL_MATCHES = "Partite";
const YOU = "Tu";
const STANDINGS = "Classifica";
const REPORT_BUTTON = "Inserisci risultato";
const EDIT_BUTTON = "Modifica";
const EDITED_TEXT = /modificato dall['’]admin/;
const STANDINGS_HEADER = ["#", "Giocatore", "Punti", "V-P-S", "% game"];

type Names = ReadonlyMap<string, string>;

// ---- Helpers ----------------------------------------------------------------

function pathnameOf(url: string): string {
  return new URL(url).pathname;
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

function nonAdminPlayers(run: RunningDraft): [SeededPlayer, SeededPlayer] {
  const others = run.players.filter((p) => p.userId !== run.admin.userId);
  const [first, second] = others;
  if (others.length !== 2 || first === undefined || second === undefined) {
    throw new Error("expected two players besides the admin");
  }
  return [first, second];
}

// The name the app shows for each player: display name, else username.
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

function matchBetween(
  matches: readonly MatchView[],
  a: string,
  b: string,
): MatchView {
  const match = matches.find((m) => involves(m, a) && involves(m, b));
  if (match === undefined) {
    throw new Error(`no match between ${a} and ${b}`);
  }
  return match;
}

function matchById(matches: readonly MatchView[], id: string): MatchView {
  const match = matches.find((m) => m.id === id);
  if (match === undefined) {
    throw new Error(`no match ${id}`);
  }
  return match;
}

// The pair as the viewer reads it: their own name is «Tu» (D-092).
function pairText(names: Names, match: MatchView, viewerId?: string): string {
  const side = (userId: string): string =>
    userId === viewerId ? YOU : nameOf(names, userId);
  return `${side(match.homeUserId)} – ${side(match.awayUserId)}`;
}

// From the finished table to the matches page, through the link.
async function openMatchesPage(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(page.getByText(DONE_TEXT)).toBeVisible();
  const link = page.getByRole("link", { name: PAGE_TITLE, exact: true });
  await expect(link).toBeVisible();
  await link.click();
  await expect.poll(() => pathnameOf(page.url())).toBe(`/d/${draftId}/matches`);
  await expect(
    page.getByRole("heading", { name: PAGE_TITLE, exact: true }),
  ).toBeVisible();
}

const region = (page: Page, name: string): Locator =>
  page.getByRole("region", { name, exact: true });

const matchRows = (scope: Locator): Locator => scope.getByTestId("match");

const matchRow = (scope: Locator, matchId: string): Locator =>
  scope.locator(`[data-testid="match"][data-match-id="${matchId}"]`);

const button = (scope: Page | Locator, name: string): Locator =>
  scope.getByRole("button", { name, exact: true });

type Steppers = { home: Locator; away: Locator; draw: Locator };

function resultSteppers(page: Page, names: Names, match: MatchView): Steppers {
  const group = (name: string): Locator =>
    page.getByRole("group", { name, exact: true });
  return {
    home: group(`Game vinte da ${nameOf(names, match.homeUserId)}`),
    away: group(`Game vinte da ${nameOf(names, match.awayUserId)}`),
    draw: group("Game patte"),
  };
}

const stepperValue = (stepper: Locator): Locator => stepper.locator("output");

// Clicks «Più» or «Meno» until the stepper shows the target value.
async function setStepper(stepper: Locator, target: number): Promise<void> {
  const output = stepperValue(stepper);
  await expect(output).toBeVisible();
  for (let click = 0; ; click += 1) {
    const current = Number((await output.textContent())?.trim());
    expect(Number.isInteger(current), "stepper value").toBe(true);
    if (current === target) {
      return;
    }
    if (click >= MAX_STEPPER_CLICKS) {
      throw new Error(`the stepper did not reach ${target}`);
    }
    const up = current < target;
    await button(stepper, up ? "Più" : "Meno").click();
    await expect(output).toHaveText(String(up ? current + 1 : current - 1));
  }
}

async function setResult(
  steppers: Steppers,
  result: MatchResultInput,
): Promise<void> {
  await setStepper(steppers.home, result.gamesHome);
  await setStepper(steppers.away, result.gamesAway);
  await setStepper(steppers.draw, result.gamesDraw);
}

// The headings «Turno N» and the match rows of a region, in DOM order: each
// match id with the round of the last «Turno N» heading before it.
async function shownRounds(scope: Locator): Promise<Map<string, number>> {
  const items = scope.locator(
    'h1, h2, h3, h4, h5, h6, [role="heading"], [data-testid="match"]',
  );
  const rounds = new Map<string, number>();
  let round: number | null = null;
  const count = await items.count();
  for (let i = 0; i < count; i += 1) {
    const item = items.nth(i);
    const matchId = await item.getAttribute("data-match-id");
    if ((await item.getAttribute("data-testid")) === "match" && matchId) {
      if (round === null) {
        throw new Error(`match ${matchId} before any «Turno N» heading`);
      }
      rounds.set(matchId, round);
      continue;
    }
    const heading = /^Turno (\d+)$/.exec(
      ((await item.textContent()) ?? "").trim(),
    );
    if (heading?.[1] !== undefined) {
      round = Number(heading[1]);
    }
  }
  return rounds;
}

// ---- Standings ----------------------------------------------------------------

const standingsTable = (page: Page): Locator =>
  region(page, STANDINGS).getByRole("table", { name: STANDINGS, exact: true });

// The cell texts of every row of the standings, the header row first.
async function shownStandings(page: Page): Promise<string[][]> {
  const rows = standingsTable(page).locator("tr");
  const count = await rows.count();
  const table: string[][] = [];
  for (let i = 0; i < count; i += 1) {
    const cells = await rows
      .nth(i)
      .locator(":scope > th, :scope > td")
      .allTextContents();
    table.push(cells.map((text) => text.trim()));
  }
  return table;
}

function rateText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function standingCells(names: Names, row: StandingView): string[] {
  return [
    String(row.rank),
    nameOf(names, row.userId),
    String(row.points),
    `${row.matchesWon}-${row.matchesDrawn}-${row.matchesLost}`,
    rateText(row.gameWinRate),
  ];
}

// The table shows the rows of GET /standings, in order.
async function expectStandingsLikeApi(
  page: Page,
  draftId: string,
  names: Names,
): Promise<StandingView[]> {
  const standings = await getStandingsViaApi(page, draftId);
  await expect
    .poll(() => shownStandings(page))
    .toEqual([
      STANDINGS_HEADER,
      ...standings.map((row) => standingCells(names, row)),
    ]);
  return standings;
}

// The shown row of a player, without the rank: name, points, V-P-S, % game.
async function shownStandingOf(page: Page, name: string): Promise<string[]> {
  const row = (await shownStandings(page))
    .slice(1)
    .find((cells) => cells[1] === name);
  if (row === undefined) {
    throw new Error(`no standings row for ${name}`);
  }
  return row.slice(1);
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M7-T4 matches", () => {
  test("M7-T4-AC1: each player sees their matches and reports a result from the phone", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m7t4a",
    });
    const [reporter, opponent] = nonAdminPlayers(run);
    const names = await playerNames(run);

    const matches = await getMatchesViaApi(reporter.page, run.draftId);
    expect(matches).toHaveLength(3);
    const mine = matches.filter((m) => involves(m, reporter.userId));
    expect(mine).toHaveLength(2);
    const target = matchBetween(matches, reporter.userId, opponent.userId);
    expect(target.status).toBe("pending");
    const otherOfMine = mine.find((m) => m.id !== target.id);
    if (otherOfMine === undefined) {
      throw new Error("the reporter has a single match");
    }

    // The opponent has the page open before the result.
    const op = opponent.page;
    await openMatchesPage(op, run.draftId);
    const opponentRow = matchRow(region(op, MY_MATCHES), target.id);
    await expect(opponentRow).toHaveAttribute("data-status", "pending");
    await expect(button(opponentRow, REPORT_BUTTON)).toBeVisible();

    // The reporter sees their 2 matches, all pending.
    const rp = reporter.page;
    await openMatchesPage(rp, run.draftId);
    const myRegion = region(rp, MY_MATCHES);
    await expect(myRegion).toBeVisible();
    await expect(matchRows(myRegion)).toHaveCount(matches.length);
    for (const match of mine) {
      const row = matchRow(myRegion, match.id);
      await expect(row).toHaveAttribute("data-status", "pending");
      await expect(row).toContainText(pairText(names, match, reporter.userId));
      await expect(row).toContainText("da giocare");
      await expect(button(row, REPORT_BUTTON)).toBeVisible();
    }

    // Every match of the draft, under the heading of its round.
    const allRegion = region(rp, ALL_MATCHES);
    await expect(allRegion).toBeVisible();
    await expect(matchRows(allRegion)).toHaveCount(matches.length);
    expect(await shownRounds(allRegion)).toEqual(
      new Map(matches.map((m) => [m.id, m.round] as const)),
    );
    for (const match of matches) {
      await expect(matchRow(allRegion, match.id)).toContainText(
        pairText(names, match, reporter.userId),
      );
    }
    // Only the admin edits results.
    await expect(button(rp, EDIT_BUTTON)).toHaveCount(0);

    // The result form: «Salva» only for a valid result (A-025).
    const row = matchRow(myRegion, target.id);
    await button(row, REPORT_BUTTON).click();
    const steppers = resultSteppers(rp, names, target);
    const save = button(rp, "Salva");
    await expect(stepperValue(steppers.home)).toHaveText("0");
    await expect(stepperValue(steppers.away)).toHaveText("0");
    await expect(stepperValue(steppers.draw)).toHaveText("0");
    await expect(button(rp, "Non giocata")).toBeVisible();
    await expect(save).toBeDisabled();

    await setResult(steppers, { gamesHome: 2, gamesAway: 2, gamesDraw: 0 });
    await expect(save).toBeDisabled();

    await setResult(steppers, { gamesHome: 2, gamesAway: 1, gamesDraw: 0 });
    await expect(save).toBeEnabled();

    await expectFitsPhoneWidth(rp);
    await rp.screenshot({
      path: "test-results/m7-t4-matches-form.png",
      fullPage: true,
    });

    await save.click();
    await expect(row).toHaveAttribute("data-status", "reported");
    await expect(row).toContainText("2–1");
    await expect(row).not.toContainText("da giocare");
    await expect(button(row, REPORT_BUTTON)).toHaveCount(0);
    await expect(steppers.home).toHaveCount(0);
    // The other match is still to play.
    const otherRow = matchRow(myRegion, otherOfMine.id);
    await expect(otherRow).toHaveAttribute("data-status", "pending");
    await expect(button(otherRow, REPORT_BUTTON)).toBeVisible();

    // The opponent's page refreshes on the return to the foreground.
    await returnToForeground(op);
    await expect(opponentRow).toHaveAttribute("data-status", "reported");
    await expect(opponentRow).toContainText("2–1");
    await expect(button(opponentRow, REPORT_BUTTON)).toHaveCount(0);

    expect(
      matchById(await getMatchesViaApi(op, run.draftId), target.id),
    ).toMatchObject({
      status: "reported",
      gamesHome: 2,
      gamesAway: 1,
      gamesDraw: 0,
      reportedBy: reporter.userId,
      editedByAdminAt: null,
    });
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M7-T4 standings", () => {
  test("M7-T4-AC2: the standings update after a result", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m7t4b",
    });
    const [reporter, opponent] = nonAdminPlayers(run);
    const names = await playerNames(run);
    const target = matchBetween(
      await getMatchesViaApi(reporter.page, run.draftId),
      reporter.userId,
      opponent.userId,
    );
    const winnerName = nameOf(names, target.homeUserId);
    const loserName = nameOf(names, target.awayUserId);
    const restName = nameOf(names, run.admin.userId);

    // At the start every player has 0 points and no games.
    const before = await getStandingsViaApi(reporter.page, run.draftId);
    expect(before).toHaveLength(3);
    for (const row of before) {
      expect(row).toMatchObject({ points: 0, gamesPlayed: 0 });
    }

    // Another member (the admin) has the page open before the result.
    const ap = run.admin.page;
    await openMatchesPage(ap, run.draftId);
    await expectStandingsLikeApi(ap, run.draftId, names);

    const rp = reporter.page;
    await openMatchesPage(rp, run.draftId);
    await expect(standingsTable(rp)).toBeVisible();
    await expectStandingsLikeApi(rp, run.draftId, names);
    for (const name of [winnerName, loserName, restName]) {
      expect(await shownStandingOf(rp, name)).toEqual([
        name,
        "0",
        "0-0-0",
        "—",
      ]);
    }

    // The reporter enters 2–0 for the home player.
    const row = matchRow(region(rp, MY_MATCHES), target.id);
    await button(row, REPORT_BUTTON).click();
    await setResult(resultSteppers(rp, names, target), {
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
    });
    await button(rp, "Salva").click();
    await expect(row).toHaveAttribute("data-status", "reported");
    await expect(row).toContainText("2–0");

    // The winner is first with 3 points; the page updates without a reload.
    const winnerCells = ["1", winnerName, "3", "1-0-0", "100%"];
    await expect
      .poll(async () => (await shownStandings(rp))[1])
      .toEqual(winnerCells);
    expect(await shownStandingOf(rp, loserName)).toEqual([
      loserName,
      "0",
      "0-0-1",
      "0%",
    ]);
    expect(await shownStandingOf(rp, restName)).toEqual([
      restName,
      "0",
      "0-0-0",
      "—",
    ]);
    const after = await expectStandingsLikeApi(rp, run.draftId, names);
    expect(after[0]).toMatchObject({
      rank: 1,
      userId: target.homeUserId,
      points: 3,
      matchesWon: 1,
      gamesWon: 2,
      gamesPlayed: 2,
      gameWinRate: 1,
    });

    await expectFitsPhoneWidth(rp);
    await standingsTable(rp).scrollIntoViewIfNeeded();
    await rp.screenshot({
      path: "test-results/m7-t4-standings.png",
      fullPage: true,
    });

    // The other member sees the new standings on the return to the
    // foreground.
    await returnToForeground(ap);
    await expect
      .poll(async () => (await shownStandings(ap))[1])
      .toEqual(winnerCells);
    await expectStandingsLikeApi(ap, run.draftId, names);
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M7-T4 admin edit", () => {
  test("M7-T4-AC3: the admin edits a result", async ({ page, openContext }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      players: 3,
      prefix: "m7t4c",
    });
    const [reporter, opponent] = nonAdminPlayers(run);
    const names = await playerNames(run);
    const matches = await getMatchesViaApi(reporter.page, run.draftId);
    const target = matchBetween(matches, reporter.userId, opponent.userId);
    const homeName = nameOf(names, target.homeUserId);
    const awayName = nameOf(names, target.awayUserId);

    // A player reported 2–1 for the home player.
    await reportResultViaApi(reporter.page, target.id, {
      gamesHome: 2,
      gamesAway: 1,
      gamesDraw: 0,
    });

    const ap = run.admin.page;
    await openMatchesPage(ap, run.draftId);
    const allRegion = region(ap, ALL_MATCHES);
    await expect(matchRows(allRegion)).toHaveCount(matches.length);
    // «Modifica» on every match.
    for (const match of matches) {
      await expect(
        button(matchRow(allRegion, match.id), EDIT_BUTTON),
      ).toBeVisible();
    }
    const row = matchRow(allRegion, target.id);
    await expect(row).toHaveAttribute("data-status", "reported");
    await expect(row).toContainText(pairText(names, target));
    await expect(row).toContainText("2–1");
    await expect(row).not.toContainText(EDITED_TEXT);

    // Standings before the edit: 2–1 for the home player.
    await expectStandingsLikeApi(ap, run.draftId, names);
    expect(await shownStandingOf(ap, homeName)).toEqual([
      homeName,
      "3",
      "1-0-0",
      "67%",
    ]);
    expect(await shownStandingOf(ap, awayName)).toEqual([
      awayName,
      "0",
      "0-0-1",
      "33%",
    ]);

    // The admin changes the result to 0–2.
    await button(row, EDIT_BUTTON).click();
    const steppers = resultSteppers(ap, names, target);
    await setResult(steppers, { gamesHome: 0, gamesAway: 2, gamesDraw: 0 });
    const save = button(ap, "Salva");
    await expect(save).toBeEnabled();
    await save.click();

    await expect(row).toContainText("0–2");
    await expect(row).toContainText(EDITED_TEXT);
    await expect(row).toHaveAttribute("data-status", "reported");
    await expect(steppers.home).toHaveCount(0);

    // The standings follow the new result.
    await expect
      .poll(async () => (await shownStandings(ap))[1])
      .toEqual(["1", awayName, "3", "1-0-0", "100%"]);
    expect(await shownStandingOf(ap, homeName)).toEqual([
      homeName,
      "0",
      "0-0-1",
      "0%",
    ]);
    await expectStandingsLikeApi(ap, run.draftId, names);

    const edited = matchById(
      await getMatchesViaApi(ap, run.draftId),
      target.id,
    );
    expect(edited).toMatchObject({
      status: "reported",
      gamesHome: 0,
      gamesAway: 2,
      gamesDraw: 0,
    });
    expect(edited.editedByAdminAt).not.toBeNull();
  });
});
