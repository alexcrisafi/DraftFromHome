import type {
  BrowserContext,
  Locator,
  Page,
  Response,
  Route,
} from "@playwright/test";
import {
  AVATAR_FAKE_HEADER,
  AVATAR_IMAGE_HOST_PATTERN,
  avatarUrlOf,
  displayNameOf,
  expect,
  pickViaApi,
  seedLobbyDraft,
  seedRunningDraft,
  test,
  type RunningDraft,
  type SeededPlayer,
} from "./fixtures";

// Acceptance tests for M10-T21, Playwright project "dev": Discord avatars
// instead of the initials (D-078, DEV-020, A-074; M10-T21-AC1 to AC4). The
// drafts are seeded through the API (fixtures.ts): no request leaves
// localhost, the avatars come from routeAvatarImages.
//
// Fake contract (fakes/src/users.ts): fakeDiscordProfile(name).avatar is a
// deterministic 32-hex hash for names that start with FAKE_AVATAR_PREFIX
// ("avatar"), null otherwise. avatarUrlOf(name) (fixtures.ts) is then
// https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=128.
//
// UI contract:
// - Avatar({ name, url }): <span class="avatar" aria-hidden="true"> keeps
//   the initials as text; with an https URL of cdn.discordapp.com that has
//   not failed it also holds
//   <img class="avatar-img" src={url} alt="" referrerpolicy="no-referrer">
//   covering the inside of the circle, round. On an error the img goes away
//   and the initials show (no broken image icon).
// - Used for the seats of the table (/d/<id> running: [data-seat] inside
//   aria-label «Tavolo», `.seat-avatar > .avatar`), the players of the
//   lobby (/d/<id> in lobby, section «Iscritti», li.member), the members
//   of the playgroup (/g/<id>, section «Membri», li.member) and the header
//   (.header, A-074).
// - The seat's accessible name does not change (M10-T10-AC5, M10-T13-AC5).
// - A-074: the photo of an unlit seat is grayscale (CSS filter on the img
//   or on the circle); a lit seat's photo is not.
// - No layout shift between initials and image; at 390×844 no horizontal
//   scroll.

// Seeding, plus a first load that may wait seconds for the local D1 lock.
test.describe.configure({ timeout: 90_000 });

const PHONE_WIDTH = 390;

// ---- Locators ---------------------------------------------------------------

function tableOf(page: Page): Locator {
  return page.locator('[aria-label="Tavolo"]');
}

function seatOf(page: Page, seatNo: number): Locator {
  return tableOf(page).locator(`[data-seat="${seatNo}"]`);
}

function seatAvatar(page: Page, seatNo: number): Locator {
  return seatOf(page, seatNo).locator(".avatar");
}

function memberRow(page: Page, name: string): Locator {
  return page.locator("li.member").filter({ hasText: displayNameOf(name) });
}

function headerAvatar(page: Page): Locator {
  return page.locator(".header .avatar");
}

function playerAt(run: RunningDraft, index: number): SeededPlayer {
  const player = run.players[index];
  if (player === undefined) {
    throw new Error(`missing player ${index}`);
  }
  return player;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---- Routes -----------------------------------------------------------------

// Page routes are never removed: after each test every handler still running
// is awaited, then the handlers only fall back (as in m10-t23).
let closing = false;
const running = new Set<Promise<void>>();

test.beforeEach(() => {
  closing = false;
});

test.afterEach(async () => {
  closing = true;
  while (running.size > 0) {
    await Promise.allSettled([...running]);
  }
});

async function routeAvatars(
  page: Page,
  handler: (route: Route) => Promise<void>,
): Promise<void> {
  await page.route(AVATAR_IMAGE_HOST_PATTERN, async (route) => {
    if (closing) {
      await route.fallback();
      return;
    }
    const run = handler(route);
    running.add(run);
    try {
      await run;
    } finally {
      running.delete(run);
    }
  });
}

// Every avatar answers 404 while `state.fail` is true.
async function failAvatars(page: Page, state: { fail: boolean }) {
  await routeAvatars(page, async (route) => {
    if (state.fail) {
      await route.fulfill({ status: 404, body: "not found" });
      return;
    }
    await route.fallback();
  });
}

// Every avatar waits until release() before reaching routeAvatarImages.
async function holdAvatars(page: Page): Promise<() => void> {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await routeAvatars(page, async (route) => {
    await gate;
    await route.fallback();
  });
  return release;
}

// ---- Pages ------------------------------------------------------------------

// Without waiting for the load event: a held image would block it.
async function openPage(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

async function openTable(page: Page, draftId: string): Promise<void> {
  await openPage(page, `/d/${draftId}`);
  await expect(tableOf(page).locator("[data-seat]").first()).toBeVisible({
    timeout: 25_000,
  });
}

async function openLobby(page: Page, draftId: string): Promise<void> {
  await openPage(page, `/d/${draftId}`);
  await expect(
    page.getByRole("heading", { name: "Iscritti", exact: true }),
  ).toBeVisible({ timeout: 25_000 });
}

async function openGroup(page: Page, groupId: string): Promise<void> {
  await openPage(page, `/g/${groupId}`);
  await expect(
    page.getByRole("heading", { name: /^Membri/ }).first(),
  ).toBeVisible({ timeout: 25_000 });
}

// ---- Geometry and style -----------------------------------------------------

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("element without a box");
  }
  return box;
}

