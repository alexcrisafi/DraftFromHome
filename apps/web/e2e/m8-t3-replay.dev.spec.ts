import type { Locator, Page } from "@playwright/test";
import {
  expect,
  getMatchesViaApi,
  reportResultViaApi,
  seedDoneDraft,
  test,
  type PackCardView,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance test for M8-T3 (T3b: AC2, D-046), Playwright project "dev": the
// replay screen of a finished draft (requirements: Statistiche, Permessi;
// design: Statistiche, API dell'app, Permessi e sicurezza > Chi vede cosa;
// A-034, D-041, D-046). The draft is seeded and played to the end through
// the API (fixtures.ts, seedDoneDraft: 2 players, the admin among them,
// 2 packs of 6 cards, pick 2, so a seat makes 3 decisions per round of
// 2 cards each). The expected steps come from GET /api/drafts/:id/replay
// (M8-T2): `{ config, players, cards, steps }`. D-086 (M10-T29): every
// seat is in the replay once the tournament is done, so the single match
// gets its result first.
//
// UI contract (texts in Italian):
// - finished table /d/<id>: every member sees the link «Replay»
//   (/d/<id>/replay), next to «Partite e classifica»;
// - page /d/<id>/replay:
//   - header: the back link «← Tavolo» (accessible name «Torna al
//     tavolo», D-073, A-069) to /d/<id>, and a <select> labelled
//     «Sedia» with one option per seated player, in seat order, whose text
//     is the player's name (display name, else username). Default: the
//     viewer's own seat; seat 0 for a member who did not play (A-034).
//     Changing seat goes back to the first pick of that seat;
//   - a line «Pacchetto r di R · Pick k di N»: r = round of the step,
//     R = packs_per_player, k = position of the step among the steps of the
//     chosen seat (1..N, i.e. seatPickNo), N = number of steps of that seat;
//   - the pack the seat saw before the decision (step.pack) as a grid: one
//     element [data-testid="replay-card"] per card. Each shows the card
//     (CardImage: the name as text, or an <img> with alt = name). The cards
//     of the decision (step.taken) are marked: the label «Presa» inside the
//     element and a selected outline (a different outline, box-shadow or
//     border on the [data-testid="replay-card"] element or its first child);
//     the other cards have no «Presa»;
//   - a bottom bar with the buttons «Indietro» and «Avanti» (disabled at the
//     first and the last step) and the position «Pick k di N» in an element
//     with aria-live.
// - no horizontal scroll at 390×844.

const PHONE_WIDTH = 390;
// Seeding a draft with 2 packs and driving the screen takes a while.
const TEST_TIMEOUT_MS = 120_000;

const DONE_TEXT = /^Il draft è finito!$/;
const TAKEN_LABEL = "Presa";

const CONFIG = { players: 2, packsPerPlayer: 2, packSize: 6, picksPerPass: 2 };

type ReplayPlayer = {
  seatNo: number;
  userId: string;
  username: string;
  displayName: string | null;
};

type ReplayStep = {
  seatNo: number;
  seatPickNo: number;
  round: number;
  pickNo: number;
  packOriginSeat: number;
  pack: number[];
  taken: number[];
  pickedAt: number;
};

type ReplayBody = {
  config: {
    players: number;
    packsPerPlayer: number;
    packSize: number;
    picksPerPass: number;
  };
  players: ReplayPlayer[];
  cards: PackCardView[];
  steps: ReplayStep[];
};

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

async function getReplayViaApi(
  page: Page,
  draftId: string,
): Promise<ReplayBody> {
  const response = await page.request.get(
    `/api/drafts/${encodeURIComponent(draftId)}/replay`,
  );
  expect(response.status(), `GET replay: ${await response.text()}`).toBe(200);
  return (await response.json()) as ReplayBody;
}

function nameOfPlayer(player: ReplayPlayer): string {
  return player.displayName ?? player.username;
}

// The steps of one seat, in decision order.
function stepsOfSeat(replay: ReplayBody, seatNo: number): ReplayStep[] {
  return replay.steps
    .filter((step) => step.seatNo === seatNo)
    .sort((a, b) => a.seatPickNo - b.seatPickNo);
}

function otherPlayer(run: RunningDraft, userId: string): SeededPlayer {
  const other = run.players.find((p) => p.userId !== userId);
  if (other === undefined) {
    throw new Error("expected a second player");
  }
  return other;
}

function cardName(replay: ReplayBody, cardIdx: number): string {
  const card = replay.cards.find((c) => c.cardIdx === cardIdx);
  if (card === undefined) {
    throw new Error(`no card ${cardIdx} in the replay`);
  }
  return card.name;
}

// "<name>|taken" or "<name>|-", sorted: the pack as a multiset.
function expectedPack(replay: ReplayBody, step: ReplayStep): string[] {
  const taken = new Set(step.taken);
  return step.pack
    .map((idx) => `${cardName(replay, idx)}|${taken.has(idx) ? "taken" : "-"}`)
    .sort();
}

const replayCards = (page: Page): Locator => page.getByTestId("replay-card");

// The cards of the grid as "<name>|taken" or "<name>|-", sorted. The name
// of an element is the card name found in its text lines or in an image alt.
async function shownPack(page: Page, replay: ReplayBody): Promise<string[]> {
  // The e2e code has no DOM lib: the elements get a minimal type.
  type CardElement = {
    innerText: string;
    querySelectorAll(selector: string): ArrayLike<{
      getAttribute(name: string): string | null;
    }>;
  };
  const items = await replayCards(page).evaluateAll((elements) =>
    (elements as unknown as CardElement[]).map((el) => ({
      lines: el.innerText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
      alts: Array.from(el.querySelectorAll("img")).map(
        (img) => img.getAttribute("alt") ?? "",
      ),
    })),
  );
  const names = new Set(replay.cards.map((card) => card.name));
  return items
    .map((item) => {
      const found = [...item.lines, ...item.alts].filter((text) =>
        names.has(text),
      );
      const name = found.length === 0 ? "<no card name>" : (found[0] ?? "");
      return `${name}|${item.lines.includes(TAKEN_LABEL) ? "taken" : "-"}`;
    })
    .sort();
}

const positionOf = (page: Page): Locator =>
  page
    .locator('[aria-live]:not([aria-live="off"])')
    .filter({ hasText: /^\s*Pick \d+ di \d+\s*$/ });

const backButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Indietro", exact: true });

const forwardButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Avanti", exact: true });

const seatSelect = (page: Page): Locator =>
  page.getByRole("combobox", { name: "Sedia", exact: true });

// The screen shows step `index` (0-based) of the seat's steps.
async function expectStep(
  page: Page,
  replay: ReplayBody,
  steps: readonly ReplayStep[],
  index: number,
): Promise<void> {
  const step = steps[index];
  if (step === undefined) {
    throw new Error(`no step ${index}`);
  }
  const k = index + 1;
  const n = steps.length;
  const totalRounds = replay.config.packsPerPlayer;
  await expect(
    page.getByText(
      `Pacchetto ${step.round} di ${totalRounds} · Pick ${k} di ${n}`,
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await expect(positionOf(page)).toHaveCount(1);
  await expect(positionOf(page)).toHaveText(`Pick ${k} di ${n}`);
  await expect(replayCards(page)).toHaveCount(step.pack.length);
  await expect
    .poll(() => shownPack(page, replay))
    .toEqual(expectedPack(replay, step));
  await expect(backButton(page)).toBeEnabled({ enabled: index > 0 });
  await expect(forwardButton(page)).toBeEnabled({ enabled: index < n - 1 });
}

// The visual mark of a card: outline, box-shadow and border of the element
// and of its first child.
async function markOf(card: Locator): Promise<string> {
  // The e2e code has no DOM lib: minimal types for the page objects.
  type MarkElement = { firstElementChild: MarkElement | null };
  type Style = Record<
    | "outlineStyle"
    | "outlineColor"
    | "outlineWidth"
    | "boxShadow"
    | "borderColor"
    | "borderWidth",
    string
  >;
  type StyleWindow = { getComputedStyle(node: MarkElement): Style };
  return card.evaluate((target) => {
    const el = target as unknown as MarkElement;
    const win = globalThis as unknown as StyleWindow;
    const parts: string[] = [];
    for (const node of [el, el.firstElementChild]) {
      if (node === null) {
        continue;
      }
      const style = win.getComputedStyle(node);
      parts.push(
        style.outlineStyle,
        style.outlineColor,
        style.outlineWidth,
        style.boxShadow,
        style.borderColor,
        style.borderWidth,
      );
    }
    return parts.join(";");
  });
}

// From the finished table to the replay, through the link.
async function openReplay(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(page.getByText(DONE_TEXT)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Partite e classifica", exact: true }),
  ).toBeVisible();
  const link = page.getByRole("link", { name: "Replay", exact: true });
  await expect(link).toBeVisible();
  await link.click();
  await expect.poll(() => pathnameOf(page.url())).toBe(`/d/${draftId}/replay`);
}

// ---- AC2 --------------------------------------------------------------------

test.describe("M8-T3 replay", () => {
  test("M8-T3-AC2: il replay va avanti e indietro pick per pick", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({
      page,
      openContext,
      prefix: "m8t3",
      ...CONFIG,
    });
    // D-086: finish the tournament (one match, the admin plays it).
    for (const match of await getMatchesViaApi(page, run.draftId)) {
      await reportResultViaApi(page, match.id, {
        gamesHome: 2,
        gamesAway: 1,
        gamesDraw: 0,
      });
    }
    const replay = await getReplayViaApi(page, run.draftId);
    const ownSeat = run.players.find((p) => p.userId === run.admin.userId);
    if (ownSeat === undefined) {
      throw new Error("the admin plays");
    }
    const other = otherPlayer(run, run.admin.userId);
    const ownSteps = stepsOfSeat(replay, ownSeat.seatNo);
    const otherSteps = stepsOfSeat(replay, other.seatNo);
    // 2 rounds of 3 decisions of 2 cards each.
    expect(ownSteps).toHaveLength(6);
    expect(otherSteps).toHaveLength(6);
    const playersBySeat = [...replay.players].sort(
      (a, b) => a.seatNo - b.seatNo,
    );
    const otherReplayPlayer = playersBySeat.find(
      (p) => p.seatNo === other.seatNo,
    );
    const ownReplayPlayer = playersBySeat.find(
      (p) => p.seatNo === ownSeat.seatNo,
    );
    if (otherReplayPlayer === undefined || ownReplayPlayer === undefined) {
      throw new Error("the replay lists both players");
    }

    await openReplay(page, run.draftId);

    // Header: back link and seat picker on the own seat.
    const back = page.getByRole("link", {
      name: "Torna al tavolo",
      exact: true,
    });
    await expect(back).toBeVisible();
    await expect(back).toHaveAttribute("href", `/d/${run.draftId}`);
    const select = seatSelect(page);
    await expect(select).toBeVisible();
    await expect(select.locator("option")).toHaveText(
      playersBySeat.map(nameOfPlayer),
    );
    await expect
      .poll(() =>
        select.evaluate(
          (el) =>
            (el as unknown as { selectedOptions: { textContent: string }[] })
              .selectedOptions[0]?.textContent ?? "",
        ),
      )
      .toBe(nameOfPlayer(ownReplayPlayer));

    // Step 1 of the own seat.
    await expectStep(page, replay, ownSteps, 0);
    const takenCards = replayCards(page).filter({ hasText: TAKEN_LABEL });
    const otherCards = replayCards(page).filter({ hasNotText: TAKEN_LABEL });
    await expect(takenCards).toHaveCount(ownSteps[0]?.taken.length ?? -1);
    await expect(takenCards.first().getByText(TAKEN_LABEL)).toBeVisible();
    expect(await markOf(takenCards.first())).not.toBe(
      await markOf(otherCards.first()),
    );
    await expectFitsPhoneWidth(page);
    await page.screenshot({
      path: "test-results/m8-t3-replay-step1.png",
      fullPage: true,
    });

    // Forward to step 2, back to step 1.
    await forwardButton(page).click();
    await expectStep(page, replay, ownSteps, 1);
    await backButton(page).click();
    await expectStep(page, replay, ownSteps, 0);

    // Forward to the last step, one pick at a time (round 2 included).
    for (let index = 1; index < ownSteps.length; index += 1) {
      await forwardButton(page).click();
      await expectStep(page, replay, ownSteps, index);
    }
    await expect(forwardButton(page)).toBeDisabled();
    await expectFitsPhoneWidth(page);
    await page.screenshot({
      path: "test-results/m8-t3-replay-last.png",
      fullPage: true,
    });

    // Another seat: back to its first pick.
    await select.selectOption({ label: nameOfPlayer(otherReplayPlayer) });
    await expectStep(page, replay, otherSteps, 0);
    await forwardButton(page).click();
    await expectStep(page, replay, otherSteps, 1);
    await expectFitsPhoneWidth(page);
  });
});
