import { describe, expect, it } from "vitest";
import * as messages from "../../src/notify/messages";
import {
  msgDraft,
  safeName,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T38-AC3, message part: the «si è unito» and «è
// stato aggiunto» messages (D-096, A-081; design: Integrazione Discord >
// Messaggi nel canale; M10-T14-AC6).
//
// Contract the implementer must meet (M10-T38 plan):
// - buildPlayerJoinedMessage(draft: MsgDraft, discordId: string) and
//   buildPlayerAddedMessage(draft: MsgDraft, discordId: string), pure
//   functions exported by src/notify/messages.ts, returning WebhookMessage.
// - Joined: «<@id> si è unito al draft "<safeName(name)>"»; added: «<@id> è
//   stato aggiunto al draft "<safeName(name)>"». MsgDraft.name comes from
//   msgDraft(): the draft name, else the cube name. Without both (null, ""
//   or blank): «<@id> si è unito al draft» / «<@id> è stato aggiunto al
//   draft», no quotes. Nothing else in the content (no link).
// - allowed_mentions exactly {parse: [], users: [discordId]}, no flags (the
//   caller applies silentAtNight, A-082).

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "6d1c2b3a-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
const DISCORD_ID = "100000000000000777";

type Builder = (draft: MsgDraft, discordId: string) => WebhookMessage;

function builder(name: string): Builder {
  const fn = (messages as Record<string, unknown>)[name];
  expect(fn, `${name} exported by src/notify/messages.ts`).toBeTypeOf(
    "function",
  );
  return fn as Builder;
}

function draft(name: string | null, cubeName: string | null = null): MsgDraft {
  return msgDraft({ id: DRAFT_ID, name, cubeName }, BASE_URL);
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

const CASES = [
  { fn: "buildPlayerJoinedMessage", verb: "si è unito al draft" },
  { fn: "buildPlayerAddedMessage", verb: "è stato aggiunto al draft" },
] as const;

describe("M10-T38 join messages", () => {
  for (const { fn, verb } of CASES) {
    it(`M10-T38-AC3: ${fn} gives «<@id> ${verb} "Nome"» and mentions only that user`, () => {
      const message = builder(fn)(draft("Draft del venerdì"), DISCORD_ID);
      expect(wire(message)).toEqual({
        content: `<@${DISCORD_ID}> ${verb} "Draft del venerdì"`,
        allowed_mentions: { parse: [], users: [DISCORD_ID] },
      });
    });

    it(`M10-T38-AC3: ${fn} uses the cube name when the draft has no name`, () => {
      const message = builder(fn)(draft(null, "Cubo di Alex"), DISCORD_ID);
      expect(message.content).toBe(`<@${DISCORD_ID}> ${verb} "Cubo di Alex"`);
    });

    it(`M10-T38-AC3: ${fn} without any name has no quotes`, () => {
      for (const [name, cube] of [
        [null, null],
        ["", null],
        ["   ", "  "],
      ] as const) {
        const message = builder(fn)(draft(name, cube), DISCORD_ID);
        expect(wire(message), JSON.stringify([name, cube])).toEqual({
          content: `<@${DISCORD_ID}> ${verb}`,
          allowed_mentions: { parse: [], users: [DISCORD_ID] },
        });
      }
    });

    it(`M10-T38-AC3: ${fn} makes a hostile name harmless with safeName`, () => {
      const hostile = "@everyone <@123> [x](https://evil.invalid)";
      const message = builder(fn)(draft(hostile), DISCORD_ID);
      expect(message.content).toBe(
        `<@${DISCORD_ID}> ${verb} "${safeName(hostile)}"`,
      );
      expect(message.content).not.toMatch(/@(everyone|here)/);
      expect(message.content).not.toContain("<@123>");
      expect(message.content).not.toContain("](");
      expect(message.allowed_mentions).toEqual({
        parse: [],
        users: [DISCORD_ID],
      });
    });
  }
});
