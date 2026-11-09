import type { Page } from "@playwright/test";
import { FAKE_CHANNEL_ID, FAKE_GUILD_ID } from "../../../fakes/src/discord.ts";
import { expect, seedLobbyDraft, startDraftViaApi, test } from "./fixtures";

// Acceptance test for M5-T4-AC3 (design: Integrazione Discord > Rate limit,
// step 3; D-044): after Discord answers 404 for the group's webhook, the
// group page asks to link the channel again.
//
// The 404 is real, not a patched response: the webhook is linked with plan B
// (PUT /api/groups/:id/webhook), then deleted on the Discord fake with
// Delete Webhook with Token (`/__fakes/discord/api/webhooks/:id/:token`).
// Starting the draft sends «draft iniziato» in the background, the fake
// answers 404 Unknown Webhook, and the Worker marks the channel invalid.

const PHONE_WIDTH = 390;
// Get Webhook and Execute Webhook of the fake accept "fake-webhook-token.<id>".
const FAKE_TOKEN_PREFIX = "fake-webhook-token.";

type ChannelView = {
  linked: boolean;
  status: "ok" | "invalid" | null;
  guildId: string | null;
  channelId: string | null;
};

// A snowflake-like id that no other test uses.
function newWebhookId(): string {
  const digits = crypto
    .getRandomValues(new Uint32Array(2))
    .reduce((text, n) => text + String(n).padStart(10, "0"), "");
  return `16${digits.slice(0, 17)}`;
}

async function channelOf(page: Page, groupId: string): Promise<ChannelView> {
  const res = await page.request.get(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
  expect(res.status()).toBe(200);
  return ((await res.json()) as { channel: ChannelView }).channel;
}

test("M5-T4-AC3: after a Discord 404 the group page shows «Canale da ricollegare»", async ({
  page,
  openContext,
}) => {
  const lobby = await seedLobbyDraft({
    page,
    openContext,
    players: 2,
    members: 1,
    joinedMembers: 1,
    prefix: "m5t4",
  });
  const webhookId = newWebhookId();
  const token = FAKE_TOKEN_PREFIX + webhookId;

  const linked = await page.request.put(
    `/api/groups/${encodeURIComponent(lobby.groupId)}/webhook`,
    { data: { url: `https://discord.com/api/webhooks/${webhookId}/${token}` } },
  );
  expect(linked.status(), await linked.text()).toBe(200);
  await page.goto(`/g/${lobby.groupId}`);
  await expect(page.getByTestId("channel-status")).toHaveAttribute(
    "data-linked",
    "true",
  );
  await expect(page.getByText(/^Canale da ricollegare/)).toHaveCount(0);

  // The webhook is deleted on Discord.
  const deleted = await page.request.delete(
    `/__fakes/discord/api/webhooks/${webhookId}/${token}`,
  );
  expect(deleted.status()).toBe(204);

  // «draft iniziato» goes to the deleted webhook: Discord answers 404.
  await startDraftViaApi(page, lobby.draftId);
  await expect
    .poll(() => channelOf(page, lobby.groupId), {
      message: "the channel is marked invalid after the 404",
      timeout: 10_000,
    })
    .toEqual({
      linked: true,
      status: "invalid",
      guildId: FAKE_GUILD_ID,
      channelId: FAKE_CHANNEL_ID,
    });

  await page.reload();
  await expect(page.getByText(/^Canale da ricollegare/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Collega canale" }),
  ).toBeVisible();

  const scrollWidth = await page.evaluate<number>(
    "document.documentElement.scrollWidth",
  );
  expect(scrollWidth).toBeLessThanOrEqual(PHONE_WIDTH);
  await page.screenshot({
    path: "test-results/m5-t4-channel-invalid.png",
    fullPage: true,
  });
});
