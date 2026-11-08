import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { poolText } from "../../../packages/shared/src/pool-text.ts";
import {
  expect,
  getPoolViaApi,
  seedDoneDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M6-T4 (T4a: AC1, AC3), Playwright project "dev": the
// end-of-draft screens for the pool and the admin's lists (requirements:
// Fine del draft; design: API dell'app; A-006, A-023, A-024, D-041, D-042).
// The drafts are seeded and played to the end through the API (fixtures.ts,
// seedDoneDraft: 2 players, 1 pack of 5 cards, pick 1).
//
// UI contract (texts in Italian):
// - finished table /d/<id>: a player sees the links «Le tue carte»
//   (/d/<id>/pool) and «Costruisci il mazzo» (/d/<id>/deck); the draft admin
//   sees the link «Liste di tutti» (/d/<id>/pools); a player who is not the
//   admin does not;
// - pool /d/<id>/pool: one <section> per non-empty colour group, a region
//   whose accessible name is the group heading, exactly «Bianco», «Blu»,
//   «Nero», «Rosso», «Verde», «Multicolore», «Incolore», «Terre», in this
//   order (A-023). Group of a card: «Terre» if the type of the front face
//   (typeLine before " // ") contains "Land"; else its only colour; else
//   «Multicolore» with more than one colour; else «Incolore». Inside a group:
//   cmc ascending (null = 0), then name (code-unit order). Each card is a row
//   [data-testid="pool-card"] with its name in [data-testid="card-name"].
//   A button «Copia lista» copies the list as text, in the order of the
//   screen: one line `1 <name>` per card (A-006, A-024);
// - lists /d/<id>/pools (admin): one <section> per player, a region whose
//   accessible name is the player's name (display name, else username),
//   with the player's cards as [data-testid="card-name"]. A button «Scarica
//   liste» downloads a .txt file built by the browser (D-042): for each
//   player in seat order `// <name>`, the lines `1 <name>` in pick order,
//   then an empty line.
// Card images are not required on these screens; if shown, they come from
// cards.scryfall.io and the local image of routeCardImages.

const BASE_URL = "http://localhost:5173";
const PHONE_WIDTH = 390;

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

type PoolsPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  seatNo: number;
  cards: PackCardView[];
};

// ---- Expected order (A-023) -------------------------------------------------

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

type ExpectedGroup = { group: Group; names: string[] };

function expectedGroups(cards: readonly PackCardView[]): ExpectedGroup[] {
  return GROUPS.flatMap((group) => {
    const inGroup = cards
      .filter((card) => groupOf(card) === group)
      .sort(compareInGroup);
    return inGroup.length === 0
      ? []
      : [{ group, names: inGroup.map((card) => card.name) }];
  });
}

// ---- Helpers ----------------------------------------------------------------

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function nameOf(player: {
  username: string;
  displayName: string | null;
}): string {
  return player.displayName ?? player.username;
}

function nonAdminPlayer(run: RunningDraft): SeededPlayer {
  const player = run.players.find((p) => p.userId !== run.admin.userId);
  if (player === undefined) {
    throw new Error("no player besides the admin");
  }
  return player;
}

function adminPlayer(run: RunningDraft): SeededPlayer {
  const player = run.players.find((p) => p.userId === run.admin.userId);
  if (player === undefined) {
    throw new Error("the admin does not play");
  }
  return player;
}

