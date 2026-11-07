import type { Locator, Page, Response } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getPlayersViaApi,
  leaveDraftViaApi,
  returnToForeground,
  seedLobbyDraft,
  startDraftViaApi,
  test,
} from "./fixtures";

// Acceptance tests for M4-T6, Playwright project "dev": the lobby screen of a
// draft (requirements: Interfaccia; design: Motore del draft > Avvio, API
// dell'app; A-005, A-020, D-039, D-041, DEV-007). The drafts are seeded
// through the API with the fixture cube (fixtures.ts): no request leaves
// localhost.
//
// UI contract (texts in Italian), draft page /d/<id> in status lobby, for
// every member of the group (D-041: lobby panel for everyone):
// - the text «Iscritti X di N» (X = joined players, N = config.players);
// - the joined players as list items (<li>), each with the display name
//   (or the username when there is none, A-021);
// - a «Partecipa» button for a member who has not joined (POST /join) and a
//   «Ritirati» button for one who has (DELETE /join); the panel follows the
//   answer at once;
// - admin only: an «Avvia draft» button (POST /start). With joined ≠ players
//   it is disabled and the hint reads «Servono esattamente N giocatori:
//   iscritti X» (A-005). A 409 wrong_player_count shows a role="alert" with
//   the two numbers and «giocatori», and the list is loaded again.
// - After the start the badge reads «In corso» (DRAFT_STATUS_TEXT), with no
//   cube import, «Sincronizza», configuration or lobby buttons. A member's
//   page loads the draft again when it returns to the foreground (D-041).

const LOBBY_BADGE = "In attesa dei giocatori";
const RUNNING_BADGE = "In corso";
const CONFIG_LABELS = [
  "Giocatori",
  "Formato",
  "Carte per pacchetto",
  "Pacchetti per giocatore",
] as const;

function pathnameOf(url: string): string {
  return new URL(url).pathname;
}

function joinedCounter(page: Page, joined: number, players: number): Locator {
  return page.getByText(new RegExp(`Iscritti ${joined} di ${players}`));
}

function anyJoinedCounter(page: Page): Locator {
  return page.getByText(/Iscritti \d+ di \d+/);
}

function playerItem(page: Page, name: string): Locator {
  return page.getByRole("listitem").filter({ hasText: displayNameOf(name) });
}

function button(page: Page, name: string): Locator {
  return page.getByRole("button", { name, exact: true });
}

function badge(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

function waitForDraftCall(
  page: Page,
  method: "POST" | "DELETE",
  draftId: string,
  action: "join" | "start",
): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      pathnameOf(response.url()) === `/api/drafts/${draftId}/${action}`,
  );
}

