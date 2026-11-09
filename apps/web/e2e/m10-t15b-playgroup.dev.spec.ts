import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  expect,
  loginAs,
  seedLobbyDraft,
  test,
  uniqueUserName,
  type SeededGroup,
  type SeededUser,
} from "./fixtures";

// Acceptance tests for M10-T15 part b, Playwright project "dev": «playgroup»
// in every text (D-069, A-066). No request leaves localhost; the Discord
// test message is read from the in-memory Discord fake.
//
// UI contract (texts in Italian):
// - No visible text (document.title, body.innerText) and no accessible name
//   or tooltip (aria-label, title, alt, placeholder) says «gruppo» or
//   «gruppi»: they say «playgroup», masculine and the same in the plural.
//   Names chosen by the users stay as they are: these tests use playgroup
//   names without the word, so every hit is a text of the app. Routes keep
//   «/gruppi/nuovo» (hrefs are not scanned).
// - Main texts (AC13): the home heading «I tuoi playgroup»; without
//   playgroups «Non sei ancora in un playgroup: crealo dal menu ☰ o apri un
//   link d'invito.»; the invite page h1 «Invito a un playgroup» and button
//   «Unisciti al playgroup»; the 404 h1 «Playgroup non trovato»; for a
//   member who is not the owner «Solo il proprietario del playgroup può
//   cambiare il canale.» (channel linked) and «Nessun canale collegato:
//   chiedi al proprietario del playgroup di collegarlo.» (no channel); the
//   Discord test message after linking «Canale collegato al playgroup **X**.
//   Qui arriveranno le notifiche dei draft.».
//
// The «←» back links are reworked in part c (D-073): here they only must not
// say «gruppo».

const PHONE_ZONE = "Europe/Rome";
// Seeding a draft through the API (cube import) takes a while.
const DRAFT_TIMEOUT_MS = 180_000;
const FAKE_TOKEN_PREFIX = "fake-webhook-token.";
// 32 random bytes in base64url, as the Worker makes them.
const INVITE_TOKEN_LENGTH = 43;
const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const FORBIDDEN = /grupp[oi]/i;

const HOME_HEADING = "I tuoi playgroup";
const EMPTY_HOME_TEXT =
  "Non sei ancora in un playgroup: crealo dal menu ☰ o apri un link d'invito.";
const JOIN_BUTTON = "Unisciti al playgroup";
const INVITE_TITLE = "Invito a un playgroup";
const NOT_FOUND_TITLE = "Playgroup non trovato";
const MEMBER_NOTE =
  "Solo il proprietario del playgroup può cambiare il canale.";
const MEMBER_NO_CHANNEL =
  "Nessun canale collegato: chiedi al proprietario del playgroup di collegarlo.";

function channelLinkedMessage(name: string): string {
  return `Canale collegato al playgroup **${name}**. Qui arriveranno le notifiche dei draft.`;
}

test.use({ timezoneId: PHONE_ZONE });

type GroupView = { id: string; name: string };
type StoredMessage = { webhook_id: string; content: string };

// ---- Data through the API ----------------------------------------------------

// A playgroup name without «gruppo» (the users' names are not checked).
function playgroupName(): string {
  return `Amici ${crypto.randomUUID().slice(0, 8)}`;
}

function randomInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(INVITE_TOKEN_LENGTH));
  return Array.from(bytes, (byte) => BASE64URL[byte % 64]).join("");
}

// A snowflake-like webhook id that no other test uses.
function newWebhookId(): string {
  const digits = crypto
    .getRandomValues(new Uint32Array(2))
    .reduce((text, n) => text + String(n).padStart(10, "0"), "");
  return `17${digits.slice(0, 17)}`;
}

async function meId(page: Page): Promise<string> {
  const res = await page.request.get("/api/me");
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { id: string }).id;
}

