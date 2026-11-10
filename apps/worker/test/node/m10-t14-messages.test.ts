import { discordFake } from "@mtg-draft/fakes";
import { draftTitle } from "@mtg-draft/shared";
import { describe, expect, it } from "vitest";
import {
  buildDraftDoneMessage,
  buildDraftStartedMessage,
  buildPickDoneMessage,
  buildRegistrationsOpenMessage,
  buildReminderMessage,
  buildRoundStartedMessage,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T14-AC6, message part: a hostile draft name adds
// no mention and no link in any channel message (D-064; design:
// Integrazione Discord > Messaggi nel canale; D-044, M10-T8-AC3).
//
// Contract:
// - The Worker names a draft in its messages with draftTitle(drafts.name,
//   drafts.cube_name) from @mtg-draft/shared (M10-T14-AC7), and passes the
//   result as MsgDraft.name to the builders of src/notify/messages.ts.
// - With a hostile name (@everyone, @here, <@123>, <@!123>, <@&456>,
//   [x](https://evil…)) every builder (iscrizioni aperte, start, wave of
//   picks, round, end, reminder) keeps allowed_mentions exactly
//   {parse: [], users: <the mentioned players>}, mentions nobody else and
//   has one Markdown link only: the draft link.
// - Bare URLs in a name are out of scope, as in M10-T8.

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "6d1c2b3a-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
const MAX_CONTENT = 2000;
const PLAYERS = ["300000000000000001", "300000000000000002"];

const HOSTILE = [
  "@everyone",
  "@here",
  "<@123>",
  "<@!123>",
  "<@&456>",
  "[x](https://evil.example/steal)",
  "@everyone <@123> [x](https://evil.example/steal)",
];

const FORBIDDEN = [
  "@everyone",
  "@here",
  "<@123>",
  "<@!123>",
  "<@&456>",
  "[x](",
  "[x]",
];

function link(): string {
  return `[Apri il draft](${BASE_URL}/d/${DRAFT_ID})`;
}

function title(name: string | null, cubeName: string | null): string | null {
  expect(draftTitle, "draftTitle exported by @mtg-draft/shared").toBeTypeOf(
    "function",
  );
  return draftTitle(name, cubeName);
}

function msgDraft(name: string | null, cubeName: string | null): MsgDraft {
  return { id: DRAFT_ID, name: title(name, cubeName), baseUrl: BASE_URL };
}

type Built = { kind: string; message: WebhookMessage; users: string[] };

// Every channel message of a draft, built for `draft`.
function everyMessage(draft: MsgDraft): Built[] {
  return [
    {
      kind: "iscrizioni aperte",
      message: buildRegistrationsOpenMessage(draft, PLAYERS),
      users: PLAYERS,
    },
    {
      kind: "start",
      message: buildDraftStartedMessage(draft, PLAYERS),
      users: PLAYERS,
    },
    {
      kind: "pick",
      message: buildPickDoneMessage(draft, {
        round: 1,
        pickNo: 3,
        totalRounds: 3,
        discordIds: PLAYERS,
      }),
      users: PLAYERS,
    },
    {
      kind: "round",
      message: buildRoundStartedMessage(draft, {
        round: 2,
        totalRounds: 3,
        discordIds: PLAYERS,
      }),
      users: PLAYERS,
    },
    { kind: "end", message: buildDraftDoneMessage(draft), users: [] },
    {
      kind: "reminder",
      message: buildReminderMessage(draft, PLAYERS.slice(0, 1)),
      users: PLAYERS.slice(0, 1),
    },
  ];
}

function mentionedIds(content: string): string[] {
  return [...content.matchAll(/<@[!&]?(\d+)>/g)].flatMap((m) =>
    m[1] === undefined ? [] : [m[1]],
  );
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

async function postToFake(message: WebhookMessage): Promise<Response> {
  const id = "1500000000000000014";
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

describe("M10-T14 hostile draft names in the channel messages", () => {
  it("M10-T14-AC6: a draft name with @everyone, <@123> or [x](https://…) adds no mention and no masked link in any message", async () => {
    for (const name of HOSTILE) {
      const draft = msgDraft(name, "Cubo di Alex");
      // The draft name wins over the cube name.
      expect(draft.name, name).toBe(name);
      for (const { kind, message, users } of everyMessage(draft)) {
        const label = `${kind}: ${name}`;
        const { content } = message;
        for (const text of FORBIDDEN) {
          expect(content, `${label}: ${text}`).not.toContain(text);
        }
        expect(content, label).not.toContain("Cubo di Alex");
        // The only Markdown link is the draft link.
        expect(content.match(/\]\(/g), `${label}: masked links`).toHaveLength(
          1,
        );
        expect(content, label).toContain(link());
        // Exactly the mentioned players, nobody else.
        expect(wire(message).allowed_mentions, label).toEqual({
          parse: [],
          users,
        });
        expect(mentionedIds(content), label).toEqual(users);
        expect(content.length, label).toBeLessThanOrEqual(MAX_CONTENT);
        expect((await postToFake(message)).status, `${label}: fake`).toBe(200);
      }
    }
  });

  it("M10-T14-AC6: a hostile cube name used as fallback is just as harmless", () => {
    for (const cubeName of HOSTILE) {
      for (const name of [null, "", "   "]) {
        const draft = msgDraft(name, cubeName);
        expect(draft.name, cubeName).toBe(cubeName);
        for (const { kind, message, users } of everyMessage(draft)) {
          const label = `${kind}: ${cubeName}`;
          for (const text of FORBIDDEN) {
            expect(message.content, `${label}: ${text}`).not.toContain(text);
          }
          expect(message.content.match(/\]\(/g), label).toHaveLength(1);
          expect(wire(message).allowed_mentions, label).toEqual({
            parse: [],
            users,
          });
        }
      }
    }
  });

  it("M10-T14-AC6: the title in every message is the draft name, else the cube name, else none", () => {
    const cases: [string | null, string | null, string][] = [
      ["Draft del lunedì", "Cubo di Alex", " **Draft del lunedì**"],
      [null, "Cubo di Alex", " **Cubo di Alex**"],
      ["  ", "Cubo di Alex", " **Cubo di Alex**"],
      [null, null, ""],
      ["", "  ", ""],
    ];
    for (const [name, cubeName, shown] of cases) {
      const draft = msgDraft(name, cubeName);
      const messages = everyMessage(draft).map((b) => b.message.content);
      const [open, started, , round, done] = messages;
      const label = JSON.stringify([name, cubeName]);
      expect(open, label).toMatch(
        new RegExp(
          `^Iscrizioni aperte per il draft${regexEscape(shown)}: partecipa!`,
        ),
      );
      expect(started, label).toMatch(
        new RegExp(`^Il draft${regexEscape(shown)} è iniziato!`),
      );
      expect(round, label).toContain(`nel draft${shown}.`);
      expect(done, label).toMatch(
        new RegExp(`^Il draft${regexEscape(shown)} è finito`),
      );
      if (shown === "") {
        for (const content of messages) {
          expect(content, label).not.toContain("**");
        }
      }
    }
  });
});

function regexEscape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