async function getPoolsViaApi(
  page: Page,
  draftId: string,
): Promise<PoolsPlayer[]> {
  const res = await page.request.get(
    `/api/drafts/${encodeURIComponent(draftId)}/pools`,
  );
  expect(res.status(), `GET pools: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { players: PoolsPlayer[] };
  return body.players;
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

const groupHeadingNames: ReadonlySet<string> = new Set(GROUPS);

// The texts of the group headings, in DOM order.
async function shownGroupHeadings(page: Page): Promise<string[]> {
  const texts = await page.getByRole("heading").allTextContents();
  return texts
    .map((text) => text.trim())
    .filter((text) => groupHeadingNames.has(text));
}

const cardNames = (scope: Page | Locator) =>
  scope.getByTestId("pool-card").getByTestId("card-name");

async function textsOf(locator: Locator): Promise<string[]> {
  return (await locator.allTextContents()).map((text) => text.trim());
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M6-T4 pool", () => {
  test("M6-T4-AC1: the player sees the pool sorted by colour and cost and copies it as text", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({ page, openContext, prefix: "m6t4p" });
    const player = nonAdminPlayer(run);
    const pp = player.page;

    const pool = await getPoolViaApi(pp, run.draftId);
    expect(pool).toHaveLength(5);
    const groups = expectedGroups(pool);
    const expectedNames = groups.flatMap((group) => group.names);
    expect(expectedNames).toHaveLength(pool.length);

    // From the finished table to the pool.
    await pp.goto(`/d/${run.draftId}`);
    await expect(pp.getByText(/^Il draft è finito\.?$/)).toBeVisible();
    const poolLink = pp.getByRole("link", {
      name: "Le tue carte",
      exact: true,
    });
    await expect(poolLink).toBeVisible();
    await poolLink.click();
    await expect
      .poll(() => pathnameOf(pp.url()))
      .toBe(`/d/${run.draftId}/pool`);

    // Groups in the A-023 order, only the non-empty ones.
    await expect(cardNames(pp)).toHaveCount(pool.length);
    expect(await shownGroupHeadings(pp)).toEqual(
      groups.map((group) => group.group),
    );
    for (const group of GROUPS) {
      const region = pp.getByRole("region", { name: group, exact: true });
      const expected = groups.find((g) => g.group === group);
      if (expected === undefined) {
        await expect(region).toHaveCount(0);
        continue;
      }
      await expect(region).toBeVisible();
      expect(await textsOf(cardNames(region))).toEqual(expected.names);
    }

    // Every card, in the order of the screen.
    const shown = await textsOf(cardNames(pp));
    expect(shown).toEqual(expectedNames);

    // «Copia lista» copies the screen order as text (A-006, A-024).
    await pp.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: BASE_URL,
    });
    await pp.getByRole("button", { name: "Copia lista", exact: true }).click();
    await expect
      .poll(() => pp.evaluate<string>("navigator.clipboard.readText()"))
      .toBe(poolText(shown));

    await expectFitsPhoneWidth(pp);
    await pp.screenshot({
      path: "test-results/m6-t4-pool.png",
      fullPage: true,
    });
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M6-T4 lists for the admin", () => {
  test("M6-T4-AC3: the admin downloads every player's list as a text file", async ({
    page,
    openContext,
  }) => {
    const run = await seedDoneDraft({ page, openContext, prefix: "m6t4l" });
    const admin = adminPlayer(run);
    const ap = admin.page;

    const pools = await getPoolsViaApi(ap, run.draftId);
    expect(pools.map((p) => p.seatNo)).toEqual(
      run.players.map((p) => p.seatNo),
    );

    // A player who is not the admin has no link to the lists.
    const other = nonAdminPlayer(run).page;
    await other.goto(`/d/${run.draftId}`);
    await expect(other.getByText(/^Il draft è finito\.?$/)).toBeVisible();
    await expect(
      other.getByRole("link", { name: "Le tue carte", exact: true }),
    ).toBeVisible();
    await expect(
      other.getByRole("link", { name: "Liste di tutti", exact: true }),
    ).toHaveCount(0);

    // From the finished table to the lists.
    await ap.goto(`/d/${run.draftId}`);
    await expect(ap.getByText(/^Il draft è finito\.?$/)).toBeVisible();
    const listsLink = ap.getByRole("link", {
      name: "Liste di tutti",
      exact: true,
    });
    await expect(listsLink).toBeVisible();
    await listsLink.click();
    await expect
      .poll(() => pathnameOf(ap.url()))
      .toBe(`/d/${run.draftId}/pools`);

    // One block per player, with the player's cards.
    for (const player of pools) {
      const block = ap.getByRole("region", {
        name: nameOf(player),
        exact: true,
      });
      await expect(block).toBeVisible();
      const shown = await textsOf(block.getByTestId("card-name"));
      expect([...shown].sort(compareCodeUnits)).toEqual(
        player.cards.map((card) => card.name).sort(compareCodeUnits),
      );
    }

    await expectFitsPhoneWidth(ap);
    await ap.screenshot({
      path: "test-results/m6-t4-pools.png",
      fullPage: true,
    });

    // «Scarica liste» downloads the text file built by the browser.
    const downloadEvent = ap.waitForEvent("download");
    await ap
      .getByRole("button", { name: "Scarica liste", exact: true })
      .click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/\.txt$/);
    const content = await readFile(await download.path(), "utf8");
    const expected = pools
      .map(
        (player) =>
          `// ${nameOf(player)}\n${poolText(player.cards.map((card) => card.name))}\n`,
      )
      .join("");
    expect(content).toBe(expected);
  });
});