async function openLobby(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(anyJoinedCounter(page)).toBeVisible();
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M4-T6 join and leave", () => {
  test("M4-T6-AC1: a member sees who joined and joins and leaves with one button", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac1",
      players: 3,
      members: 1,
      joinedMembers: 0,
    });
    const [member] = lobby.members;
    if (member === undefined) {
      throw new Error("missing member");
    }
    const { draftId, admin } = lobby;

    await openLobby(member.page, draftId);
    await expect(badge(member.page, LOBBY_BADGE)).toBeVisible();
    await expect(joinedCounter(member.page, 1, 3)).toBeVisible();
    await expect(playerItem(member.page, admin.name)).toBeVisible();
    await expect(playerItem(member.page, member.name)).toHaveCount(0);
    await expect(button(member.page, "Partecipa")).toBeVisible();
    await expect(button(member.page, "Ritirati")).toHaveCount(0);
    // Only the admin starts the draft.
    await expect(button(member.page, "Avvia draft")).toHaveCount(0);
    await member.page.screenshot({
      path: "test-results/m4-t6-ac1-lobby.png",
      fullPage: true,
    });

    // «Partecipa»: one click, one POST /join.
    const joined = waitForDraftCall(member.page, "POST", draftId, "join");
    await button(member.page, "Partecipa").click();
    expect((await joined).status()).toBe(200);
    await expect(playerItem(member.page, member.name)).toBeVisible();
    await expect(playerItem(member.page, admin.name)).toBeVisible();
    await expect(joinedCounter(member.page, 2, 3)).toBeVisible();
    await expect(joinedCounter(member.page, 1, 3)).toHaveCount(0);
    await expect(button(member.page, "Ritirati")).toBeVisible();
    await expect(button(member.page, "Partecipa")).toHaveCount(0);
    expect(
      (await getPlayersViaApi(member.page, draftId)).map((p) => p.userId),
    ).toContain(member.userId);
    await member.page.screenshot({
      path: "test-results/m4-t6-ac1-joined.png",
      fullPage: true,
    });

    // The admin sees the new player too.
    await openLobby(admin.page, draftId);
    await expect(joinedCounter(admin.page, 2, 3)).toBeVisible();
    await expect(playerItem(admin.page, member.name)).toBeVisible();

    // «Ritirati»: one click, one DELETE /join.
    const left = waitForDraftCall(member.page, "DELETE", draftId, "join");
    await button(member.page, "Ritirati").click();
    expect((await left).status()).toBe(200);
    await expect(playerItem(member.page, member.name)).toHaveCount(0);
    await expect(joinedCounter(member.page, 1, 3)).toBeVisible();
    await expect(button(member.page, "Partecipa")).toBeVisible();
    await expect(button(member.page, "Ritirati")).toHaveCount(0);
    expect(
      (await getPlayersViaApi(member.page, draftId)).map((p) => p.userId),
    ).not.toContain(member.userId);

    // The state comes from the server: the same after a reload.
    await openLobby(member.page, draftId);
    await expect(joinedCounter(member.page, 1, 3)).toBeVisible();
    await expect(button(member.page, "Partecipa")).toBeVisible();
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M4-T6 start", () => {
  test("M4-T6-AC2: with 2 of 3 joined «Avvia draft» is disabled and says how many are needed", async ({
    page,
    openContext,
  }) => {
    const { draftId } = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac2a",
      players: 3,
      members: 2,
      joinedMembers: 1,
    });

    await openLobby(page, draftId);
    await expect(joinedCounter(page, 2, 3)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await expect(
      page.getByText("Servono esattamente 3 giocatori: iscritti 2"),
    ).toBeVisible();
    await page.screenshot({
      path: "test-results/m4-t6-ac2-disabled.png",
      fullPage: true,
    });
  });

  test("M4-T6-AC2: a player who leaves just before the start gives a clear message and a fresh list", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac2b",
      players: 3,
      members: 2,
      joinedMembers: 2,
    });
    const leaver = lobby.members[1];
    if (leaver === undefined) {
      throw new Error("missing member");
    }
    const { draftId } = lobby;

    await openLobby(page, draftId);
    await expect(joinedCounter(page, 3, 3)).toBeVisible();
    await expect(playerItem(page, leaver.name)).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();

    // The page still shows 3 of 3 when the player leaves.
    await leaveDraftViaApi(leaver.page, draftId);

    const started = waitForDraftCall(page, "POST", draftId, "start");
    await button(page, "Avvia draft").click();
    const response = await started;
    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({
      error: "wrong_player_count",
      joined: 2,
      players: 3,
    });

    const alert = page.getByRole("alert").filter({ hasText: "giocatori" });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(/(^|\D)3(\D|$)/);
    await expect(alert).toHaveText(/(^|\D)2(\D|$)/);

    // The list is loaded again: 2 of 3, without the player who left.
    await expect(joinedCounter(page, 2, 3)).toBeVisible();
    await expect(playerItem(page, leaver.name)).toHaveCount(0);
    await expect(button(page, "Avvia draft")).toBeDisabled();
    await expect(badge(page, LOBBY_BADGE)).toBeVisible();
    await page.screenshot({
      path: "test-results/m4-t6-ac2-wrong-count.png",
      fullPage: true,
    });

    const view = (await (
      await page.request.get(`/api/drafts/${draftId}`)
    ).json()) as { status: string };
    expect(view.status).toBe("lobby");
  });

  test("M4-T6-AC2: with 3 of 3 joined «Avvia draft» starts the draft", async ({
    page,
    openContext,
  }) => {
    const { draftId } = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac2c",
      players: 3,
      members: 2,
      joinedMembers: 2,
    });

    await openLobby(page, draftId);
    await expect(joinedCounter(page, 3, 3)).toBeVisible();
    await expect(
      page.getByText(/Servono esattamente \d+ giocatori/),
    ).toHaveCount(0);
    await expect(button(page, "Avvia draft")).toBeEnabled();

    const started = waitForDraftCall(page, "POST", draftId, "start");
    await button(page, "Avvia draft").click();
    expect((await started).status()).toBe(200);
    await expect(page.getByRole("alert")).toHaveCount(0);

    const players = await getPlayersViaApi(page, draftId);
    expect(players).toHaveLength(3);
    for (const player of players) {
      expect(player.seatNo).not.toBeNull();
    }
  });
});

