import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  displayNameOf,
  expect,
  loginAs,
  test,
  uniqueUserName,
} from "./fixtures";

// Acceptance tests for M2-T5, Playwright project "dev": login and group
// screens on a phone (requirements: Accesso, Gruppi e ruoli, Interfaccia;
// D-020, D-031, D-035, D-038, DEV-004, DEV-006).
//
// UI contract (texts in Italian):
// - Home: the display name of the user; the user's groups as links. A
//   playgroup is created from the ☰ menu (D-065, M10-T15): the button
//   «Menu» opens the dialog «Menu», its link «Crea playgroup» opens the page
//   /gruppi/nuovo with the field «Nome del playgroup», and the button «Crea»
//   creates the playgroup and opens /g/<id>.
// - Group page /g/<id>: the group name as a heading; the members as list
//   items, the owner with «proprietario»; data-testid="channel-status" with
//   data-linked="true|false" and «Collegato» / «Da collegare»; a
//   «Crea link d'invito» button, then data-testid="invite-url" (an input or
//   a text element) and a «Copia link» button that shows «Link copiato».
// - Invite page /invite/<token>: without a session a «Entra con Discord»
//   link; with a session a «Unisciti al playgroup» button. A bad invite shows
//   «Invito non valido o scaduto».
//
// The e2e database is reset before the dev server starts (D-038). Users get
// unique names, except `fake-user`, the fixed user of the Discord fake: only
// one test logs in as it.

const BASE_URL = "http://localhost:5173";
const PHONE_WIDTH = 390;
const UUID_PATH =
  /\/g\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INVITE_URL_PATTERN =
  /^http:\/\/localhost:5173\/invite\/[A-Za-z0-9_-]{43}$/;
const FAKE_DISCORD_USER = "fake-user";

type GroupView = { id: string; name: string; ownerUserId: string };
type InviteView = { token: string; url: string; expiresAt: number };

function uniqueGroupName(): string {
  return `Gruppo ${crypto.randomUUID().slice(0, 8)}`;
}

// ---- API through the page session -----------------------------------------

async function createGroupViaApi(page: Page, name: string): Promise<GroupView> {
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status()).toBe(201);
  return (await res.json()) as GroupView;
}

async function createInviteViaApi(
  page: Page,
  groupId: string,
): Promise<InviteView> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(res.status()).toBe(201);
  return (await res.json()) as InviteView;
}

async function joinViaApi(page: Page, token: string): Promise<void> {
  const res = await page.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(res.status()).toBe(200);
}

async function revokeViaApi(
  page: Page,
  groupId: string,
  token: string,
): Promise<void> {
  const res = await page.request.delete(
    `/api/groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(token)}`,
  );
  expect(res.status()).toBe(204);
}

async function meViaApi(page: Page): Promise<Record<string, unknown>> {
  const res = await page.request.get("/api/me");
  expect(res.status()).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

// ---- Page helpers -----------------------------------------------------------

function pathnameOf(page: Page): string {
  return new URL(page.url()).pathname;
}

function memberItem(page: Page, name: string): Locator {
  return page.getByRole("listitem").filter({ hasText: displayNameOf(name) });
}

async function expectMembers(page: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await expect(memberItem(page, name)).toBeVisible();
  }
}

// No horizontal scroll at the phone width.
async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
}

// The invite URL shown on the page: the value of an input or textarea, or
// the text of any other element.
async function readInviteUrl(page: Page): Promise<string> {
  const field = page.locator(
    'input[data-testid="invite-url"], textarea[data-testid="invite-url"]',
  );
  if ((await field.count()) > 0) {
    return (await field.inputValue()).trim();
  }
  return ((await page.getByTestId("invite-url").textContent()) ?? "").trim();
}

// ---- AC1 ------------------------------------------------------------------

