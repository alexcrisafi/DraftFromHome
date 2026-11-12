import type { Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  getPlayersViaApi,
  seedLobbyDraft,
  startDraftViaApi,
  test,
} from "./fixtures";

// Acceptance tests for M10-T38 AC4 and AC5, Playwright project "dev"
// (390 x 844): in the lobby the admin adds and removes players (D-096). The
// drafts are seeded through the API with the fixture cube: no request
// leaves localhost.
//
// UI contract (texts in Italian), lobby panel of /d/<id>, admin only, draft
// in lobby:
// - The joined players are a list with the accessible name «Iscritti»
//   (`<ul aria-label="Iscritti">`). Below it, a list with the accessible
//   name «Non iscritti» with the other members of the playgroup who have
//   not joined (from GET /api/groups/:id), each with a button «+» whose
//   accessible name is «Aggiungi <name>» (POST /api/drafts/:id/players).
// - Every joined player but the admin has a button «×» with the accessible
//   name «Togli <name>» (DELETE /api/drafts/:id/players/:userId).
// - Buttons at least 44 x 44 px. The tapped button is disabled while its
//   request runs. An error shows «Non è stato possibile aggiornare i
//   giocatori. Riprova.» with role="alert".
// - Members who are not the admin see neither the buttons nor the «Non
//   iscritti» list; after the start nobody sees them.

const PHONE_WIDTH = 390;
const MIN_TARGET = 44;
const ERROR_TEXT = "Non è stato possibile aggiornare i giocatori. Riprova.";

function joinedList(page: Page): Locator {
  return page.getByRole("list", { name: "Iscritti", exact: true });
}

function notJoinedList(page: Page): Locator {
  return page.getByRole("list", { name: "Non iscritti", exact: true });
}

function addButton(page: Page, name: string): Locator {
  return page.getByRole("button", {
    name: `Aggiungi ${displayNameOf(name)}`,
    exact: true,
  });
}

function removeButton(page: Page, name: string): Locator {
  return page.getByRole("button", {
    name: `Togli ${displayNameOf(name)}`,
    exact: true,
  });
}

function anyAddOrRemove(page: Page): Locator {
  return page.getByRole("button", { name: /^(Aggiungi|Togli) / });
}

function rowIn(list: Locator, name: string): Locator {
  return list.getByRole("listitem").filter({ hasText: displayNameOf(name) });
}

function joinedCounter(page: Page, joined: number): Locator {
  const noun = joined === 1 ? "iscritto" : "iscritti";
  return page.getByText(
    new RegExp(`(^|\\D)${joined} ${noun} \\(min 2, max 8\\)`),
  );
}

async function openLobby(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(
    page.getByText(/\d+ iscritt[oi] \(min 2, max 8\)/),
  ).toBeVisible();
}

function playersApiPattern(draftId: string): string {
  return `**/api/drafts/${draftId}/players**`;
}

async function expectTarget(locator: Locator, label: string): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box?.width ?? 0, `${label} width`).toBeGreaterThanOrEqual(MIN_TARGET);
  expect(box?.height ?? 0, `${label} height`).toBeGreaterThanOrEqual(
    MIN_TARGET,
  );
}

async function precedes(first: Locator, second: Locator): Promise<boolean> {
  const other = await second.elementHandle();
  expect(other).not.toBeNull();
  return first.evaluate(
    (element, next) =>
      ((
        element as unknown as {
          compareDocumentPosition(node: unknown): number;
        }
      ).compareDocumentPosition(next) &
        // Node.DOCUMENT_POSITION_FOLLOWING
        4) !==
      0,
    other,
  );
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate(() => {
    const root = (
      globalThis as unknown as {
        document: {
          documentElement: { scrollWidth: number; clientWidth: number };
        };
      }
    ).document.documentElement;
    return { scroll: root.scrollWidth, client: root.clientWidth };
  });
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  expect(widths.scroll).toBeLessThanOrEqual(PHONE_WIDTH);
}

async function joinedIds(page: Page, draftId: string): Promise<string[]> {
  return (await getPlayersViaApi(page, draftId)).map((p) => p.userId).sort();
}

// ---- AC4 ----------------------------------------------------------------------

