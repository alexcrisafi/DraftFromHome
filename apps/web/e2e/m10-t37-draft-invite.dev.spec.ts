import type { BrowserContext, Locator, Page } from "@playwright/test";
import {
  expect,
  loginAs,
  seedLobbyDraft,
  startDraftViaApi,
  test,
  uniqueUserName,
  type LobbyDraft,
} from "./fixtures";

// Acceptance tests for M10-T37 «Invita al draft», Playwright project "dev"
// (D-095; requirements: Gruppi e ruoli, Interfaccia; design: API dell'app).
//
// UI contract (M10-T37 plan):
// - Draft page /d/<id> in status lobby: every member (admin or not) sees a
//   «Invita al draft» button. One tap sends one POST
//   /api/drafts/<id>/invites, then passes the link to the phone's share
//   sheet, shareOrCopy({title: "DraftFromHome", text, url}); without
//   navigator.share the link is copied and «Link copiato» shows, like
//   «Invita amici» (M10-T15-AC10). No button once the draft has started.
// - Invite page /invite/<token>, logged in: the page reads
//   GET /api/invites/<token>. A non-member sees «Unisciti al playgroup» as
//   today; after the tap the app opens /d/<draftId> (lobby, «Partecipa»),
//   or /g/<groupId> when the invite has no draft any more. A member of the
//   group goes straight to /d/<draftId>, with no tap.
// - /d/<id> stays private: a non-member sees «Draft non trovato».
//
// AC2 says the lobby shows «Iscriviti»: the join button of the lobby is
// «Partecipa» (M4-T6, M10-T6-AC11), which the tests use. Flagged to the
// orchestrator.

const TITLE = "DraftFromHome";
const INVITE_PATH = /^\/invite\/[A-Za-z0-9_-]{43}$/;

type ShareCall = { url?: string; text?: string; title?: string };
type InviteView = { token: string; url: string; expiresAt: number };

// ---- navigator.share and clipboard stubs (as M10-T15-AC10) ------------------

function shareStub(): string {
  return `
    window.__shareCalls = [];
    Object.defineProperty(Navigator.prototype, "share", {
      configurable: true,
      writable: true,
      value: function share(data) {
        const d = data || {};
        window.__shareCalls.push({ url: d.url, text: d.text, title: d.title });
        return Promise.resolve();
      },
    });
    Object.defineProperty(Navigator.prototype, "canShare", {
      configurable: true,
      writable: true,
      value: function canShare() {
        return true;
      },
    });
  `;
}

const NO_SHARE = `
  delete Navigator.prototype.share;
  delete Navigator.prototype.canShare;
  delete navigator.share;
  delete navigator.canShare;
`;

function clipboardStub(): string {
  return `
    window.__clipboardWrites = [];
    Object.defineProperty(Clipboard.prototype, "writeText", {
      configurable: true,
      writable: true,
      value: function writeText(text) {
        window.__clipboardWrites.push(String(text));
        return Promise.resolve();
      },
    });
  `;
}

async function shareCalls(page: Page): Promise<ShareCall[]> {
  return page.evaluate<ShareCall[]>("window.__shareCalls ?? []");
}

async function clipboardWrites(page: Page): Promise<string[]> {
  return page.evaluate<string[]>("window.__clipboardWrites ?? []");
}

// ---- Helpers ----------------------------------------------------------------

function mainOf(page: Page): Locator {
  return page.locator("main");
}

function inviteButton(page: Page): Locator {
  return page.getByRole("button", { name: "Invita al draft", exact: true });
}

function lobbyCounter(page: Page): Locator {
  return page.getByText(/\d+ iscritt[oi] \(min 2, max 8\)/);
}

async function openLobby(page: Page, draftId: string): Promise<void> {
  await page.goto(`/d/${draftId}`);
  await expect(lobbyCounter(page)).toBeVisible();
}

function first<T>(list: readonly T[], label: string): T {
  const value = list[0];
  if (value === undefined) {
    throw new Error(`missing ${label}`);
  }
  return value;
}

// The POST /api/drafts/<id>/invites requests the page sends.
function recordInvitePosts(page: Page, draftId: string): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      path === `/api/drafts/${draftId}/invites`
    ) {
      seen.push(path);
    }
  });
  return seen;
}

