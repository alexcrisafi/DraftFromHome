import { describe, expect, it } from "vitest";
import {
  FAKE_CHANNEL_ID,
  FAKE_GUILD_ID,
  discordFake,
  fakeExternalFetch,
} from "../src/index.ts";

// Fake checks for M2-T4 and M5 (D-020, D-044), not acceptance tests:
// - Get Webhook with Token answers the webhook (plan B checks a pasted URL
//   with it) or 401 with a wrong token.
// - Execute Webhook refuses `allowed_mentions.parse` with "users" together
//   with a non-empty `users` list, like Discord (50035). An empty list is
//   allowed.
// - Delete Webhook with Token answers 204; afterwards Get Webhook, Execute
//   Webhook and a second delete answer 404 Unknown Webhook (10015), which
//   the app turns into an invalid channel (M5-T4).
//
// The message store is shared in the process: every check uses its own
// webhook id.

const PREFIX = "fake-webhook-token.";

function webhookId(): string {
  // 19 digits, unique per call.
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  return `13${String(random).padStart(10, "0")}0000000`;
}

async function listMessages(id: string): Promise<unknown[]> {
  const res = await discordFake.fetch(
    new Request(`https://discord.com/messages?webhook_id=${id}`),
  );
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`expected an array, got ${JSON.stringify(body)}`);
  }
  return body;
}

async function execute(id: string, body: unknown): Promise<Response> {
  return discordFake.fetch(
    new Request(
      `https://discord.com/api/v10/webhooks/${id}/${PREFIX}${id}?wait=true`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  );
}

describe("Discord fake: Get Webhook with Token", () => {
  it("answers the webhook on /api and /api/v10", async () => {
    const id = webhookId();
    for (const base of ["/api", "/api/v10"]) {
      const res = await discordFake.fetch(
        new Request(`https://discord.com${base}/webhooks/${id}/${PREFIX}${id}`),
      );
      expect(res.status, base).toBe(200);
      const body: unknown = await res.json();
      expect(body, base).toMatchObject({
        id,
        type: 1,
        guild_id: FAKE_GUILD_ID,
        channel_id: FAKE_CHANNEL_ID,
        name: expect.any(String) as unknown,
      });
      expect(body, base).not.toHaveProperty("user");
    }
  });

  it("answers 401 with a wrong token", async () => {
    const id = webhookId();
    const res = await discordFake.fetch(
      new Request(`https://discord.com/api/webhooks/${id}/${PREFIX}${id}x`),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 50027 });
  });

  it("is served for discordapp.com, ptb.discord.com and canary.discord.com", async () => {
    const id = webhookId();
    for (const host of [
      "discordapp.com",
      "ptb.discord.com",
      "canary.discord.com",
    ]) {
      const res = await fakeExternalFetch(
        new Request(`https://${host}/api/webhooks/${id}/${PREFIX}${id}`),
      );
      expect(res.status, host).toBe(200);
    }
  });
});

describe("Discord fake: allowed_mentions in Execute Webhook", () => {
  it("refuses parse with users together with a users list (50035) and stores nothing", async () => {
    const id = webhookId();
    const res = await execute(id, {
      content: "<@123> hello",
      allowed_mentions: { parse: ["users"], users: ["123"] },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 50035 });

    const roles = await execute(id, {
      content: "<@&456> hello",
      allowed_mentions: { parse: ["roles"], roles: ["456"] },
    });
    expect(roles.status).toBe(400);
    expect(await listMessages(id)).toEqual([]);
  });

  it("accepts an empty parse with users, parse alone and parse with an empty users list", async () => {
    const id = webhookId();
    const bodies = [
      { allowed_mentions: { parse: [], users: ["123"] } },
      { allowed_mentions: { parse: ["users"] } },
      { allowed_mentions: { parse: ["users"], users: [] } },
      { allowed_mentions: { users: ["123"] } },
    ];
    for (const [index, extra] of bodies.entries()) {
      const res = await execute(id, { content: `<@123> ${index}`, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(200);
    }
    expect(await listMessages(id)).toHaveLength(bodies.length);
  });
});

describe("Discord fake: Delete Webhook with Token", () => {
  it("answers 204, then 404 Unknown Webhook for every call to that webhook", async () => {
    const id = webhookId();
    const url = `https://discord.com/api/v10/webhooks/${id}/${PREFIX}${id}`;
    expect((await execute(id, { content: "before" })).status).toBe(200);

    const wrongToken = await discordFake.fetch(
      new Request(`${url}x`, { method: "DELETE" }),
    );
    expect(wrongToken.status).toBe(401);

    const deleted = await discordFake.fetch(
      new Request(url, { method: "DELETE" }),
    );
    expect(deleted.status).toBe(204);

    const sent = await execute(id, { content: "after" });
    expect(sent.status).toBe(404);
    expect(await sent.json()).toEqual({
      message: "Unknown Webhook",
      code: 10015,
    });
    const got = await discordFake.fetch(new Request(url));
    expect(got.status).toBe(404);
    const again = await discordFake.fetch(
      new Request(url, { method: "DELETE" }),
    );
    expect(again.status).toBe(404);
    expect(await listMessages(id)).toHaveLength(1);
  });

  it("leaves the other webhooks working", async () => {
    const gone = webhookId();
    const other = webhookId();
    await discordFake.fetch(
      new Request(`https://discord.com/api/webhooks/${gone}/${PREFIX}${gone}`, {
        method: "DELETE",
      }),
    );
    expect((await execute(other, { content: "still here" })).status).toBe(200);
  });
});
