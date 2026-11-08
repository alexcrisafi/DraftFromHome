import { describe, expect, it } from "vitest";
import { readWebhookKey } from "../src/config";
import {
  decryptWebhookToken,
  encryptWebhookToken,
} from "../src/discord/webhook-crypto";

// Unit tests for the webhook token encryption helpers (D-044).

const KEY = readWebhookKey({
  WEBHOOK_ENCRYPTION_KEY: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
});
const CONTEXT = { groupId: "group-1", webhookId: "1234" };

function key(): Uint8Array {
  if (KEY === undefined) {
    throw new Error("test key not read");
  }
  return KEY;
}

describe("webhook token encryption", () => {
  it("decrypts what it encrypts, with a new IV every time", async () => {
    const first = await encryptWebhookToken(key(), "secret.token", CONTEXT);
    const second = await encryptWebhookToken(key(), "secret.token", CONTEXT);
    expect(first).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(first).not.toBe(second);
    expect(await decryptWebhookToken(key(), first, CONTEXT)).toBe(
      "secret.token",
    );
  });

  it("rejects another context or a malformed value", async () => {
    const stored = await encryptWebhookToken(key(), "secret.token", CONTEXT);
    await expect(
      decryptWebhookToken(key(), stored, { ...CONTEXT, groupId: "group-2" }),
    ).rejects.toThrow();
    await expect(
      decryptWebhookToken(key(), "v2.abc.def", CONTEXT),
    ).rejects.toThrow();
  });

  it("reads only a 32-byte base64 key", () => {
    expect(readWebhookKey({})).toBeUndefined();
    expect(readWebhookKey({ WEBHOOK_ENCRYPTION_KEY: "" })).toBeUndefined();
    expect(readWebhookKey({ WEBHOOK_ENCRYPTION_KEY: "AAAA" })).toBeUndefined();
    expect(
      readWebhookKey({ WEBHOOK_ENCRYPTION_KEY: "not base64!" }),
    ).toBeUndefined();
    expect(key().byteLength).toBe(32);
  });
});