async function createDraftInviteViaApi(
  page: Page,
  draftId: string,
): Promise<InviteView> {
  const res = await page.request.post(
    `/api/drafts/${encodeURIComponent(draftId)}/invites`,
  );
  expect(res.status(), "POST /api/drafts/:id/invites").toBe(201);
  return (await res.json()) as InviteView;
}

function invitePathOf(url: string): string {
  const path = new URL(url).pathname;
  expect(path).toMatch(INVITE_PATH);
  return path;
}

// A user in no group, on a page of their own.
async function newGuest(
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<Page> {
  const context = await openContext();
  const guest = await context.newPage();
  await loginAs(guest, uniqueUserName(prefix));
  return guest;
}

async function lobbyWithMember(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<LobbyDraft> {
  return seedLobbyDraft({
    page,
    openContext,
    prefix,
    members: 1,
    joinedMembers: 0,
  });
}

// ---- AC1 --------------------------------------------------------------------

test.describe("M10-T37 «Invita al draft» in the lobby", () => {
  test("M10-T37-AC1: a member taps «Invita al draft»: one POST, then the share sheet with the invite link", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac1s");
    const member = first(lobby.members, "member").page;
    await member.addInitScript(shareStub());
    await member.addInitScript(clipboardStub());
    await openLobby(member, lobby.draftId);

    const button = inviteButton(member);
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box?.height ?? 0, "at least 44 px").toBeGreaterThanOrEqual(44);
    await member.screenshot({
      path: "test-results/m10-t37-ac1-lobby.png",
      fullPage: true,
    });

    const posts = recordInvitePosts(member, lobby.draftId);
    await button.click();
    await expect.poll(async () => (await shareCalls(member)).length).toBe(1);
    expect(posts, "one invite per tap").toHaveLength(1);
    const call = first(await shareCalls(member), "share call");
    expect(call.title).toBe(TITLE);
    expect(typeof call.text).toBe("string");
    expect(call.url ?? "").not.toBe("");
    invitePathOf(call.url ?? "");
    expect(await clipboardWrites(member), "shared, not copied").toEqual([]);
    await expect(mainOf(member).getByRole("alert")).toHaveCount(0);

    // The link is a draft invite of this draft.
    const token = (call.url ?? "").split("/invite/")[1] ?? "";
    const info = await member.request.get(
      `/api/invites/${encodeURIComponent(token)}`,
    );
    expect(info.status()).toBe(200);
    expect(await info.json()).toEqual({
      groupId: lobby.groupId,
      draftId: lobby.draftId,
      member: true,
    });
  });

  test("M10-T37-AC1: the admin sees «Invita al draft» too", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac1a");
    await openLobby(page, lobby.draftId);
    await expect(inviteButton(page)).toBeVisible();
  });

  test("M10-T37-AC1: without navigator.share the tap copies the link and shows «Link copiato»", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac1c");
    const member = first(lobby.members, "member").page;
    await member.addInitScript(NO_SHARE);
    await member.addInitScript(clipboardStub());
    await openLobby(member, lobby.draftId);
    expect(await member.evaluate<boolean>("'share' in navigator")).toBe(false);

    await expect(inviteButton(member)).toBeVisible();
    await inviteButton(member).click();
    await expect(mainOf(member).getByText("Link copiato")).toBeVisible();
    const writes = await clipboardWrites(member);
    expect(writes).toHaveLength(1);
    invitePathOf(first(writes, "copied link"));
  });

  test("M10-T37-AC1: once the draft has started there is no «Invita al draft»", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t37_ac1r",
      members: 1,
      joinedMembers: 1,
    });
    await startDraftViaApi(page, lobby.draftId);
    await page.goto(`/d/${lobby.draftId}`);
    await expect(page.locator('[aria-label="Tavolo"]')).toBeVisible();
    await expect(inviteButton(page)).toHaveCount(0);
  });
});

// ---- AC2 --------------------------------------------------------------------