// ---- AC3 ------------------------------------------------------------------

async function expectNoSetupOrLobbyControls(page: Page): Promise<void> {
  await expect(button(page, "Sincronizza")).toHaveCount(0);
  await expect(button(page, "Importa")).toHaveCount(0);
  await expect(
    page.getByLabel("Link del cubo CubeCobra", { exact: true }),
  ).toHaveCount(0);
  for (const label of CONFIG_LABELS) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }
  await expect(page.locator("select")).toHaveCount(0);
  await expect(button(page, "Apri iscrizioni")).toHaveCount(0);
  await expect(button(page, "Partecipa")).toHaveCount(0);
  await expect(button(page, "Ritirati")).toHaveCount(0);
  await expect(button(page, "Avvia draft")).toHaveCount(0);
}

test.describe("M4-T6 after the start", () => {
  test("M4-T6-AC3: after the start the page shows the draft started, without config or «Sincronizza»", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac3",
      players: 3,
      members: 2,
      joinedMembers: 2,
    });
    const { draftId } = lobby;

    // Control: in the lobby the admin has the setup controls.
    await openLobby(page, draftId);
    await expect(button(page, "Sincronizza")).toBeVisible();
    await expect(button(page, "Avvia draft")).toBeEnabled();

    // The admin starts from the page: it switches at once, no reload.
    const started = waitForDraftCall(page, "POST", draftId, "start");
    await button(page, "Avvia draft").click();
    expect((await started).status()).toBe(200);
    await expect(badge(page, RUNNING_BADGE)).toBeVisible();
    await expect(badge(page, LOBBY_BADGE)).toHaveCount(0);
    await expectNoSetupOrLobbyControls(page);
    await page.screenshot({
      path: "test-results/m4-t6-ac3-admin-started.png",
      fullPage: true,
    });

    // The same after a reload.
    await page.goto(`/d/${draftId}`);
    await expect(badge(page, RUNNING_BADGE)).toBeVisible();
    await expectNoSetupOrLobbyControls(page);
  });

  test("M4-T6-AC3: a member's page shows the start when it returns to the foreground", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m4t6_ac3_fg",
      players: 3,
      members: 2,
      joinedMembers: 2,
    });
    const { draftId } = lobby;
    const [member] = lobby.members;
    if (member === undefined) {
      throw new Error("missing member");
    }

    // The member has the lobby open, already joined.
    await openLobby(member.page, draftId);
    await expect(badge(member.page, LOBBY_BADGE)).toBeVisible();
    await expect(button(member.page, "Ritirati")).toBeVisible();

    await startDraftViaApi(page, draftId);
    // Nothing tells the open page yet.
    await expect(badge(member.page, LOBBY_BADGE)).toBeVisible();

    const reloaded = member.page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        pathnameOf(response.url()) === `/api/drafts/${draftId}`,
    );
    await returnToForeground(member.page);
    expect((await reloaded).status()).toBe(200);
    await expect(badge(member.page, RUNNING_BADGE)).toBeVisible();
    await expect(badge(member.page, LOBBY_BADGE)).toHaveCount(0);
    await expectNoSetupOrLobbyControls(member.page);
    await member.page.screenshot({
      path: "test-results/m4-t6-ac3-member-started.png",
      fullPage: true,
    });
  });
});
