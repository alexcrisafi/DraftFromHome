import type { BrowserContext, Page, Response } from "@playwright/test";
import { FAKE_CHANNEL_ID, FAKE_GUILD_ID } from "../../../fakes/src/discord.ts";
import { expect, loginAs, test, uniqueUserName } from "./fixtures";

// Acceptance tests for M10-T5, Playwright project "dev": only the group
// owner links the channel; the other members see its state and a link to it
// (D-055; design: Collegare il canale del gruppo, Chi vede cosa; A-045).
// No request leaves localhost: the Discord link is checked by its href only,
// never clicked.
//
// UI contract (texts in Italian), panel «Canale Discord» of /g/:id:
// - Owner: the M2-T4 panel («Collega canale» or «Cambia canale», the note on
//   the «Gestisci webhook» permission, plan B «Oppure incolla l'URL di un
//   webhook»), plus the link «Apri il canale su Discord» when the ids are
//   known.
// - Member who is not the owner: the status line (data-testid
//   "channel-status"), the link «Apri il canale su Discord» to
//   https://discord.com/channels/<guild_id>/<channel_id> (only when both ids
//   match /^\d+$/; target=_blank, rel="noopener noreferrer") and the note
//   «Solo il proprietario del playgroup può cambiare il canale.». No «Collega
//   canale», «Cambia canale», plan B or «Gestisci webhook» note.
//   Without a channel: «Da collegare» and «Nessun canale collegato: chiedi al
//   proprietario del playgroup di collegarlo.». Invalid channel: «Da
//   ricollegare» and an alert that ends with «Chiedi al proprietario di
//   ricollegarlo.».
//
// The channel is linked with plan B (PUT /api/groups/:id/webhook) by the
// owner: the Get Webhook of the fake answers FAKE_GUILD_ID and
// FAKE_CHANNEL_ID. States the fake cannot give (missing or non-numeric ids,
// invalid channel) patch GET /api/groups/:id with page.route.

const PHONE_WIDTH = 390;
const TOUCH_MIN = 44;
const FAKE_TOKEN_PREFIX = "fake-webhook-token.";

const OPEN_CHANNEL = "Apri il canale su Discord";
const MEMBER_NOTE =
  "Solo il proprietario del playgroup può cambiare il canale.";
const MEMBER_NO_CHANNEL =
  "Nessun canale collegato: chiedi al proprietario del playgroup di collegarlo.";
const MEMBER_INVALID_END = /Chiedi al proprietario di ricollegarlo\.$/;
const PLAN_B_SUMMARY = "Oppure incolla l'URL di un webhook";
const PERMISSION_NOTE = /Gestisci webhook/;
const CHANNEL_URL = `https://discord.com/channels/${FAKE_GUILD_ID}/${FAKE_CHANNEL_ID}`;

type ChannelView = {
  linked: boolean;
  status: "ok" | "invalid" | null;
  guildId?: string | null;
  channelId?: string | null;
};

type OwnerAndMember = {
  groupId: string;
  owner: Page;
  member: Page;
};

// A snowflake-like webhook id that no other test uses.
function newWebhookId(): string {
  const digits = crypto
    .getRandomValues(new Uint32Array(2))
    .reduce((text, n) => text + String(n).padStart(10, "0"), "");
  return `17${digits.slice(0, 17)}`;
}

