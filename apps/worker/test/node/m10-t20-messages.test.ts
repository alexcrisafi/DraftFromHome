import { discordFake } from "@mtg-draft/fakes";
import { describe, expect, it } from "vitest";
import * as messages from "../../src/notify/messages";
import {
  msgDraft,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T20-AC4, message part: the «draft eliminato»
// message (D-077, A-072; design: Integrazione Discord > Messaggi nel canale;
// D-044).
//
// Contract the implementer must meet (M10-T20 plan, part a):
// - buildDraftDeletedMessage(draft: MsgDraft): WebhookMessage, a pure
//   function exported by src/notify/messages.ts. Text «Il draft **<name>** è
//   stato eliminato.», the name made harmless with the same bold-name helper
//   as the other messages (safeName). MsgDraft.name comes from msgDraft():
//   the draft name, else the cube name. Without both (null, "" or blank):
//   «Il draft è stato eliminato.» (A-072).
// - No link to the draft (it no longer exists), nobody mentioned:
//   allowed_mentions exactly {parse: [], users: []}, no flags (the caller
//   applies silentAtNight).
// - A hostile name (@everyone, <@123>, a Markdown link) adds no mention and
//   no link.

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "6d1c2b3a-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
const MAX_CONTENT = 2000;

type Builder = (draft: MsgDraft) => WebhookMessage;

function build(draft: MsgDraft): WebhookMessage {
  const builder = (messages as Record<string, unknown>)
    .buildDraftDeletedMessage;
  expect(
    builder,
    "buildDraftDeletedMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return (builder as Builder)(draft);
}

function draft(name: string | null, cubeName: string | null = null): MsgDraft {
  return msgDraft({ id: DRAFT_ID, name, cubeName }, BASE_URL);
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

async function postToFake(message: WebhookMessage): Promise<Response> {
  const id = "1500000000000000020";
  return discordFake.fetch(
    new Request(
      `https://discord.com/api/v10/webhooks/${id}/fake-webhook-token.${id}?wait=true`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
      },
    ),
  );
}

async function expectHarmless(
  message: WebhookMessage,
  label: string,
): Promise<void> {
  expect(wire(message), label).toEqual({
    content: message.content,
    allowed_mentions: { parse: [], users: [] },
  });
  expect(message.content.length, label).toBeLessThanOrEqual(MAX_CONTENT);
  expect(message.content, label).not.toMatch(/<@[!&]?\d+>/);
  expect(message.content, label).not.toMatch(/@(everyone|here)/);
  expect(message.content, label).not.toContain("](");
  // No link to the app (bare URLs in a name are out of scope, as in M10-T8).
  expect(message.content, label).not.toContain(BASE_URL);
  expect(message.content, label).not.toContain(`/d/${DRAFT_ID}`);
  expect((await postToFake(message)).status, `${label}: fake answer`).toBe(200);
}

describe("M10-T20 draft deleted message", () => {
  it("M10-T20-AC4: «Il draft **X** è stato eliminato.» with the draft name, no link, empty allowed_mentions", async () => {
    const message = build(draft("Cubo di Natale", "Vintage Cube"));
    expect(message.content).toBe(
      "Il draft **Cubo di Natale** è stato eliminato.",
    );
    expect(message.content).not.toMatch(/https?:\/\//);
    await expectHarmless(message, "named");
  });

  it("M10-T20-AC4: without a draft name the message names the cube", async () => {
    for (const name of [null, "", "   "]) {
      const message = build(draft(name, "Vintage Cube"));
      expect(message.content, JSON.stringify(name)).toBe(
        "Il draft **Vintage Cube** è stato eliminato.",
      );
      await expectHarmless(message, JSON.stringify(name));
    }
  });

  it("M10-T20-AC4: without draft and cube name the text is «Il draft è stato eliminato.» (A-072)", async () => {
    for (const [name, cubeName] of [
      [null, null],
      ["", ""],
      ["  ", null],
    ] as const) {
      const message = build(draft(name, cubeName));
      expect(message.content, JSON.stringify([name, cubeName])).toBe(
        "Il draft è stato eliminato.",
      );
      expect(message.content).not.toContain("**");
      expect(message.content).not.toContain("Nuovo draft");
      await expectHarmless(message, JSON.stringify([name, cubeName]));
    }
  });

  it("M10-T20-AC4: @everyone, <@123> and a Markdown link in the name add no mention and no link", async () => {
    for (const hostile of [
      "@everyone",
      "@here",
      "<@123>",
      "<@!123>",
      "<@&456>",
      "[x](https://evil.example/steal)",
      "@everyone <@123> [x](https://evil.example/steal)",
    ]) {
      const message = build(draft(hostile));
      expect(message.content, hostile).toMatch(
        /^Il draft \*\*.+\*\* è stato eliminato\.$/,
      );
      await expectHarmless(message, hostile);
    }
  });

  it("M10-T20-AC4: a 300-character name keeps the message within the Discord limit", async () => {
    const message = build(draft("N".repeat(300)));
    expect(message.content.length).toBeLessThanOrEqual(MAX_CONTENT);
    expect(message.content).toMatch(
      /^Il draft \*\*N+…\*\* è stato eliminato\.$/,
    );
    await expectHarmless(message, "long");
  });
});
