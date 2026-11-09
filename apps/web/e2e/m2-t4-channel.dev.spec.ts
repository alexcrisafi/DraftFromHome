import type { Page } from "@playwright/test";
import { FAKE_CHANNEL_ID, FAKE_GUILD_ID } from "../../../fakes/src/discord.ts";
import { expect, loginAs, test, uniqueUserName } from "./fixtures";

// The «Canale Discord» panel of the group page (M2-T4, D-044), with the
// Discord fake: the OAuth link (webhook.incoming) and plan B, a pasted
// webhook URL. No UI AC: these are the task's own end-to-end checks. Only
// the group owner links the channel (D-055): every test here is the owner;
// the other members are in m10-t5-owner-channel.dev.spec.ts.

const PHONE_WIDTH = 390;
// Get Webhook of the fake accepts the token "fake-webhook-token.<id>".
const FAKE_WEBHOOK_ID = "1234567890123456789";
const FAKE_WEBHOOK_URL = `https://discord.com/api/webhooks/${FAKE_WEBHOOK_ID}/fake-webhook-token.${FAKE_WEBHOOK_ID}`;
const WRONG_TOKEN_URL = `https://discord.com/api/webhooks/${FAKE_WEBHOOK_ID}/not-the-token`;

type GroupView = {
  id: string;
  channel: {
    linked: boolean;
    status: "ok" | "invalid" | null;
    guildId: string | null;
    channelId: string | null;
  };
};

async function newGroup(page: Page, prefix: string): Promise<GroupView> {
  await loginAs(page, uniqueUserName(prefix));
  const res = await page.request.post("/api/groups", {
    data: { name: `Gruppo ${crypto.randomUUID().slice(0, 8)}` },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as GroupView;
}

async function groupViaApi(page: Page, groupId: string): Promise<GroupView> {
  const res = await page.request.get(`/api/groups/${groupId}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as GroupView;
}

async function expectFitsPhoneWidth(page: Page): Promise<void> {
  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
}

async function shot(page: Page, name: string): Promise<void> {
  await expectFitsPhoneWidth(page);
  await page.screenshot({
    path: `test-results/m2-t4-${name}.png`,
    fullPage: true,
  });
}

test.describe("channel panel", () => {
  test("channel panel: the owner links the channel with Discord", async ({
    page,
  }) => {
    const group = await newGroup(page, "ch_oauth");
    const visited: string[] = [];
    page.on("request", (request) => {
      visited.push(new URL(request.url()).pathname);
    });

    await page.goto(`/g/${group.id}`);
    await expect(
      page.getByText("Nessun canale collegato: niente notifiche."),
    ).toBeVisible();
    await expect(page.getByTestId("channel-status")).toHaveAttribute(
      "data-linked",
      "false",
    );
    await shot(page, "not-linked");

    await page.getByRole("link", { name: "Collega canale" }).click();

    await expect(page.getByText("Canale collegato.")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/g/${group.id}`);
    expect(visited).toContain("/auth/discord/webhook");
    expect(visited).toContain("/__fakes/discord/oauth2/authorize");
    expect(visited).toContain("/auth/discord/callback");
    await expect(page.getByTestId("channel-status")).toHaveAttribute(
      "data-linked",
      "true",
    );
    await expect(
      page.getByRole("link", { name: "Cambia canale" }),
    ).toBeVisible();
    await expect(page.getByText("Nessun canale collegato")).toHaveCount(0);
    expect((await groupViaApi(page, group.id)).channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
    await shot(page, "linked");
  });

  test("channel panel: plan B with a pasted webhook URL", async ({ page }) => {
    const group = await newGroup(page, "ch_url");
    await page.goto(`/g/${group.id}`);

    const input = page.getByLabel("URL del webhook");
    await expect(input).toBeHidden();
    await page.getByText("Oppure incolla l'URL di un webhook").click();
    await expect(input).toBeVisible();
    const save = page.getByRole("button", { name: "Salva" });

    await input.fill("https://example.com/api/webhooks/1/abc");
    await save.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Non è un URL di webhook Discord.",
    );
    await shot(page, "plan-b-error");

    await input.fill(WRONG_TOKEN_URL);
    await save.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Discord non riconosce questo webhook.",
    );
    expect((await groupViaApi(page, group.id)).channel.linked).toBe(false);

    await input.fill(FAKE_WEBHOOK_URL);
    await save.click();
    await expect(page.getByText("Canale collegato.")).toBeVisible();
    await expect(page.getByTestId("channel-status")).toHaveAttribute(
      "data-linked",
      "true",
    );
    await expect(page.getByRole("alert")).toHaveCount(0);
    // The secret URL is not left on the page.
    expect(await page.content()).not.toContain("fake-webhook-token");
    expect((await groupViaApi(page, group.id)).channel).toEqual({
      linked: true,
      status: "ok",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });
  });

  test("channel panel: an invalid channel asks to link again", async ({
    page,
  }) => {
    const group = await newGroup(page, "ch_invalid");
    // The channel turns invalid only after a Discord 404 (M5): patch the view.
    await page.route(`**/api/groups/${group.id}`, async (route) => {
      const response = await route.fetch();
      const view = (await response.json()) as GroupView;
      await route.fulfill({
        response,
        json: {
          ...view,
          channel: { ...view.channel, linked: true, status: "invalid" },
        },
      });
    });
    await page.goto(`/g/${group.id}`);

    await expect(page.getByText(/^Canale da ricollegare/)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Collega canale" }),
    ).toBeVisible();
    await shot(page, "invalid");
  });
});