test.describe("M10-T38 admin adds and removes players", () => {
  test("M10-T38-AC4: the admin sees the members not joined with «+» and the joined players with «×»; a tap moves the row", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t38_ac4",
      members: 2,
      joinedMembers: 1,
    });
    const [joined, other] = lobby.members as [
      (typeof lobby.members)[0],
      (typeof lobby.members)[0],
    ];
    const { draftId, admin } = lobby;

    await openLobby(admin.page, draftId);
    await expect(joinedCounter(admin.page, 2)).toBeVisible();
    // Joined: admin and the first member; not joined: the second member.
    await expect(rowIn(joinedList(admin.page), admin.name)).toBeVisible();
    await expect(rowIn(joinedList(admin.page), joined.name)).toBeVisible();
    await expect(rowIn(notJoinedList(admin.page), other.name)).toBeVisible();
    await expect(rowIn(notJoinedList(admin.page), joined.name)).toHaveCount(0);
    await expect(rowIn(notJoinedList(admin.page), admin.name)).toHaveCount(0);
    expect(
      await precedes(joinedList(admin.page), notJoinedList(admin.page)),
      "the not joined list is below the joined players",
    ).toBe(true);

    // «+» on the not joined, «×» on the joined but the admin.
    await expect(
      rowIn(notJoinedList(admin.page), other.name).getByRole("button", {
        name: `Aggiungi ${displayNameOf(other.name)}`,
        exact: true,
      }),
    ).toHaveText("+");
    await expect(
      rowIn(joinedList(admin.page), joined.name).getByRole("button", {
        name: `Togli ${displayNameOf(joined.name)}`,
        exact: true,
      }),
    ).toHaveText("×");
    await expect(removeButton(admin.page, admin.name)).toHaveCount(0);
    await expect(addButton(admin.page, joined.name)).toHaveCount(0);
    await expectTarget(addButton(admin.page, other.name), "«+»");
    await expectTarget(removeButton(admin.page, joined.name), "«×»");
    await expectNoHorizontalScroll(admin.page);

    // «+»: one POST /players, the row passes among the players.
    const added = admin.page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === `/api/drafts/${draftId}/players`,
    );
    await addButton(admin.page, other.name).click();
    expect((await added).status()).toBe(200);
    await expect(rowIn(joinedList(admin.page), other.name)).toBeVisible();
    await expect(rowIn(notJoinedList(admin.page), other.name)).toHaveCount(0);
    await expect(removeButton(admin.page, other.name)).toBeVisible();
    await expect(joinedCounter(admin.page, 3)).toBeVisible();
    expect(await joinedIds(admin.page, draftId)).toEqual(
      [admin.userId, joined.userId, other.userId].sort(),
    );

    // «×»: one DELETE /players/:userId, the row goes back.
    const removed = admin.page.waitForResponse(
      (r) =>
        r.request().method() === "DELETE" &&
        new URL(r.url()).pathname ===
          `/api/drafts/${draftId}/players/${joined.userId}`,
    );
    await removeButton(admin.page, joined.name).click();
    expect((await removed).status()).toBe(200);
    await expect(rowIn(joinedList(admin.page), joined.name)).toHaveCount(0);
    await expect(rowIn(notJoinedList(admin.page), joined.name)).toBeVisible();
    await expect(addButton(admin.page, joined.name)).toBeVisible();
    await expect(joinedCounter(admin.page, 2)).toBeVisible();
    expect(await joinedIds(admin.page, draftId)).toEqual(
      [admin.userId, other.userId].sort(),
    );

    // The server keeps it: the same after a reload.
    await openLobby(admin.page, draftId);
    await expect(rowIn(joinedList(admin.page), other.name)).toBeVisible();
    await expect(rowIn(notJoinedList(admin.page), joined.name)).toBeVisible();
    await expectNoHorizontalScroll(admin.page);
  });

  test("M10-T38-AC4: the tapped button is disabled while the request runs", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t38_ac4busy",
      members: 1,
      joinedMembers: 0,
    });
    const [other] = lobby.members as [(typeof lobby.members)[0]];
    const { draftId, admin } = lobby;
    await openLobby(admin.page, draftId);

    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    await admin.page.route(playersApiPattern(draftId), async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      posts += 1;
      await held;
      await route.continue();
    });

    await addButton(admin.page, other.name).click();
    await expect(addButton(admin.page, other.name)).toBeDisabled();
    await addButton(admin.page, other.name).click({ force: true });
    release();
    await expect(removeButton(admin.page, other.name)).toBeVisible();
    expect(posts).toBe(1);
  });

  test("M10-T38-AC4: an error shows «Non è stato possibile aggiornare i giocatori. Riprova.» as an alert", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t38_ac4err",
      members: 2,
      joinedMembers: 1,
    });
    const [joined, other] = lobby.members as [
      (typeof lobby.members)[0],
      (typeof lobby.members)[0],
    ];
    const { draftId, admin } = lobby;
    await openLobby(admin.page, draftId);
    await admin.page.route(playersApiPattern(draftId), async (route) => {
      const method = route.request().method();
      if (method !== "POST" && method !== "DELETE") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });

    await addButton(admin.page, other.name).click();
    await expect(
      admin.page.getByRole("alert").filter({ hasText: ERROR_TEXT }),
    ).toBeVisible();
    // Nothing moved.
    await expect(rowIn(notJoinedList(admin.page), other.name)).toBeVisible();
    await expect(addButton(admin.page, other.name)).toBeEnabled();

    await removeButton(admin.page, joined.name).click();
    await expect(
      admin.page.getByRole("alert").filter({ hasText: ERROR_TEXT }),
    ).toBeVisible();
    await expect(rowIn(joinedList(admin.page), joined.name)).toBeVisible();
    await expectNoHorizontalScroll(admin.page);
  });
});