async function createGroupViaApi(
  page: Page,
  name = playgroupName(),
): Promise<GroupView> {
  const res = await page.request.post("/api/groups", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as GroupView;
}

async function createInviteViaApi(
  page: Page,
  groupId: string,
): Promise<string> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

async function joinViaApi(page: Page, token: string): Promise<void> {
  const res = await page.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(res.status(), await res.text()).toBe(200);
}

async function createDraftViaApi(page: Page, groupId: string): Promise<string> {
  const res = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/drafts`,
  );
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function newUser(
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<SeededUser> {
  const page = await (await openContext()).newPage();
  const name = uniqueUserName(prefix);
  await loginAs(page, name);
  return { page, name, userId: await meId(page) };
}

type Playgroup = {
  group: GroupView;
  owner: SeededUser;
  member: SeededUser;
};

// The owner (on `page`) creates a playgroup; a member joins it with an invite.
async function ownerAndMember(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<Playgroup> {
  const ownerName = uniqueUserName(`${prefix}_own`);
  await loginAs(page, ownerName);
  const owner = { page, name: ownerName, userId: await meId(page) };
  const group = await createGroupViaApi(page);
  const token = await createInviteViaApi(page, group.id);
  const member = await newUser(openContext, `${prefix}_mem`);
  await joinViaApi(member.page, token);
  return { group, owner, member };
}

function seededGroup(playgroup: Playgroup): SeededGroup {
  return {
    groupId: playgroup.group.id,
    admin: playgroup.owner,
    members: [playgroup.member],
  };
}

// Plan B as the owner: links the channel through the Discord fake.
async function linkWithPlanB(owner: Page, groupId: string): Promise<string> {
  const webhookId = newWebhookId();
  const token = FAKE_TOKEN_PREFIX + webhookId;
  const res = await owner.request.put(
    `/api/groups/${encodeURIComponent(groupId)}/webhook`,
    { data: { url: `https://discord.com/api/webhooks/${webhookId}/${token}` } },
  );
  expect(res.status(), await res.text()).toBe(200);
  return webhookId;
}

async function fakeMessages(
  page: Page,
  webhookId: string,
): Promise<StoredMessage[]> {
  const res = await page.request.get(
    `/__fakes/discord/messages?webhook_id=${encodeURIComponent(webhookId)}`,
  );
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as StoredMessage[];
}

// ---- Locators ---------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.getByRole("main");
}

function h1(page: Page): Locator {
  return mainOf(page).getByRole("heading", { level: 1 });
}

function loginLink(page: Page): Locator {
  return page.getByRole("link", { name: "Entra con Discord" });
}

function menuDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Menu", exact: true });
}

// ---- The scan ---------------------------------------------------------------

// Every text of the page a user can see or hear: the title, the rendered
// text of the body (lines) and the accessible names and tooltips given by
// attributes. The e2e tsconfig has no DOM types: the script is a string.
const COLLECT_TEXTS = `(() => {
  const out = [];
  out.push({ where: "document.title", text: document.title });
  for (const line of document.body.innerText.split("\\n")) {
    if (line.trim() !== "") out.push({ where: "text", text: line.trim() });
  }
  const attrs = ["aria-label", "title", "alt", "placeholder", "aria-description", "aria-roledescription", "aria-valuetext"];
  for (const element of document.querySelectorAll("*")) {
    for (const attr of attrs) {
      const value = element.getAttribute(attr);
      if (value !== null && value.trim() !== "") {
        out.push({ where: element.tagName.toLowerCase() + "[" + attr + "]", text: value.trim() });
      }
    }
  }
  return out;
})()`;

type Collected = { where: string; text: string };

// The page has loaded: `ready` is visible and nothing is loading in main.
async function settle(page: Page, ready: Locator): Promise<void> {
  await expect(ready).toBeVisible();
  await expect(mainOf(page).getByText("Caricamento…")).toHaveCount(0);
}

// No text, accessible name or tooltip of the page says «gruppo»/«gruppi».
// Soft: the test goes on, so one run lists the hits of every page.
async function expectNoGruppo(page: Page, label: string): Promise<void> {
  const texts = await page.evaluate<Collected[]>(COLLECT_TEXTS);
  expect(texts.length, `${label}: some text`).toBeGreaterThan(0);
  const hits = texts
    .filter((item) => FORBIDDEN.test(item.text))
    .map((item) => `${item.where}: ${item.text}`);
  expect.soft(hits, `${label} (${new URL(page.url()).pathname})`).toEqual([]);
}

async function visitAndScan(
  page: Page,
  path: string,
  ready: (page: Page) => Locator,
  label: string,
): Promise<void> {
  await page.goto(path);
  await settle(page, ready(page));
  await expectNoGruppo(page, label);
}

async function openMenu(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(menuDialog(page)).toBeVisible();
  await expect(
    menuDialog(page).getByRole("link", { name: "Home", exact: true }),
  ).toBeVisible();
}