test.describe("M2-T5 create a group", () => {
  test("M2-T5-AC1: on a phone a user logs in, creates a playgroup from the menu and its page, and copies the invite link", async ({
    page,
    context,
  }) => {
    const user = uniqueUserName("ac1");
    const groupName = uniqueGroupName();

    await loginAs(page, user);
    expect(page.viewportSize()).toEqual({ width: PHONE_WIDTH, height: 844 });
    await expect(page.getByText(displayNameOf(user)).first()).toBeVisible();
    await expectFitsPhoneWidth(page);

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Menu", exact: true });
    await expect(menu).toBeVisible();
    await menu
      .getByRole("link", { name: "Crea playgroup", exact: true })
      .click();
    await expect(page).toHaveURL(/\/gruppi\/nuovo$/);
    await expect(menu).toBeHidden();
    await expectFitsPhoneWidth(page);
    const main = page.getByRole("main");
    await main
      .getByRole("textbox", { name: "Nome del playgroup", exact: true })
      .fill(groupName);
    await main.getByRole("button", { name: "Crea", exact: true }).click();

    await expect(page).toHaveURL(UUID_PATH);
    const groupPath = pathnameOf(page);
    await expect(page.getByRole("heading", { name: groupName })).toBeVisible();

    await page.getByRole("button", { name: /^Crea link d['’]invito$/ }).click();
    await expect(page.getByTestId("invite-url")).toBeVisible();
    await expect.poll(() => readInviteUrl(page)).toMatch(INVITE_URL_PATTERN);
    const inviteUrl = await readInviteUrl(page);

    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: BASE_URL,
    });
    await page.getByRole("button", { name: "Copia link" }).click();
    await expect(page.getByText("Link copiato")).toBeVisible();
    const copied = await page.evaluate<string>(
      "navigator.clipboard.readText()",
    );
    expect(copied).toBe(inviteUrl);

    await expectFitsPhoneWidth(page);
    await page.screenshot({
      path: "test-results/m2-t5-ac1-group.png",
      fullPage: true,
    });

    await page.goto("/");
    const groupLink = page.getByRole("link", { name: groupName });
    await expect(groupLink).toBeVisible();
    await expect(groupLink).toHaveAttribute("href", groupPath);
    await expectFitsPhoneWidth(page);
    await page.screenshot({
      path: "test-results/m2-t5-ac1-home.png",
      fullPage: true,
    });
  });
});

// ---- AC2 ------------------------------------------------------------------

test.describe("M2-T5 join from an invite link", () => {
  test("M2-T5-AC2: a second user opens the link, logs in and joins", async ({
    page,
    openContext,
  }) => {
    const owner = uniqueUserName("alice_x");
    await loginAs(page, owner);
    const group = await createGroupViaApi(page, uniqueGroupName());
    const invite = await createInviteViaApi(page, group.id);
    const invitePath = `/invite/${invite.token}`;

    const guest = await (await openContext()).newPage();
    const visited: string[] = [];
    guest.on("request", (request) => {
      visited.push(new URL(request.url()).pathname);
    });

    await guest.goto(invitePath);
    const loginLink = guest.getByRole("link", { name: "Entra con Discord" });
    await expect(loginLink).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Unisciti al playgroup" }),
    ).toHaveCount(0);

    // The fake Discord logs in as fake-user, then the app resumes the invite.
    await loginLink.click();
    const joinButton = guest.getByRole("button", {
      name: "Unisciti al playgroup",
    });
    await expect(joinButton).toBeVisible();
    expect(pathnameOf(guest)).toBe(invitePath);
    expect(visited).toContain("/auth/discord/login");
    expect(visited).toContain("/__fakes/discord/oauth2/authorize");
    expect(visited).toContain("/auth/discord/callback");
    expect((await meViaApi(guest)).username).toBe(FAKE_DISCORD_USER);

    await joinButton.click();
    await expect(guest).toHaveURL(new RegExp(`/g/${group.id}$`));
    await expectMembers(guest, [owner, FAKE_DISCORD_USER]);
  });

  test("M2-T5-AC2: a logged-in user joins from the link directly", async ({
    page,
    openContext,
  }) => {
    const owner = uniqueUserName("ac2_owner");
    const member = uniqueUserName("ac2_member");
    await loginAs(page, owner);
    const group = await createGroupViaApi(page, uniqueGroupName());
    const invite = await createInviteViaApi(page, group.id);

    const guest = await (await openContext()).newPage();
    await loginAs(guest, member);
    await guest.goto(`/invite/${invite.token}`);
    await expect(
      guest.getByRole("link", { name: "Entra con Discord" }),
    ).toHaveCount(0);
    await guest.getByRole("button", { name: "Unisciti al playgroup" }).click();

    await expect(guest).toHaveURL(new RegExp(`/g/${group.id}$`));
    await expectMembers(guest, [owner, member]);
    await expectFitsPhoneWidth(guest);

    // The owner sees the new member too.
    await page.goto(`/g/${group.id}`);
    await expectMembers(page, [owner, member]);
  });

  test("M2-T5-AC2: an invalid invite shows Invito non valido o scaduto", async ({
    page,
    openContext,
  }) => {
    const owner = uniqueUserName("ac2_bad_owner");
    const member = uniqueUserName("ac2_bad_member");
    await loginAs(page, owner);
    const group = await createGroupViaApi(page, uniqueGroupName());
    const revoked = await createInviteViaApi(page, group.id);
    await revokeViaApi(page, group.id, revoked.token);

    const guest = await (await openContext()).newPage();
    await loginAs(guest, member);

    const unknownToken = "A".repeat(43);
    for (const token of [unknownToken, revoked.token]) {
      const invitePath = `/invite/${token}`;
      await guest.goto(invitePath);
      await guest
        .getByRole("button", { name: "Unisciti al playgroup" })
        .click();
      await expect(
        guest.getByText("Invito non valido o scaduto"),
      ).toBeVisible();
      expect(pathnameOf(guest)).toBe(invitePath);
    }

    // The member did not join.
    const res = await guest.request.get(`/api/groups/${group.id}`);
    expect(res.status()).toBe(404);
  });
});