// The e2e tsconfig has no DOM types: the page globals are typed by hand.
type Rect = { left: number; top: number; width: number; height: number };
type ProbeElement = {
  getBoundingClientRect(): Rect;
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  clientHeight: number;
};
type ImageElement = ProbeElement & { complete: boolean; naturalWidth: number };
type StyleWindow = {
  getComputedStyle(target: unknown): {
    getPropertyValue(property: string): string;
  };
};

async function computedStyle(
  locator: Locator,
  property: string,
): Promise<string> {
  return locator.evaluate(
    (element, name) =>
      (globalThis as unknown as StyleWindow)
        .getComputedStyle(element)
        .getPropertyValue(name),
    property,
  );
}

// The inside of the circle (inside its border), in page coordinates.
async function innerBoxOf(avatar: Locator): Promise<Box> {
  return avatar.evaluate((node) => {
    const element = node as unknown as ProbeElement;
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left + element.clientLeft,
      y: rect.top + element.clientTop,
      width: element.clientWidth,
      height: element.clientHeight,
    };
  });
}

async function isLoaded(image: Locator): Promise<boolean> {
  return image.evaluate((node) => {
    const element = node as unknown as ImageElement;
    return element.complete && element.naturalWidth > 0;
  });
}

function isRound(radius: string, box: Box): boolean {
  const value = parseFloat(radius);
  if (Number.isNaN(value)) {
    return false;
  }
  if (radius.trim().endsWith("%")) {
    return value >= 50;
  }
  return value >= Math.min(box.width, box.height) / 2 - 0.5;
}

function expectSameBox(actual: Box, expected: Box, what: string): void {
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(
      Math.abs(actual[key] - expected[key]),
      `${what}: ${key}`,
    ).toBeLessThanOrEqual(1);
  }
}

// The avatar photo of the contract inside `avatar`: the expected src, loaded,
// decorative, covering the circle, round.
async function expectPhoto(
  avatar: Locator,
  url: string | null,
  what: string,
): Promise<void> {
  expect(url, `${what}: the fake user has an avatar`).not.toBeNull();
  await expect(avatar, what).toHaveAttribute("aria-hidden", "true");
  const image = avatar.locator("img");
  await expect(image, `${what}: one img in the circle`).toHaveCount(1);
  await expect(image).toHaveAttribute("src", url as string);
  await expect(image).toHaveAttribute("alt", "");
  await expect
    .poll(() => isLoaded(image), { message: `${what}: image loaded` })
    .toBe(true);
  await expect(image).toBeVisible();

  // Same circle, same size: the photo fills the inside of the circle.
  const imageBox = await boxOf(image);
  expectSameBox(imageBox, await innerBoxOf(avatar), `${what}: photo box`);

  // Round: the img itself, or the circle clipping it.
  const imageRound = isRound(
    await computedStyle(image, "border-top-left-radius"),
    imageBox,
  );
  const clipped =
    (await computedStyle(avatar, "overflow")) !== "visible" &&
    isRound(
      await computedStyle(avatar, "border-top-left-radius"),
      await boxOf(avatar),
    );
  expect(imageRound || clipped, `${what}: the photo is round`).toBe(true);
}