async function failGet(page: Page, path: string): Promise<void> {
  await page.route(`**${path}`, async (route, request) => {
    if (request.method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "internal" }),
    });
  });
}

// ---- AC12 -------------------------------------------------------------------

test.describe("M10-T15 no «gruppo» in the app", () => {
  test("M10-T15-AC12: the home without and with playgroups, with a load error and with the menu open", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(DRAFT_TIMEOUT_MS);
    const ownerName = uniqueUserName("t15b_home");
    await loginAs(page, ownerName);

    // Without playgroups, menu closed and open.
    await visitAndScan(
      page,
      "/",
      (p) => mainOf(p).getByRole("heading", { level: 2 }).first(),
      "home without playgroups",
    );
    await openMenu(page);
    await expectNoGruppo(page, "menu without playgroups");
    await page.keyboard.press("Escape");

    // The list of playgroups does not load.
    await failGet(page, "/api/groups");
    await page.goto("/");
    await settle(page, mainOf(page).getByRole("alert").first());
    await expectNoGruppo(page, "home with a load error");
    await page.unrouteAll({ behavior: "wait" });

    // With a playgroup and a draft in the lobby the user joined.
    const owner = { page, name: ownerName, userId: await meId(page) };
    const group = await createGroupViaApi(page);
    const member = await newUser(openContext, "t15b_home_mem");
    await joinViaApi(member.page, await createInviteViaApi(page, group.id));
    await seedLobbyDraft({
      page,
      openContext,
      members: 0,
      group: { groupId: group.id, admin: owner, members: [member] },
    });
    await visitAndScan(
      page,
      "/",
      (p) => mainOf(p).getByRole("link", { name: group.name }),
      "home with a playgroup and a draft",
    );
    await openMenu(page);
    await expect(
      menuDialog(page).getByRole("link", { name: group.name, exact: true }),
    ).toBeVisible();
    await expectNoGruppo(page, "menu with a playgroup and a draft");
    await page.screenshot({
      path: "test-results/m10-t15b-ac12-menu.png",
      fullPage: true,
    });
  });

  test("M10-T15-AC12: the playgroup page as owner and as member, its statistics and its load error", async ({
    page,
    openContext,
  }) => {
    const { group, owner, member } = await ownerAndMember(
      page,
      openContext,
      "t15b_group",
    );
    const groupPath = `/g/${encodeURIComponent(group.id)}`;
    const named = (p: Page) =>
      mainOf(p).getByRole("heading", { level: 1, name: group.name });

    // Owner, before and after creating an invite link.
    await visitAndScan(owner.page, groupPath, named, "playgroup page, owner");
    await mainOf(owner.page)
      .getByRole("button", { name: "Crea link d'invito" })
      .click();
    await expect(
      mainOf(owner.page).getByRole("button", { name: "Copia link" }),
    ).toBeVisible();
    await expectNoGruppo(owner.page, "playgroup page, owner with invite link");
    await owner.page.screenshot({
      path: "test-results/m10-t15b-ac12-group-owner.png",
      fullPage: true,
    });

    // Member, without a channel and with a linked channel.
    await visitAndScan(member.page, groupPath, named, "playgroup page, member");
    await linkWithPlanB(owner.page, group.id);
    await visitAndScan(
      member.page,
      groupPath,
      named,
      "playgroup page, member with a channel",
    );
    await visitAndScan(
      owner.page,
      groupPath,
      named,
      "playgroup page, owner with a channel",
    );

    // Statistics.
    await visitAndScan(
      owner.page,
      `${groupPath}/stats`,
      (p) => mainOf(p).getByRole("heading", { level: 1, name: "Statistiche" }),
      "statistics",
    );

    // The playgroup does not load.
    await failGet(owner.page, `/api/groups/${group.id}`);
    await owner.page.goto(groupPath);
    await settle(owner.page, mainOf(owner.page).getByRole("alert").first());
    await expectNoGruppo(owner.page, "playgroup page with a load error");
  });

  test("M10-T15-AC12: a draft in setup and in the lobby, for the admin and for a member", async ({
    page,
    openContext,
  }) => {
    test.setTimeout(DRAFT_TIMEOUT_MS);
    const playgroup = await ownerAndMember(page, openContext, "t15b_draft");
    const titled = (p: Page) => h1(p);

    const setupId = await createDraftViaApi(page, playgroup.group.id);
    await visitAndScan(page, `/d/${setupId}`, titled, "draft in setup, admin");
    await page.screenshot({
      path: "test-results/m10-t15b-ac12-setup.png",
      fullPage: true,
    });

    const lobby = await seedLobbyDraft({
      page,
      openContext,
      members: 1,
      joinedMembers: 0,
      group: seededGroup(playgroup),
    });
    await visitAndScan(
      page,
      `/d/${lobby.draftId}`,
      titled,
      "draft in the lobby, admin",
    );
    await visitAndScan(
      playgroup.member.page,
      `/d/${lobby.draftId}`,
      titled,
      "draft in the lobby, member",
    );
  });

  test("M10-T15-AC12: the invite page logged out, logged in, invalid and after an error", async ({
    page,
    openContext,
  }) => {
    await loginAs(page, uniqueUserName("t15b_inv_own"));
    const group = await createGroupViaApi(page);
    const token = await createInviteViaApi(page, group.id);
    const invitePath = `/invite/${token}`;

    const anonymous = await (await openContext()).newPage();
    await visitAndScan(anonymous, invitePath, loginLink, "invite, logged out");

    const guest = await newUser(openContext, "t15b_inv_guest");
    const joinButton = (p: Page) => mainOf(p).getByRole("button").first();
    await visitAndScan(guest.page, invitePath, joinButton, "invite, logged in");

    // The join fails on the server.
    await guest.page.route("**/api/invites/*/join", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });
    await joinButton(guest.page).click();
    await settle(guest.page, mainOf(guest.page).getByRole("alert"));
    await expectNoGruppo(guest.page, "invite, join error");
    await guest.page.unrouteAll({ behavior: "wait" });

    // An invalid token.
    await visitAndScan(
      guest.page,
      `/invite/${randomInviteToken()}`,
      joinButton,
      "invalid invite, before the tap",
    );
    await joinButton(guest.page).click();
    await settle(guest.page, mainOf(guest.page).getByRole("alert"));
    await expectNoGruppo(guest.page, "invalid invite");
  });

  test("M10-T15-AC12: /gruppi/nuovo with its errors and /impostazioni", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("t15b_pages"));
    const field = (p: Page) =>
      mainOf(p).getByRole("textbox", { name: "Nome del playgroup" });
    await visitAndScan(page, "/gruppi/nuovo", field, "/gruppi/nuovo");

    const crea = mainOf(page).getByRole("button", {
      name: "Crea",
      exact: true,
    });
    await crea.click();
    await settle(page, mainOf(page).getByRole("alert"));
    await expectNoGruppo(page, "/gruppi/nuovo, empty name");

    await page.route("**/api/groups", async (route, request) => {
      if (request.method() !== "POST") {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal" }),
      });
    });
    await field(page).fill(playgroupName());
    await crea.click();
    await expect(mainOf(page).getByRole("alert")).toContainText("Riprova");
    await expectNoGruppo(page, "/gruppi/nuovo, server error");
    await page.unrouteAll({ behavior: "wait" });

    await visitAndScan(
      page,
      "/impostazioni",
      (p) => mainOf(p).getByRole("heading", { level: 1, name: "Impostazioni" }),
      "/impostazioni",
    );
  });

  test("M10-T15-AC12: the not found pages of a playgroup and of a draft, and the login gates", async ({
    page,
    openContext,
  }) => {
    await loginAs(page, uniqueUserName("t15b_404"));
    const missingGroup = crypto.randomUUID();
    const missingDraft = crypto.randomUUID();
    const notFoundPaths = [
      `/g/${missingGroup}`,
      `/g/${missingGroup}/stats`,
      `/d/${missingDraft}`,
      `/d/${missingDraft}/pick`,
      `/d/${missingDraft}/pool`,
    ];
    for (const path of notFoundPaths) {
      await visitAndScan(page, path, h1, `not found ${path}`);
    }
    await page.screenshot({
      path: "test-results/m10-t15b-ac12-draft-404.png",
      fullPage: true,
    });

    // Without a session.
    const group = await createGroupViaApi(page);
    const anonymous = await (await openContext()).newPage();
    for (const path of [
      `/g/${group.id}`,
      `/g/${group.id}/stats`,
      `/d/${missingDraft}`,
      "/gruppi/nuovo",
      "/impostazioni",
    ]) {
      await visitAndScan(anonymous, path, loginLink, `login gate ${path}`);
    }
  });
});

