import { describe, expect, it } from "vitest";
import {
  buildAutopickMessage,
  buildReminderMessage,
  safeName,
  silentAtNight,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T9 part b2, message part (M10-T9-AC16, AC17;
// D-059, A-059, A-042).
//
// Contract (M10-T9 b2 plan; the builder name and signature are this test's
// choice, in the style of the other builders of src/notify/messages.ts):
// - buildAutopickMessage(draft: MsgDraft, playerName: string): WebhookMessage
//   «Tempo scaduto per **<name>** nel draft **<draft>**: l'app ha scelto al
//   suo posto.» + " " + the draft link, as the other messages.
// - The player name goes through safeName (no mentions, no Markdown, one
//   line); the draft name as in every other message (boldName).
// - allowed_mentions is exactly {parse: [], users: []}: nobody is mentioned.
// - No card names or indices: the builder takes none.
// - silentAtNight works on it as on the other draft messages (A-042).

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "0b7e4c1a-9d2f-4e3b-8a6c-5f4e3d2c1b0a";
const MAX_CONTENT = 2000;
const SUPPRESS_NOTIFICATIONS = 4096;

function draft(name: string | null): MsgDraft {
  return { id: DRAFT_ID, name, baseUrl: BASE_URL };
}

function link(): string {
  return `[Apri il draft](${BASE_URL}/d/${DRAFT_ID})`;
}

function build(d: MsgDraft, playerName: string): WebhookMessage {
  expect(
    buildAutopickMessage,
    "buildAutopickMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return buildAutopickMessage(d, playerName);
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

function mentionLike(content: string): string[] {
  return [...content.matchAll(/<@[!&]?\d+>|@everyone|@here/g)].map((m) => m[0]);
}

describe("M10-T9 «tempo scaduto» message", () => {
  it("M10-T9-AC16: the exact text with the player, the draft and the link", () => {
    const message = build(draft("Cubo di Natale"), "Marco");
    expect(wire(message)).toStrictEqual({
      content: `Tempo scaduto per **Marco** nel draft **Cubo di Natale**: l'app ha scelto al suo posto. ${link()}`,
      allowed_mentions: { parse: [], users: [] },
    });
  });

  it("M10-T9-AC16: allowed_mentions is {parse: [], users: []} and the content mentions nobody", () => {
    for (const [d, name] of [
      [draft("Cubo"), "Marco"],
      [draft(null), "Marco"],
      [draft("<@123456789012345678> @everyone"), "@here <@!98765432109876543>"],
    ] as const) {
      const message = build(d, name);
      expect(message.allowed_mentions).toStrictEqual({ parse: [], users: [] });
      expect(mentionLike(message.content), message.content).toEqual([]);
      expect(message.content.length).toBeLessThanOrEqual(MAX_CONTENT);
      expect(message.content).toContain(link());
    }
  });

  it("M10-T9-AC16: the player name is made harmless with safeName", () => {
    const hostile =
      "Mar*co_ <@123456789012345678> @everyone [x](https://evil.invalid)\nriga";
    const message = build(draft("Cubo"), hostile);
    expect(message.content).toBe(
      `Tempo scaduto per **${safeName(hostile)}** nel draft **Cubo**: l'app ha scelto al suo posto. ${link()}`,
    );
    expect(message.content).not.toContain("\n");
    expect(message.content).not.toContain("<@123456789012345678>");
    expect(message.content).not.toContain("@everyone");
    expect(message.content).not.toContain("[x](https://evil.invalid)");
    expect(message.allowed_mentions).toStrictEqual({ parse: [], users: [] });

    // A very long name still fits the content limit.
    const long = build(draft("Cubo ".repeat(60)), "Marco ".repeat(400));
    expect(long.content.length).toBeLessThanOrEqual(MAX_CONTENT);
    expect(long.content).toContain(link());
  });

  it("M10-T9-AC16: the draft name follows the other messages: made harmless, and left out without a name", () => {
    const hostile = "Cubo <@123456789012345678> **bold**";
    expect(build(draft(hostile), "Marco").content).toBe(
      `Tempo scaduto per **Marco** nel draft **${safeName(hostile)}**: l'app ha scelto al suo posto. ${link()}`,
    );
    expect(build(draft(null), "Marco").content).toBe(
      `Tempo scaduto per **Marco** nel draft: l'app ha scelto al suo posto. ${link()}`,
    );
  });

  it("M10-T9-AC16: silent at night like the other draft messages (A-042), content and mentions unchanged", () => {
    const message = build(draft("Cubo"), "Marco");
    // 02:00 UTC: night in UTC, day in UTC+10.
    const now = Date.UTC(2026, 10, 10, 2, 0, 0);
    const night = silentAtNight(message, ["Etc/GMT-10", "UTC"], now);
    expect(night.flags).toBe(SUPPRESS_NOTIFICATIONS);
    expect(night.content).toBe(message.content);
    expect(night.allowed_mentions).toStrictEqual({ parse: [], users: [] });
    const day = silentAtNight(message, ["Etc/GMT-10"], now);
    expect(day.flags ?? 0).toBe(0);
    expect(day.content).toBe(message.content);
  });

  it("M10-T9-AC17: the builder takes no card data: the message has no card name or index", () => {
    const message = build(draft("Cubo"), "Marco");
    // Only the player, the draft and the link: no digits apart from the
    // draft id in the link.
    const withoutLink = message.content.replace(link(), "");
    expect(withoutLink).not.toMatch(/\d/);
  });
});

// ---- M10-T9 part c: the reminder text (M10-T9-AC21; D-059, A-060) ----------
//
// Contract (M10-T9c plan): buildReminderMessage(draft, discordIds) keeps its
// signature. One mentioned id: «Hey <@a>, devi aprire il pacchetto nel draft
// **X**!»; more: «Hey <@a> <@b>, dovete aprire il pacchetto nel draft
// **X**!»; then " " and the draft link, as the other messages. The ids are
// mentioned once each, in the given order; allowed_mentions.users is exactly
// them. Without a draft name the bold part is left out, as in every other
// message («… nel draft!»).

const ID_A = "100000000000000001";
const ID_B = "100000000000000002";
const ID_C = "100000000000000003";

describe("M10-T9 reminder message", () => {
  it("M10-T9-AC21: one late player: «Hey <@id>, devi aprire il pacchetto nel draft **X**!» with the link", () => {
    expect(
      wire(buildReminderMessage(draft("Cubo di Natale"), [ID_A])),
    ).toStrictEqual({
      content: `Hey <@${ID_A}>, devi aprire il pacchetto nel draft **Cubo di Natale**! ${link()}`,
      allowed_mentions: { parse: [], users: [ID_A] },
    });
  });

  it("M10-T9-AC21: several late players: «Hey <@a> <@b>, dovete aprire il pacchetto nel draft **X**!», one message", () => {
    expect(
      wire(buildReminderMessage(draft("Cubo di Natale"), [ID_A, ID_B])),
    ).toStrictEqual({
      content: `Hey <@${ID_A}> <@${ID_B}>, dovete aprire il pacchetto nel draft **Cubo di Natale**! ${link()}`,
      allowed_mentions: { parse: [], users: [ID_A, ID_B] },
    });
    expect(
      buildReminderMessage(draft("Cubo"), [ID_A, ID_B, ID_C]).content,
    ).toBe(
      `Hey <@${ID_A}> <@${ID_B}> <@${ID_C}>, dovete aprire il pacchetto nel draft **Cubo**! ${link()}`,
    );
  });

  it("M10-T9-AC21: a repeated id is one player: mentioned once, singular", () => {
    const message = buildReminderMessage(draft("Cubo"), [ID_A, ID_A]);
    expect(message.content).toBe(
      `Hey <@${ID_A}>, devi aprire il pacchetto nel draft **Cubo**! ${link()}`,
    );
    expect(message.allowed_mentions).toStrictEqual({
      parse: [],
      users: [ID_A],
    });
  });

  it("M10-T9-AC21: the draft name is made harmless, and left out without a name", () => {
    const hostile = "Cubo <@123456789012345678> @everyone **x**";
    const named = buildReminderMessage(draft(hostile), [ID_A]);
    expect(named.content).toBe(
      `Hey <@${ID_A}>, devi aprire il pacchetto nel draft **${safeName(hostile)}**! ${link()}`,
    );
    expect(mentionLike(named.content)).toEqual([`<@${ID_A}>`]);
    expect(named.allowed_mentions).toStrictEqual({ parse: [], users: [ID_A] });
    expect(buildReminderMessage(draft(null), [ID_A, ID_B]).content).toBe(
      `Hey <@${ID_A}> <@${ID_B}>, dovete aprire il pacchetto nel draft! ${link()}`,
    );
  });

  it("M10-T9-AC21: with 8 players and a very long name it fits Discord and keeps the link", () => {
    const ids = Array.from(
      { length: 8 },
      (_, i) => `10000000000000000${String(i + 1)}`,
    );
    const message = buildReminderMessage(draft("Cubo ".repeat(60)), ids);
    expect(message.content.length).toBeLessThanOrEqual(MAX_CONTENT);
    expect(message.content).toContain(link());
    expect(
      message.content.startsWith(
        `Hey ${ids.map((id) => `<@${id}>`).join(" ")}, dovete aprire il pacchetto nel draft **`,
      ),
    ).toBe(true);
    expect(message.allowed_mentions).toStrictEqual({ parse: [], users: ids });
  });
});