// The initials as today: text in the circle, no img.
async function expectInitials(avatar: Locator, what: string): Promise<void> {
  await expect(avatar, what).toBeVisible();
  await expect(avatar.locator("img"), `${what}: no img`).toHaveCount(0);
  await expect(avatar, `${what}: initials`).toHaveText(/^\S{1,2}$/);
}

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate<number[]>(
    "[document.documentElement.scrollWidth, document.body.scrollWidth]",
  );
  for (const width of widths) {
    expect(width).toBeLessThanOrEqual(PHONE_WIDTH);
  }
}

async function hasGrayscale(locator: Locator): Promise<boolean> {
  const filter = await computedStyle(locator, "filter");
  const match = /grayscale\(([^)]*)\)/.exec(filter);
  if (match === null) {
    return false;
  }
  const raw = (match[1] ?? "").trim();
  const value =
    raw === "" ? 1 : parseFloat(raw) / (raw.endsWith("%") ? 100 : 1);
  return value > 0;
}

async function photoIsGrayscale(avatar: Locator): Promise<boolean> {
  return (
    (await hasGrayscale(avatar.locator("img"))) || (await hasGrayscale(avatar))
  );
}

async function seatBoxes(page: Page, seatNos: number[]): Promise<Box[]> {
  const boxes: Box[] = [];
  for (const seatNo of seatNos) {
    const seat = seatOf(page, seatNo);
    boxes.push(await boxOf(seat));
    boxes.push(await boxOf(seat.locator(".seat-avatar")));
    boxes.push(await boxOf(seat.locator(".avatar")));
  }
  return boxes;
}