// The owner (on `page`) creates a group; a second user, in its own context,
// joins it with an invite.
async function ownerAndMember(
  page: Page,
  openContext: () => Promise<BrowserContext>,
  prefix: string,
): Promise<OwnerAndMember> {
  await loginAs(page, uniqueUserName(`${prefix}_own`));
  const created = await page.request.post("/api/groups", {
    data: { name: `Gruppo ${crypto.randomUUID().slice(0, 8)}` },
  });
  expect(created.status(), await created.text()).toBe(201);
  const groupId = ((await created.json()) as { id: string }).id;
  const invite = await page.request.post(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
  expect(invite.status(), await invite.text()).toBe(201);
  const { token } = (await invite.json()) as { token: string };

  const member = await (await openContext()).newPage();
  await loginAs(member, uniqueUserName(`${prefix}_mem`));
  const joined = await member.request.post(
    `/api/invites/${encodeURIComponent(token)}/join`,
  );
  expect(joined.status(), await joined.text()).toBe(200);
  return { groupId, owner: page, member };
}

// Plan B as the owner; returns the plaintext token, to check it never shows.
async function linkWithPlanB(owner: Page, groupId: string): Promise<string> {
  const webhookId = newWebhookId();
  const token = FAKE_TOKEN_PREFIX + webhookId;
  const res = await owner.request.put(
    `/api/groups/${encodeURIComponent(groupId)}/webhook`,
    { data: { url: `https://discord.com/api/webhooks/${webhookId}/${token}` } },
  );
  expect(res.status(), await res.text()).toBe(200);
  return token;
}

// Replaces `channel` in every GET /api/groups/:id the page loads with what
// `patch` returns at that moment.
async function patchChannel(
  page: Page,
  groupId: string,
  patch: (channel: ChannelView) => Record<string, unknown>,
): Promise<void> {
  await page.route(`**/api/groups/${groupId}`, async (route, request) => {
    if (request.method() !== "GET") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const view = (await response.json()) as { channel: ChannelView };
    await route.fulfill({
      response,
      json: { ...view, channel: patch(view.channel) },
    });
  });
}

async function openGroup(page: Page, groupId: string): Promise<void> {
  await page.goto(`/g/${groupId}`);
  await expect(page.getByTestId("channel-status")).toBeVisible();
}

function openChannelLink(page: Page) {
  return page.getByRole("link", { name: OPEN_CHANNEL });
}

async function expectOpenChannelLink(page: Page): Promise<void> {
  const link = openChannelLink(page);
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", CHANNEL_URL);
  await expect(link).toHaveAttribute("target", "_blank");
  const rel = ((await link.getAttribute("rel")) ?? "").split(/\s+/);
  expect(rel).toContain("noopener");
  expect(rel).toContain("noreferrer");
}

async function expectNoChannelLink(page: Page): Promise<void> {
  await expect(openChannelLink(page)).toHaveCount(0);
  await expect(page.locator('a[href*="discord.com/channels"]')).toHaveCount(0);
}

// Nothing that changes the channel is on the member's page.
async function expectNoManageControls(page: Page): Promise<void> {
  await expect(page.getByRole("link", { name: "Collega canale" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("link", { name: "Cambia canale" })).toHaveCount(
    0,
  );
  await expect(page.locator('a[href*="/auth/discord/webhook"]')).toHaveCount(0);
  await expect(page.getByText(PLAN_B_SUMMARY)).toHaveCount(0);
  await expect(page.getByLabel("URL del webhook")).toHaveCount(0);
  await expect(page.getByText(PERMISSION_NOTE)).toHaveCount(0);
}

async function expectOwnerControls(
  page: Page,
  action: "Collega canale" | "Cambia canale",
): Promise<void> {
  await expect(page.getByRole("link", { name: action })).toBeVisible();
  await expect(page.getByText(PERMISSION_NOTE)).toBeVisible();
  await expect(page.getByText(PLAN_B_SUMMARY)).toBeVisible();
  await expect(page.getByText(MEMBER_NOTE)).toHaveCount(0);
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({
    path: `test-results/m10-t5-${name}.png`,
    fullPage: true,
  });
}

test.describe("M10-T5 channel panel", () => {
  test("M10-T5-AC6: the owner sees the panel as today: «Collega canale» or «Cambia canale», the permission note and plan B", async ({
    page,
    openContext,
  }) => {
    const { groupId, owner } = await ownerAndMember(page, openContext, "t5ac6");

    await openGroup(owner, groupId);
    await expect(owner.getByTestId("channel-status")).toHaveAttribute(
      "data-linked",
      "false",
    );
    await expectOwnerControls(owner, "Collega canale");
    await expect(
      owner.getByRole("link", { name: "Collega canale" }),
    ).toHaveAttribute(
      "href",
      `/auth/discord/webhook?group=${encodeURIComponent(groupId)}`,
    );
    await expectNoChannelLink(owner);
    await shot(owner, "owner-not-linked");

    await linkWithPlanB(owner, groupId);
    await openGroup(owner, groupId);
    await expect(owner.getByTestId("channel-status")).toHaveAttribute(
      "data-linked",
      "true",
    );
    await expectOwnerControls(owner, "Cambia canale");
    await shot(owner, "owner-linked");
  });

  test("M10-T5-AC7: with the channel linked every member, owner included, sees «Apri il canale su Discord»; the member also sees the status and the owner note, and no controls", async ({
    page,
    openContext,
  }) => {
    const { groupId, owner, member } = await ownerAndMember(
      page,
      openContext,
      "t5ac7",
    );
    await linkWithPlanB(owner, groupId);

    await openGroup(owner, groupId);
    await expectOpenChannelLink(owner);
    await expectOwnerControls(owner, "Cambia canale");

    await openGroup(member, groupId);
    const status = member.getByTestId("channel-status");
    await expect(status).toHaveAttribute("data-linked", "true");
    await expect(status).toContainText("Collegato");
    await expectOpenChannelLink(member);
    await expect(member.getByText(MEMBER_NOTE, { exact: true })).toBeVisible();
    await expectNoManageControls(member);
    await shot(member, "member-linked");
  });

  test("M10-T5-AC8: without both ids, or with ids that are not numbers, there is no link and the status stays", async ({
    page,
    openContext,
  }) => {
    const { groupId, owner, member } = await ownerAndMember(
      page,
      openContext,
      "t5ac8",
    );
    await linkWithPlanB(owner, groupId);

    const variants: [string, (channel: ChannelView) => ChannelView][] = [
      ["guildId null", (c) => ({ ...c, guildId: null })],
      ["channelId null", (c) => ({ ...c, channelId: null })],
      ["both null", (c) => ({ ...c, guildId: null, channelId: null })],
      [
        "guildId missing",
        ({ linked, status, channelId }) => ({ linked, status, channelId }),
      ],
      [
        "channelId missing",
        ({ linked, status, guildId }) => ({ linked, status, guildId }),
      ],
      ["guildId not numeric", (c) => ({ ...c, guildId: "abc" })],
      ["guildId empty", (c) => ({ ...c, guildId: "" })],
      ["channelId with a path", (c) => ({ ...c, channelId: "123/../456" })],
      [
        "channelId with a query",
        (c) => ({ ...c, channelId: `${FAKE_CHANNEL_ID}?x=1` }),
      ],
    ];
    let current: (channel: ChannelView) => ChannelView = (c) => c;
    await patchChannel(member, groupId, (channel) => current(channel));
    await patchChannel(owner, groupId, (channel) => current(channel));

    // Control: with the ids of the fake the link is there.
    await openGroup(member, groupId);
    await expectOpenChannelLink(member);

    for (const [label, patch] of variants) {
      current = patch;
      await test.step(label, async () => {
        await openGroup(member, groupId);
        const status = member.getByTestId("channel-status");
        await expect(status).toHaveAttribute("data-linked", "true");
        await expect(status).toContainText("Collegato");
        await expectNoChannelLink(member);
      });
    }
    await shot(member, "member-no-ids");

    // The owner too: no link, the panel stays.
    current = (c) => ({ ...c, guildId: null });
    await openGroup(owner, groupId);
    await expect(owner.getByTestId("channel-status")).toContainText(
      "Collegato",
    );
    await expectNoChannelLink(owner);
    await expectOwnerControls(owner, "Cambia canale");
  });

  test("M10-T5-AC9: without a channel the member sees «Da collegare» and asks the owner; with an invalid channel «Da ricollegare» and an alert", async ({
    page,
    openContext,
  }) => {
    const { groupId, member } = await ownerAndMember(
      page,
      openContext,
      "t5ac9",
    );

    await openGroup(member, groupId);
    const status = member.getByTestId("channel-status");
    await expect(status).toHaveAttribute("data-linked", "false");
    await expect(status).toContainText("Da collegare");
    await expect(
      member.getByText(MEMBER_NO_CHANNEL, { exact: true }),
    ).toBeVisible();
    await expectNoManageControls(member);
    await expectNoChannelLink(member);
    await expectFitsPhoneWidth(member);
    await shot(member, "member-not-linked");

    // The channel turns invalid only after a Discord 404 (M5-T4).
    await patchChannel(member, groupId, () => ({
      linked: true,
      status: "invalid",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    }));
    await openGroup(member, groupId);
    await expect(status).toContainText("Da ricollegare");
    const alert = member.getByRole("alert");
    await expect(alert).toHaveCount(1);
    await expect(alert).toHaveText(MEMBER_INVALID_END);
    await expectNoManageControls(member);
    await expectFitsPhoneWidth(member);
    await shot(member, "member-invalid");
  });

  test("M10-T5-AC10: at 390×844 no horizontal scroll, the link is at least 44 px tall, and the member page has no webhook URL or token", async ({
    page,
    openContext,
  }) => {
    const { groupId, owner, member } = await ownerAndMember(
      page,
      openContext,
      "t5ac10",
    );
    const token = await linkWithPlanB(owner, groupId);
    const apiResponses: Response[] = [];
    member.on("response", (response) => {
      if (new URL(response.url()).pathname.startsWith("/api/")) {
        apiResponses.push(response);
      }
    });

    for (const [who, viewer] of [
      ["member", member],
      ["owner", owner],
    ] as const) {
      await test.step(who, async () => {
        await openGroup(viewer, groupId);
        expect(viewer.viewportSize()).toEqual({ width: 390, height: 844 });
        const link = openChannelLink(viewer);
        await expect(link).toBeVisible();
        const box = await link.boundingBox();
        expect(box, "link box").not.toBeNull();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(TOUCH_MIN);
        await expectFitsPhoneWidth(viewer);
      });
    }

    await openGroup(member, groupId);
    await expect(openChannelLink(member)).toBeVisible();
    const html = await member.content();
    expect(html).not.toContain("/api/webhooks/");
    expect(html).not.toContain(token);
    expect(html).not.toContain(FAKE_TOKEN_PREFIX);
    expect(apiResponses.length).toBeGreaterThan(0);
    const apiTexts = await Promise.all(
      apiResponses.map((response) => response.text().catch(() => "")),
    );
    for (const text of apiTexts) {
      expect(text).not.toContain(token);
      expect(text).not.toContain("/api/webhooks/");
    }
    await shot(member, "member-390x844");
  });
});