// ---- AC13 -------------------------------------------------------------------

test.describe("M10-T15 the main «playgroup» texts", () => {
  test("M10-T15-AC13: the home says «I tuoi playgroup» and, without playgroups, «Non sei ancora in un playgroup: …»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("t15b_texts_home"));
    await page.goto("/");
    const main = mainOf(page);
    await expect
      .soft(main.getByRole("heading", { name: HOME_HEADING, exact: true }))
      .toBeVisible();
    const note = main.getByText(EMPTY_HOME_TEXT, { exact: true });
    await expect.soft(note).toBeVisible();
    await expect.soft(note).toHaveText(EMPTY_HOME_TEXT);

    const group = await createGroupViaApi(page);
    await page.goto("/");
    await expect(main.getByRole("link", { name: group.name })).toBeVisible();
    await expect
      .soft(main.getByRole("heading", { name: HOME_HEADING, exact: true }))
      .toBeVisible();
    await expect.soft(main.getByText(EMPTY_HOME_TEXT)).toHaveCount(0);
  });

  test("M10-T15-AC13: the invite page is «Invito a un playgroup» with «Unisciti al playgroup»", async ({
    page,
    openContext,
  }) => {
    await loginAs(page, uniqueUserName("t15b_texts_inv"));
    const group = await createGroupViaApi(page);
    const token = await createInviteViaApi(page, group.id);

    const anonymous = await (await openContext()).newPage();
    await anonymous.goto(`/invite/${token}`);
    await expect
      .soft(
        mainOf(anonymous).getByRole("heading", {
          level: 1,
          name: INVITE_TITLE,
          exact: true,
        }),
      )
      .toBeVisible();

    const guest = await newUser(openContext, "t15b_texts_guest");
    await guest.page.goto(`/invite/${token}`);
    await expect
      .soft(
        mainOf(guest.page).getByRole("heading", {
          level: 1,
          name: INVITE_TITLE,
          exact: true,
        }),
      )
      .toBeVisible();
    const join = mainOf(guest.page).getByRole("button", {
      name: JOIN_BUTTON,
      exact: true,
    });
    await expect.soft(join).toBeVisible();
    // The only button of the invite: tapped even with another name, so the
    // join is still checked.
    await mainOf(guest.page).getByRole("button").first().click();
    await expect(guest.page).toHaveURL(new RegExp(`/g/${group.id}$`));
  });

  test("M10-T15-AC13: a missing playgroup and its statistics say «Playgroup non trovato»", async ({
    page,
  }) => {
    await loginAs(page, uniqueUserName("t15b_texts_404"));
    const missing = crypto.randomUUID();
    for (const path of [`/g/${missing}`, `/g/${missing}/stats`]) {
      await page.goto(path);
      await expect
        .soft(
          mainOf(page).getByRole("heading", {
            level: 1,
            name: NOT_FOUND_TITLE,
            exact: true,
          }),
          path,
        )
        .toBeVisible();
    }
  });

  test("M10-T15-AC13: the member notes on the channel and the Discord message say «playgroup»", async ({
    page,
    openContext,
  }) => {
    const { group, owner, member } = await ownerAndMember(
      page,
      openContext,
      "t15b_texts_ch",
    );
    const groupPath = `/g/${encodeURIComponent(group.id)}`;

    // No channel: the member asks the owner.
    await member.page.goto(groupPath);
    await expect(member.page.getByTestId("channel-status")).toBeVisible();
    await expect
      .soft(mainOf(member.page).getByText(MEMBER_NO_CHANNEL, { exact: true }))
      .toBeVisible();

    // The owner links the channel: the test message names the playgroup.
    const webhookId = await linkWithPlanB(owner.page, group.id);
    await expect
      .configure({ soft: true })
      .poll(async () =>
        (await fakeMessages(owner.page, webhookId)).map((m) => m.content),
      )
      .toEqual([channelLinkedMessage(group.name)]);

    // Channel linked: only the owner can change it.
    await member.page.goto(groupPath);
    await expect(member.page.getByTestId("channel-status")).toBeVisible();
    await expect
      .soft(mainOf(member.page).getByText(MEMBER_NOTE, { exact: true }))
      .toBeVisible();
  });
});