async function seedTable(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
  players: number,
): Promise<RunningDraft> {
  return seedRunningDraft({
    page,
    openContext,
    prefix,
    players,
    packsPerPlayer: 1,
    packSize: 5,
    picksPerPass: 1,
  });
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T21 Discord avatars", () => {
  test("M10-T21-AC1: the seats of the table show the Discord avatar in the same circle, from the CDN URL at size 128", async ({
    page,
    openContext,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21s", 3);
    const viewer = playerAt(run, 0);
    const view = viewer.page;
    await openTable(view, run.draftId);

    for (const player of run.players) {
      const url = avatarUrlOf(player.name);
      expect(url ?? "null").toMatch(
        /^https:\/\/cdn\.discordapp\.com\/avatars\/\d+\/[0-9a-f]{32}\.png\?size=128$/,
      );
      await expectPhoto(
        seatAvatar(view, player.seatNo),
        url,
        `seat ${player.seatNo}`,
      );
    }
    await expectPhoto(headerAvatar(view), avatarUrlOf(viewer.name), "header");
    await expectNoHorizontalScroll(view);

    await view.screenshot({
      path: "test-results/m10-t21-ac1-table.png",
      fullPage: true,
    });
  });

  test("M10-T21-AC1: the players of the lobby and the members of the playgroup show the Discord avatar", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "avatar_t21l",
      members: 2,
      joinedMembers: 1,
    });
    const joined = lobby.members[0];
    const notJoined = lobby.members[1];
    if (joined === undefined || notJoined === undefined) {
      throw new Error("missing members");
    }

    await openLobby(page, lobby.draftId);
    for (const person of [lobby.admin, joined]) {
      await expectPhoto(
        memberRow(page, person.name).locator(".avatar"),
        avatarUrlOf(person.name),
        `lobby player ${person.name}`,
      );
    }
    await expectPhoto(
      headerAvatar(page),
      avatarUrlOf(lobby.admin.name),
      "header",
    );
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: "test-results/m10-t21-ac1-lobby.png",
      fullPage: true,
    });

    await openGroup(page, lobby.groupId);
    for (const person of [lobby.admin, joined, notJoined]) {
      await expectPhoto(
        memberRow(page, person.name).locator(".avatar"),
        avatarUrlOf(person.name),
        `group member ${person.name}`,
      );
    }
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: "test-results/m10-t21-ac1-group.png",
      fullPage: true,
    });
  });

  test("M10-T21-AC1 (A-074): an unlit seat's photo is grayscale, a lit seat's photo is not", async ({
    page,
    openContext,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21g", 3);
    const viewer = playerAt(run, 0);
    const picker = playerAt(run, 1);
    // The picker passes the pack on: its seat has no pack and is unlit.
    await pickViaApi(picker.page, run.draftId);
    const view = viewer.page;
    await openTable(view, run.draftId);

    const unlit = seatOf(view, picker.seatNo);
    await expect(unlit).toHaveAttribute("data-lit", "false");
    await expectPhoto(
      seatAvatar(view, picker.seatNo),
      avatarUrlOf(picker.name),
      "unlit seat",
    );
    expect(
      await photoIsGrayscale(seatAvatar(view, picker.seatNo)),
      "unlit seat photo grayscale",
    ).toBe(true);

    const lit = seatOf(view, viewer.seatNo);
    await expect(lit).toHaveAttribute("data-lit", "true");
    await expectPhoto(
      seatAvatar(view, viewer.seatNo),
      avatarUrlOf(viewer.name),
      "lit seat",
    );
    expect(
      await photoIsGrayscale(seatAvatar(view, viewer.seatNo)),
      "lit seat photo grayscale",
    ).toBe(false);

    await view.screenshot({
      path: "test-results/m10-t21-a074-unlit.png",
      fullPage: true,
    });
  });

  // ---- AC2 ------------------------------------------------------------------

  test("M10-T21-AC2: without an avatar the seats, the lobby players, the playgroup members and the header show the initials, no img", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "plain_t21l",
      members: 1,
      joinedMembers: 1,
    });
    const member = lobby.members[0];
    if (member === undefined) {
      throw new Error("missing member");
    }
    for (const person of [lobby.admin, member]) {
      expect(
        avatarUrlOf(person.name),
        `${person.name} has no avatar`,
      ).toBeNull();
    }

    await openLobby(page, lobby.draftId);
    for (const person of [lobby.admin, member]) {
      await expectInitials(
        memberRow(page, person.name).locator(".avatar"),
        `lobby player ${person.name}`,
      );
    }
    await expectInitials(headerAvatar(page), "header");

    await openGroup(page, lobby.groupId);
    for (const person of [lobby.admin, member]) {
      await expectInitials(
        memberRow(page, person.name).locator(".avatar"),
        `group member ${person.name}`,
      );
    }

    const run = await seedTable(page, openContext, "plain_t21s", 2);
    const view = playerAt(run, 0).page;
    await openTable(view, run.draftId);
    for (const player of run.players) {
      await expectInitials(
        seatAvatar(view, player.seatNo),
        `seat ${player.seatNo}`,
      );
    }
  });

  test("M10-T21-AC2: when the image does not load the initials show, with no broken image", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "avatar_t21f",
      members: 1,
      joinedMembers: 1,
    });
    const member = lobby.members[0];
    if (member === undefined) {
      throw new Error("missing member");
    }
    const failures: string[] = [];
    page.on("response", (response: Response) => {
      if (response.url().startsWith("https://cdn.discordapp.com/avatars/")) {
        failures.push(`${response.status()} ${response.url()}`);
      }
    });
    await failAvatars(page, { fail: true });

    await openLobby(page, lobby.draftId);
    // The browser asked for the avatar and got the 404.
    await expect
      .poll(() => failures.length, { message: "avatar requests answered" })
      .toBeGreaterThan(0);
    expect(failures.every((line) => line.startsWith("404 "))).toBe(true);
    for (const person of [lobby.admin, member]) {
      await expectInitials(
        memberRow(page, person.name).locator(".avatar"),
        `lobby player ${person.name}`,
      );
    }
    await expectInitials(headerAvatar(page), "header");

    await openGroup(page, lobby.groupId);
    for (const person of [lobby.admin, member]) {
      await expectInitials(
        memberRow(page, person.name).locator(".avatar"),
        `group member ${person.name}`,
      );
    }

    await page.screenshot({
      path: "test-results/m10-t21-ac2-failed.png",
      fullPage: true,
    });
  });

  test("M10-T21-AC2: a seat whose image does not load shows the initials", async ({
    page,
    openContext,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21x", 2);
    const view = playerAt(run, 0).page;
    const failed = new Set<string>();
    view.on("response", (response: Response) => {
      if (
        response.url().startsWith("https://cdn.discordapp.com/avatars/") &&
        response.status() === 404
      ) {
        failed.add(response.url());
      }
    });
    await failAvatars(view, { fail: true });
    await openTable(view, run.draftId);
    // Every seat asked for its photo and got the 404.
    const urls = run.players.map((player) => avatarUrlOf(player.name));
    await expect
      .poll(
        () => urls.filter((url) => url !== null && failed.has(url)).length,
        {
          message: "every seat's avatar answered 404",
        },
      )
      .toBe(run.players.length);
    for (const player of run.players) {
      await expectInitials(
        seatAvatar(view, player.seatNo),
        `seat ${player.seatNo}`,
      );
    }
  });

  // ---- AC3 ------------------------------------------------------------------

  test('M10-T21-AC3: the photo is decorative (alt="" inside aria-hidden) and the seat\'s accessible name does not change', async ({
    page,
    openContext,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21a", 3);
    const viewer = playerAt(run, 0);
    const picker = playerAt(run, 1);
    await pickViaApi(picker.page, run.draftId);
    const view = viewer.page;
    const avatars = { fail: true };
    await failAvatars(view, avatars);

    const ownName = new RegExp(
      `^${escapeRegExp(displayNameOf(viewer.name))} \\(tu\\), di turno`,
    );
    const pickerName = `${displayNameOf(picker.name)}, ha scelto`;

    // Without the photo (it does not load): the names of M10-T13-AC5.
    await openTable(view, run.draftId);
    await expectInitials(seatAvatar(view, picker.seatNo), "picker seat");
    await expect(seatOf(view, picker.seatNo)).toHaveAccessibleName(pickerName);
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(ownName);

    // With the photo: the same names, the img has no role.
    avatars.fail = false;
    await openTable(view, run.draftId);
    for (const player of run.players) {
      const avatar = seatAvatar(view, player.seatNo);
      await expectPhoto(
        avatar,
        avatarUrlOf(player.name),
        `seat ${player.seatNo}`,
      );
      await expect(avatar.locator("img")).toHaveAttribute("alt", "");
      await expect(seatOf(view, player.seatNo).getByRole("img")).toHaveCount(0);
    }
    await expect(seatOf(view, picker.seatNo)).toHaveAccessibleName(pickerName);
    await expect(seatOf(view, viewer.seatNo)).toHaveAccessibleName(ownName);
  });

  // ---- AC4 ------------------------------------------------------------------

  test("M10-T21-AC4: the avatars come from the local fake, no request reaches the real CDN", async ({
    page,
    openContext,
    networkGuard,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21n", 2);
    const view = playerAt(run, 0).page;
    const served: { url: string; fake: string | undefined }[] = [];
    view.on("response", (response: Response) => {
      if (response.url().startsWith("https://cdn.discordapp.com/")) {
        served.push({
          url: response.url(),
          fake: response.headers()[AVATAR_FAKE_HEADER],
        });
      }
    });

    await openTable(view, run.draftId);
    for (const player of run.players) {
      await expectPhoto(
        seatAvatar(view, player.seatNo),
        avatarUrlOf(player.name),
        `seat ${player.seatNo}`,
      );
    }
    expect(served.length, "avatar requests").toBeGreaterThan(0);
    for (const answer of served) {
      expect(answer.fake, `served by routeAvatarImages: ${answer.url}`).toBe(
        "1",
      );
    }
    expect(networkGuard.blocked, "requests outside localhost").toEqual([]);
  });

  test("M10-T21-AC4: at 390×844 nothing moves between the initials and the photo, no horizontal scroll", async ({
    page,
    openContext,
  }) => {
    const run = await seedTable(page, openContext, "avatar_t21m", 3);
    const view = playerAt(run, 0).page;
    const seatNos = run.players.map((player) => player.seatNo);
    const release = await holdAvatars(view);
    try {
      await openTable(view, run.draftId);
      // The photos are on hold: the initials show.
      for (const seatNo of seatNos) {
        await expect(seatAvatar(view, seatNo)).toHaveText(/^\S{1,2}$/);
      }
      const before = await seatBoxes(view, seatNos);
      const headerBefore = await boxOf(headerAvatar(view));
      await expectNoHorizontalScroll(view);

      release();
      for (const player of run.players) {
        await expectPhoto(
          seatAvatar(view, player.seatNo),
          avatarUrlOf(player.name),
          `seat ${player.seatNo}`,
        );
      }
      const after = await seatBoxes(view, seatNos);
      expect(after).toHaveLength(before.length);
      after.forEach((box, i) => {
        const prior = before[i];
        if (prior === undefined) {
          throw new Error(`missing box ${i}`);
        }
        expectSameBox(box, prior, `box ${i} (seat, seat-avatar, avatar)`);
      });
      expectSameBox(
        await boxOf(headerAvatar(view)),
        headerBefore,
        "header avatar",
      );
      await expectNoHorizontalScroll(view);
    } finally {
      release();
    }
  });
});
