import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getMatchesViaApi,
  loginAs,
  reportResultViaApi,
  seedDoneDraft,
  test,
  uniqueUserName,
  type RunningDraft,
  type SeededPlayer,
  type SeededUser,
} from "./fixtures";

// Acceptance test for M10-T29-AC4 (D-086), Playwright project "dev": the
// replay page shows only what GET /api/drafts/:id/replay gives.
//
// Server contract (m10-t29-replay-scope.test.ts): with the draft done and a
// match without a result, a player gets 200 { scope: "mine", players:
// [own], cards, steps: own steps }; a member without a seat gets 409
// { error: "tournament_not_done" }. With every result: 200 { scope: "all" }
// as in M8-T2.
//
// UI contract (texts in Italian):
// - before the end of the tournament, a player on /d/<id>/replay scrolls
//   their own picks (the M8-T3 step line «Pacchetto r di R · Pick k di N»,
//   the pack grid, «Indietro» / «Avanti») and reads the line «I pick degli
//   altri si vedono a torneo finito.»; the name of the other player is
//   nowhere on the page;
// - a member without a seat reads «Il replay arriva a torneo finito.» and
//   sees no card;
// - after the last result: as M8-T3, the «Sedia» select with every player,
//   no line about the others.
// Every /replay response the browser receives before the end has no data of
// another seat.
//
// Draft: 2 players (the admin among them), 1 pack of 5 cards, pick 1, so
// each seat makes 5 decisions; one match.

const TEST_TIMEOUT_MS = 120_000;
const OTHERS_LATER = "I pick degli altri si vedono a torneo finito.";
const NOT_YET = "Il replay arriva a torneo finito.";

type ReplayStep = {
  seatNo: number;
  seatPickNo: number;
  round: number;
  pack: number[];
  taken: number[];
};

type ReplayBody = {
  scope?: string;
  players: { seatNo: number; userId: string; username: string }[];
  steps: ReplayStep[];
};

type Seen = { status: number; text: string };

// Every /api/drafts/<id>/replay response the page receives (not the page
// document /d/<id>/replay, which is HTML).
function watchReplay(page: Page): Seen[] {
  const seen: Seen[] = [];
  page.on("response", (response) => {
    if (
      /^\/api\/drafts\/[^/]+\/replay$/.test(new URL(response.url()).pathname)
    ) {
      void response
        .text()
        .then((text) => seen.push({ status: response.status(), text }))
        .catch(() => undefined);
    }
  });
  return seen;
}