// ---- AC3 ------------------------------------------------------------------

async function expectTimeZoneSentAfterLogin(
  page: Page,
  timezone: string,
  prefix: string,
): Promise<void> {
  const putMe = page.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      new URL(request.url()).pathname === "/api/me",
  );
  await loginAs(page, uniqueUserName(prefix));

  const request = await putMe;
  expect(request.postDataJSON()).toEqual({ timezone });
  const response = await request.response();
  expect(response?.status()).toBe(200);

  expect((await meViaApi(page)).timezone).toBe(timezone);
}

test.describe("M2-T5 time zone in New York", () => {
  test.use({ timezoneId: "America/New_York" });

  test("M2-T5-AC3: after login the browser sends its time zone to PUT /api/me", async ({
    page,
  }) => {
    await expectTimeZoneSentAfterLogin(page, "America/New_York", "ac3_ny");
  });
});

test.describe("M2-T5 time zone in Tokyo", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("M2-T5-AC3: after login the browser sends its time zone to PUT /api/me (Asia/Tokyo)", async ({
    page,
  }) => {
    await expectTimeZoneSentAfterLogin(page, "Asia/Tokyo", "ac3_tokyo");
  });
});

// ---- AC4 ------------------------------------------------------------------

async function groupWithMember(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  ownerPrefix: string,
  memberPrefix: string,
): Promise<{ group: GroupView; owner: string; member: string }> {
  const owner = uniqueUserName(ownerPrefix);
  const member = uniqueUserName(memberPrefix);
  await loginAs(page, owner);
  const group = await createGroupViaApi(page, uniqueGroupName());
  const invite = await createInviteViaApi(page, group.id);

  const memberPage = await (await openContext()).newPage();
  await loginAs(memberPage, member);
  await joinViaApi(memberPage, invite.token);
  return { group, owner, member };
}

test.describe("M2-T5 group page", () => {
  test("M2-T5-AC4: the group page shows the members and the channel to be linked", async ({
    page,
    openContext,
  }) => {
    const { group, owner, member } = await groupWithMember(
      page,
      openContext,
      "ac4_owner",
      "ac4_member",
    );

    await page.goto(`/g/${group.id}`);
    await expect(page.getByRole("heading", { name: group.name })).toBeVisible();
    await expectMembers(page, [owner, member]);
    await expect(memberItem(page, owner)).toContainText("proprietario");
    await expect(memberItem(page, member)).not.toContainText("proprietario");

    const channel = page.getByTestId("channel-status");
    await expect(channel).toHaveAttribute("data-linked", "false");
    await expect(channel).toContainText("Da collegare");
    await expectFitsPhoneWidth(page);
  });

  test("M2-T5-AC4: a linked channel shows Collegato", async ({
    page,
    openContext,
  }) => {
    const { group } = await groupWithMember(
      page,
      openContext,
      "ac4_linked_owner",
      "ac4_linked_member",
    );

    // Linking a channel comes in M5: patch the group view the page reads.
    let patched = 0;
    await page.route("**/api/groups/*", async (route, request) => {
      const { pathname } = new URL(request.url());
      if (
        request.method() !== "GET" ||
        pathname !== `/api/groups/${group.id}`
      ) {
        await route.fallback();
        return;
      }
      const response = await route.fetch();
      const view = (await response.json()) as Record<string, unknown>;
      patched += 1;
      await route.fulfill({
        response,
        json: { ...view, channel: { linked: true, status: "ok" } },
      });
    });

    await page.goto(`/g/${group.id}`);
    const channel = page.getByTestId("channel-status");
    await expect(channel).toHaveAttribute("data-linked", "true");
    await expect(channel).toContainText("Collegato");
    await expect(channel).not.toContainText("Da collegare");
    expect(patched).toBeGreaterThan(0);
  });
});