test.describe("M10-T37 opening a draft invite", () => {
  test("M10-T37-AC2: a non-member joins the playgroup and lands on the draft lobby with «Partecipa»", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac2n");
    const invite = await createDraftInviteViaApi(page, lobby.draftId);
    const guest = await newGuest(openContext, "m10t37_ac2g");

    await guest.goto(invitePathOf(invite.url));
    const join = guest.getByRole("button", { name: "Unisciti al playgroup" });
    await expect(join).toBeVisible();
    await join.click();

    await expect(guest).toHaveURL(new RegExp(`/d/${lobby.draftId}$`));
    await expect(lobbyCounter(guest)).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Partecipa", exact: true }),
    ).toBeVisible();
    await guest.screenshot({
      path: "test-results/m10-t37-ac2-lobby.png",
      fullPage: true,
    });
  });

  test("M10-T37-AC2: a member opening the draft invite goes straight to the draft", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac2m");
    const invite = await createDraftInviteViaApi(page, lobby.draftId);
    const member = first(lobby.members, "member").page;

    await member.goto(invitePathOf(invite.url));
    await expect(member).toHaveURL(new RegExp(`/d/${lobby.draftId}$`));
    await expect(lobbyCounter(member)).toBeVisible();
  });
});

// ---- AC3 --------------------------------------------------------------------

test.describe("M10-T37 draft invite of a draft that changed", () => {
  test("M10-T37-AC3: the draft was deleted: the guest joins and lands on the playgroup page, no error", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac3d");
    const invite = await createDraftInviteViaApi(page, lobby.draftId);
    const deleted = await page.request.delete(
      `/api/drafts/${encodeURIComponent(lobby.draftId)}`,
    );
    expect(deleted.status(), "DELETE draft").toBe(204);
    const guest = await newGuest(openContext, "m10t37_ac3dg");

    await guest.goto(invitePathOf(invite.url));
    await guest.getByRole("button", { name: "Unisciti al playgroup" }).click();
    await expect(guest).toHaveURL(new RegExp(`/g/${lobby.groupId}$`));
    await expect(mainOf(guest).getByRole("alert")).toHaveCount(0);
    await expect(guest.getByText("Draft non trovato")).toHaveCount(0);
  });

  test("M10-T37-AC3: the draft has started: the guest joins and lands on the draft page, no error", async ({
    page,
    openContext,
  }) => {
    const lobby = await seedLobbyDraft({
      page,
      openContext,
      prefix: "m10t37_ac3s",
      members: 1,
      joinedMembers: 1,
    });
    const invite = await createDraftInviteViaApi(page, lobby.draftId);
    await startDraftViaApi(page, lobby.draftId);
    const guest = await newGuest(openContext, "m10t37_ac3sg");

    await guest.goto(invitePathOf(invite.url));
    await guest.getByRole("button", { name: "Unisciti al playgroup" }).click();
    await expect(guest).toHaveURL(new RegExp(`/d/${lobby.draftId}$`));
    await expect(guest.getByText("Draft non trovato")).toHaveCount(0);
    await expect(mainOf(guest).getByRole("alert")).toHaveCount(0);
  });

  test("M10-T37-AC3: a revoked draft invite shows «Invito non valido o scaduto» as today", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac3r");
    const invite = await createDraftInviteViaApi(page, lobby.draftId);
    const revoked = await page.request.delete(
      `/api/groups/${encodeURIComponent(lobby.groupId)}/invites/${encodeURIComponent(invite.token)}`,
    );
    expect(revoked.status()).toBe(204);
    const guest = await newGuest(openContext, "m10t37_ac3rg");

    await guest.goto(invitePathOf(invite.url));
    const join = guest.getByRole("button", { name: "Unisciti al playgroup" });
    if ((await join.count()) > 0) {
      await join.click();
    }
    await expect(guest.getByText(/Invito non valido o scaduto/)).toBeVisible();
    await expect(guest).toHaveURL(
      new RegExp(`${INVITE_PATH.source.slice(1, -1)}$`),
    );
  });
});

// ---- AC4 --------------------------------------------------------------------

test.describe("M10-T37 the draft stays private", () => {
  test("M10-T37-AC4: before joining, the guest opening /d/<id> sees «Draft non trovato»", async ({
    page,
    openContext,
  }) => {
    const lobby = await lobbyWithMember(page, openContext, "m10t37_ac4");
    await createDraftInviteViaApi(page, lobby.draftId);
    const guest = await newGuest(openContext, "m10t37_ac4g");

    await guest.goto(`/d/${lobby.draftId}`);
    await expect(
      guest.getByRole("heading", { level: 1, name: "Draft non trovato" }),
    ).toBeVisible();
    await expect(inviteButton(guest)).toHaveCount(0);
  });
});