async function newMember(
  openContext: () => Promise<BrowserContext>,
  admin: Page,
  groupId: string,
): Promise<SeededUser> {
  const invite = await admin.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(invite.status(), await invite.text()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const page = await (await openContext()).newPage();
  const name = uniqueUserName("m10t29_m");
  await loginAs(page, name);
  const joined = await page.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(joined.status(), await joined.text()).toBe(200);
  const me = (await (await page.request.get("/api/me")).json()) as {
    id: string;
  };
  return { page, name, userId: me.id };
}

function otherOf(run: RunningDraft, player: SeededPlayer): SeededPlayer {
  const other = run.players.find((p) => p.userId !== player.userId);
  if (other === undefined) {
    throw new Error("expected two players");
  }
  return other;
}

const replayCards = (page: Page): Locator => page.getByTestId("replay-card");
const forward = (page: Page): Locator =>
  page.getByRole("button", { name: "Avanti", exact: true });
const back = (page: Page): Locator =>
  page.getByRole("button", { name: "Indietro", exact: true });
const seatSelect = (page: Page): Locator =>
  page.getByRole("combobox", { name: "Sedia", exact: true });

function stepLine(k: number, n: number): string {
  return `Pacchetto 1 di 1 · Pick ${k} di ${n}`;
}

// The player scrolls their own 5 picks; nothing of the other player shows.
async function expectOwnReplay(
  player: SeededPlayer,
  other: SeededPlayer,
  draftId: string,
): Promise<void> {
  const page = player.page;
  await page.goto(`/d/${draftId}/replay`);
  await expect(page.getByText(OTHERS_LATER, { exact: true })).toBeVisible();
  await expect(page.getByText(stepLine(1, 5), { exact: true })).toBeVisible();
  await expect(replayCards(page)).toHaveCount(5);
  await expect(back(page)).toBeDisabled();
  for (let k = 2; k <= 5; k += 1) {
    await forward(page).click();
    await expect(page.getByText(stepLine(k, 5), { exact: true })).toBeVisible();
    await expect(replayCards(page)).toHaveCount(6 - k);
  }
  await expect(forward(page)).toBeDisabled();
  await back(page).click();
  await expect(page.getByText(stepLine(4, 5), { exact: true })).toBeVisible();

  // The other player's name is nowhere, not even in a select option.
  await expect(page.getByText(displayNameOf(other.name))).toHaveCount(0);
  await expect(page.getByText(other.name)).toHaveCount(0);
  const options = await page.locator("option").allTextContents();
  expect(options).not.toContain(displayNameOf(other.name));
  expect(options).not.toContain(other.name);
}

// No data of another seat in what the browser got.
function expectNoLeak(
  seen: readonly Seen[],
  player: SeededPlayer,
  other: SeededPlayer,
): void {
  expect(seen.length, "the page called /replay").toBeGreaterThan(0);
  for (const { status, text } of seen) {
    expect(status, text).toBe(200);
    const body = JSON.parse(text) as ReplayBody;
    expect(body.scope).toBe("mine");
    expect(body.players.map((p) => p.userId)).toEqual([player.userId]);
    expect(body.steps.every((s) => s.seatNo === player.seatNo)).toBe(true);
    expect(body.steps).toHaveLength(5);
    expect(text).not.toContain(other.userId);
    expect(text).not.toContain(other.name);
  }
}

test.describe("M10-T29 replay page", () => {
  test("M10-T29-AC4: prima del torneo finito i propri pick o «Il replay arriva a torneo finito.», dopo tutto come oggi", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(TEST_TIMEOUT_MS);
    const run = await seedDoneDraft({ page, openContext, prefix: "m10t29" });
    const member = await newMember(openContext, page, run.groupId);
    const admin = run.players.find((p) => p.userId === run.admin.userId);
    if (admin === undefined) {
      throw new Error("the admin plays");
    }
    const other = otherOf(run, admin);
    const matches = await getMatchesViaApi(page, run.draftId);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.status).toBe("pending");

    // Before the end of the tournament: each player sees only their picks.
    for (const [player, rival] of [
      [admin, other],
      [other, admin],
    ] as const) {
      const seen = watchReplay(player.page);
      await expectOwnReplay(player, rival, run.draftId);
      expectNoLeak(seen, player, rival);
    }
    await page.screenshot({
      path: "test-results/m10-t29-replay-mine.png",
      fullPage: true,
    });

    // A member without a seat: the notice, no card, a 409 from /replay.
    const memberSeen = watchReplay(member.page);
    await member.page.goto(`/d/${run.draftId}/replay`);
    await expect(member.page.getByText(NOT_YET, { exact: true })).toBeVisible();
    await expect(replayCards(member.page)).toHaveCount(0);
    await expect(member.page.getByText(admin.name)).toHaveCount(0);
    await expect
      .poll(() => memberSeen.length, { message: "member /replay" })
      .toBeGreaterThan(0);
    for (const { status, text } of memberSeen) {
      expect(status).toBe(409);
      expect(JSON.parse(text)).toEqual({ error: "tournament_not_done" });
    }
    await member.page.screenshot({
      path: "test-results/m10-t29-replay-not-yet.png",
      fullPage: true,
    });

    // The last result: everything as today.
    const match = matches[0];
    if (match === undefined) {
      throw new Error("one match");
    }
    await reportResultViaApi(page, match.id, {
      gamesHome: 2,
      gamesAway: 0,
      gamesDraw: 0,
    });

    for (const viewer of [admin.page, member.page]) {
      await viewer.goto(`/d/${run.draftId}/replay`);
      await expect(seatSelect(viewer)).toBeVisible();
      await expect(seatSelect(viewer).locator("option")).toHaveText(
        run.players.map((p) => displayNameOf(p.name)),
      );
      await expect(viewer.getByText(OTHERS_LATER)).toHaveCount(0);
      await expect(viewer.getByText(NOT_YET)).toHaveCount(0);
      await expect(
        viewer.getByText(stepLine(1, 5), { exact: true }),
      ).toBeVisible();
    }
    // The admin switches to the other seat.
    await seatSelect(admin.page).selectOption({
      label: displayNameOf(other.name),
    });
    await expect(
      admin.page.getByText(stepLine(1, 5), { exact: true }),
    ).toBeVisible();
    await expect(replayCards(admin.page)).toHaveCount(5);
  });
});
