import { discordFake } from "@mtg-draft/fakes";
import { describe, expect, it } from "vitest";
import {
  buildRegistrationsOpenMessage,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T8 (message part): the «iscrizioni aperte»
// message (D-058; design: Integrazione Discord > Messaggi nel canale; A-049,
// A-050, A-051, D-044).
//
// Contract (M10-T8 plan):
// - buildRegistrationsOpenMessage(draft, discordIds): a pure function in
//   src/notify/messages.ts. Text:
//   «Iscrizioni aperte per il draft **name**: partecipa!» + the mentions +
//   «[Apri il draft](<baseUrl>/d/<id>)», parts joined by one space. Without a
//   name: «Iscrizioni aperte per il draft: partecipa!».
// - The mentions are the given ids without duplicates, at most 50, in the
//   given order (A-050: the caller passes them by date of joining the group).
// - allowed_mentions = { parse: [], users: exactly the mentioned ids }; with
//   no ids, users [] (A-051).
// - The cube name is made harmless (safeName, at most 100 characters), so
//   content stays within 2000 characters with a 300-char name and 50
//   mentions of 20 digits.

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "6d1c2b3a-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
const MAX_CONTENT = 2000;
// A-050.
const MAX_MENTIONS = 50;

function draft(name: string | null): MsgDraft {
  return { id: DRAFT_ID, name, baseUrl: BASE_URL };
}

function link(): string {
  return `[Apri il draft](${BASE_URL}/d/${DRAFT_ID})`;
}

function build(d: MsgDraft, ids: string[]): WebhookMessage {
  expect(
    buildRegistrationsOpenMessage,
    "buildRegistrationsOpenMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return buildRegistrationsOpenMessage(d, ids);
}

// `count` distinct Discord ids of `digits` digits.
function ids(count: number, digits = 18): string[] {
  return Array.from({ length: count }, (_, i) => {
    const tail = String(i + 1).padStart(4, "0");
    return `3${"0".repeat(digits - 5)}${tail}`;
  });
}

function mentionedIds(content: string): string[] {
  return [...content.matchAll(/<@!?(\d+)>/g)].flatMap((m) =>
    m[1] === undefined ? [] : [m[1]],
  );
}

function mentions(list: string[]): string {
  return list.map((id) => `<@${id}>`).join(" ");
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

async function postToFake(message: WebhookMessage): Promise<Response> {
  const id = "1500000000000000008";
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

async function expectValidMessage(
  message: WebhookMessage,
  expected: string[],
  label: string,
): Promise<void> {
  expect(message.content.length, label).toBeLessThanOrEqual(MAX_CONTENT);
  expect(message.content, label).toContain(link());
  expect(wire(message).allowed_mentions, label).toEqual({
    parse: [],
    users: expected,
  });
  expect(mentionedIds(message.content), label).toEqual(expected);
  expect((await postToFake(message)).status, `${label}: fake answer`).toBe(200);
}

describe("M10-T8 registrations open message", () => {
  it("M10-T8-AC1: «Iscrizioni aperte per il draft **X**: partecipa!» with the mentions and the link to the draft", async () => {
    const members = ids(2);
    const message = build(draft("Cubo di Alex"), members);
    expect(message.content).toBe(
      `Iscrizioni aperte per il draft **Cubo di Alex**: partecipa! ${mentions(members)} ${link()}`,
    );
    await expectValidMessage(message, members, "named");
  });

  it("M10-T8-AC1: without a cube name the text is «Iscrizioni aperte per il draft: partecipa!»", async () => {
    const members = ids(2);
    for (const name of [null, "", "   "]) {
      const message = build(draft(name), members);
      expect(message.content, JSON.stringify(name)).toBe(
        `Iscrizioni aperte per il draft: partecipa! ${mentions(members)} ${link()}`,
      );
      expect(message.content).not.toContain("**");
      await expectValidMessage(message, members, JSON.stringify(name));
    }
  });

  it("M10-T8-AC1: the cube name is made harmless like in the other messages", () => {
    const message = build(draft("Cubo *bold* _x_"), ids(1));
    expect(message.content).toContain(
      "Iscrizioni aperte per il draft **Cubo \\*bold\\* \\_x\\_**: partecipa!",
    );
  });

  it("M10-T8-AC2: allowed_mentions is explicit with exactly the mentioned users; duplicates are mentioned once", async () => {
    const [a = "", b = "", c = ""] = ids(3);
    const message = build(draft("Cubo di Alex"), [a, b, a, c, b]);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [a, b, c] });
    await expectValidMessage(message, [a, b, c], "duplicates");
  });

  it("M10-T8-AC2: with no one to mention the message has no mentions and users [] (A-051)", async () => {
    const message = build(draft("Cubo di Alex"), []);
    expect(message.content).toBe(
      `Iscrizioni aperte per il draft **Cubo di Alex**: partecipa! ${link()}`,
    );
    expect(wire(message).allowed_mentions).toEqual({ parse: [], users: [] });
    expect(message.content).not.toContain("<@");
    await expectValidMessage(message, [], "no mentions");
  });
});

describe("M10-T8 hostile names and length", () => {
  it("M10-T8-AC3: a cube name with @everyone, <@123> or [x](https://…) adds no mentions and no masked link", async () => {
    const members = ids(2);
    const hostile = [
      "@everyone",
      "@here",
      "<@123>",
      "<@!123>",
      "<@&456>",
      "[x](https://evil.example/steal)",
      "@everyone <@123> [x](https://evil.example/steal)",
    ];
    for (const name of hostile) {
      const message = build(draft(name), members);
      const { content } = message;
      for (const text of [
        "@everyone",
        "@here",
        "<@123>",
        "<@!123>",
        "<@&456>",
        "[x](",
        "[x]",
      ]) {
        expect(content, `${name}: ${text}`).not.toContain(text);
      }
      // The only Markdown link is the draft link.
      expect(content.match(/\]\(/g), `${name}: masked links`).toHaveLength(1);
      expect(content, name).toContain(link());
      expect(message.allowed_mentions, name).toEqual({
        parse: [],
        users: members,
      });
      await expectValidMessage(message, members, name);
    }
  });

  it("M10-T8-AC3: with a 300-char name and 50 mentions of 20 digits, content stays within 2000 characters", async () => {
    const members = ids(MAX_MENTIONS, 20);
    expect(members.every((id) => id.length === 20)).toBe(true);
    // Plain words, Markdown that doubles when escaped, and @ that gets a
    // zero-width space: the worst cases for the length.
    const names = [
      "Cubo ".repeat(60),
      "*".repeat(300),
      "[]".repeat(150),
      "@".repeat(300),
      "<@123>".repeat(50),
    ];
    for (const name of names) {
      expect([...name], "name length").toHaveLength(300);
      const message = build(draft(name), members);
      await expectValidMessage(message, members, `${name.slice(0, 10)}…`);
    }
  });

  it("M10-T8-AC3: with more than 50 ids only the first 50, in the given order, are mentioned (A-050)", async () => {
    const members = ids(55, 20);
    // Not sorted, so «the first 50» means the order given by the caller.
    const order = [...members].reverse();
    const message = build(draft("Cubo di Alex"), order);
    const expected = order.slice(0, MAX_MENTIONS);
    expect(message.allowed_mentions).toEqual({ parse: [], users: expected });
    await expectValidMessage(message, expected, "55 ids");

    // Duplicates do not take a place among the 50.
    const [first = ""] = order;
    const withDuplicates = [first, first, ...order];
    expect(
      build(draft("Cubo di Alex"), withDuplicates).allowed_mentions,
    ).toEqual({ parse: [], users: expected });
  });
});