// ---- AC5 ----------------------------------------------------------------------

test.describe("M10-T38 who sees the controls", () => {
  test("M10-T38-AC5: a member who is not the admin sees the lobby as before, without «+», «×» or the not joined list", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t38_ac5member",
      members: 2,
      joinedMembers: 1,
    });
    const [joined, other] = lobby.members as [
      (typeof lobby.members)[0],
      (typeof lobby.members)[0],
    ];
    const { draftId, admin } = lobby;
    // Control: in the same lobby the admin does see the controls.
    await openLobby(admin.page, draftId);
    await expect(addButton(admin.page, other.name)).toBeVisible();
    await expect(removeButton(admin.page, joined.name)).toBeVisible();

    for (const viewer of [joined, other]) {
      await openLobby(viewer.page, draftId);
      await expect(joinedCounter(viewer.page, 2)).toBeVisible();
      await expect(
        viewer.page.getByRole("listitem").filter({
          hasText: displayNameOf(admin.name),
        }),
      ).toBeVisible();
      await expect(
        viewer.page.getByRole("button", {
          name: viewer === joined ? "Ritirati" : "Partecipa",
          exact: true,
        }),
      ).toBeVisible();
      await expect(anyAddOrRemove(viewer.page)).toHaveCount(0);
      await expect(notJoinedList(viewer.page)).toHaveCount(0);
      await expect(viewer.page.getByRole("button", { name: "+" })).toHaveCount(
        0,
      );
      await expect(viewer.page.getByRole("button", { name: "×" })).toHaveCount(
        0,
      );
      await expectNoHorizontalScroll(viewer.page);
    }
  });

  test("M10-T38-AC5: after the start nobody sees «+», «×» or the not joined list", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t38_ac5started",
      members: 2,
      joinedMembers: 1,
    });
    const [joined, other] = lobby.members as [
      (typeof lobby.members)[0],
      (typeof lobby.members)[0],
    ];
    const { draftId, admin } = lobby;
    // Control: before the start the admin sees the controls.
    await openLobby(admin.page, draftId);
    await expect(addButton(admin.page, other.name)).toBeVisible();
    await startDraftViaApi(admin.page, draftId);

    for (const viewer of [admin, joined, other]) {
      await viewer.page.goto(`/d/${draftId}`);
      await expect(viewer.page.locator('[aria-label="Tavolo"]')).toBeVisible();
      await expect(anyAddOrRemove(viewer.page)).toHaveCount(0);
      await expect(notJoinedList(viewer.page)).toHaveCount(0);
      await expectNoHorizontalScroll(viewer.page);
    }
  });
});
