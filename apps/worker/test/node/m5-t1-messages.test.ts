import { discordFake } from "@mtg-draft/fakes";
import { describe, expect, it } from "vitest";
import {
  buildChannelLinkedMessage,
  buildDraftDoneMessage,
  buildDraftStartedMessage,
  buildReminderMessage,
  buildRoundStartedMessage,
  buildYourTurnMessage,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M5-T1: the Discord messages are built by pure
// functions (design: Integrazione Discord > Messaggi nel canale; Promemoria e
// fascia notturna; D-044, A-001, A-026).
//
// - Every message: content at most 2000 characters, the link
//   `${baseUrl}/d/${id}`, `allowed_mentions` always explicit with
//   `parse: []` and `users` = exactly the mentioned Discord ids, without
//   duplicates.
// - «Draft finito» mentions nobody (A-026).
// - Names are made harmless: a draft or group name cannot add mentions.
// - «Tocca a te» has flags = 4096 (SUPPRESS_NOTIFICATIONS) when the player's
//   local time is 00:00–07:59 (A-001); otherwise no flags.
//
// `now` is epoch milliseconds, like every clock in the Worker.

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "6f1c2a4e-1b7d-4c3a-9e2f-0a1b2c3d4e5f";
const MAX_CONTENT = 2000;
// Daytime in Rome (CET): 14:00 local.
const ROME_DAY = Date.parse("2026-01-15T13:00:00Z");

const PLAYERS = [
  "100000000000000001",
  "100000000000000002",
  "100000000000000003",
  "100000000000000004",
  "100000000000000005",
  "100000000000000006",
  "100000000000000007",
  "1000000000000000008",
];

const LONG_NAME = "Cubo ".repeat(60);

function draft(name: string | null): MsgDraft {
  return { id: DRAFT_ID, name, baseUrl: BASE_URL };
}

type Builder = {
  type: string;
  // Builds the message mentioning `ids` (ignored by the done message).
  build(d: MsgDraft, ids: string[]): WebhookMessage;
  // Mentions the type is expected to make for `ids`.
  mentions(ids: string[]): string[];
};

const unique = (ids: string[]) => [...new Set(ids)];

const BUILDERS: Builder[] = [
  {
    type: "draft started",
    build: (d, ids) => buildDraftStartedMessage(d, ids),
    mentions: unique,
  },
  {
    type: "your turn",
    // Only one player is mentioned: the first id.
    build: (d, ids) =>
      buildYourTurnMessage(
        d,
        {
          discordId: ids[0] ?? PLAYERS[0] ?? "",
          timeZone: "Europe/Rome",
          packsWaiting: 2,
        },
        ROME_DAY,
      ),
    mentions: (ids) => [ids[0] ?? PLAYERS[0] ?? ""],
  },
  {
    type: "reminder",
    build: (d, ids) => buildReminderMessage(d, ids),
    mentions: unique,
  },
  {
    type: "round started",
    build: (d, ids) =>
      buildRoundStartedMessage(d, {
        round: 2,
        totalRounds: 3,
        discordIds: ids,
      }),
    mentions: unique,
  },
  {
    type: "draft done",
    build: (d) => buildDraftDoneMessage(d),
    mentions: () => [],
  },
];

// Ids of the user mentions in the content, active form only.
function mentionedIds(content: string): string[] {
  return [...content.matchAll(/<@!?(\d+)>/g)].flatMap((m) =>
    m[1] === undefined ? [] : [m[1]],
  );
}

function sorted(ids: string[]): string[] {
  return [...ids].sort();
}

// Execute Webhook on the Discord fake, with the message as sent.
async function postToFake(message: WebhookMessage): Promise<Response> {
  const id = "1500000000000000001";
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
  expectedMentions: string[],
  label: string,
): Promise<void> {
  expect(message.content.length, label).toBeLessThanOrEqual(MAX_CONTENT);
  expect(message.content, label).toContain(`${BASE_URL}/d/${DRAFT_ID}`);
  expect(message.allowed_mentions.parse, label).toEqual([]);
  const users = message.allowed_mentions.users;
  expect(new Set(users).size, `${label}: duplicates`).toBe(users.length);
  expect(sorted(users), label).toEqual(sorted(unique(expectedMentions)));
  // The content mentions exactly the allowed users.
  expect(sorted(unique(mentionedIds(message.content))), label).toEqual(
    sorted(unique(expectedMentions)),
  );
  const res = await postToFake(message);
  expect(res.status, `${label}: fake answer`).toBe(200);
}

function builder(type: string): Builder {
  const found = BUILDERS.find((b) => b.type === type);
  if (found === undefined) {
    throw new Error(`no builder ${type}`);
  }
  return found;
}

describe("M5-T1 message builders", () => {
  for (const type of BUILDERS.map((b) => b.type)) {
    it(`M5-T1-AC1: ${type} has content ≤ 2000, the draft link and only the mentioned users`, async () => {
      const b = builder(type);
      const cases: [string, MsgDraft, string[]][] = [
        ["short name, 2 players", draft("Cubo di Alex"), PLAYERS.slice(0, 2)],
        ["no name, 1 player", draft(null), PLAYERS.slice(0, 1)],
        ["300-char name, 8 players", draft(LONG_NAME), PLAYERS],
        [
          "duplicated ids",
          draft("Cubo di Alex"),
          [PLAYERS[1] ?? "", PLAYERS[1] ?? "", PLAYERS[2] ?? ""],
        ],
      ];
      expect(LONG_NAME).toHaveLength(300);
      for (const [label, d, ids] of cases) {
        await expectValidMessage(b.build(d, ids), b.mentions(ids), label);
      }
    });
  }

  it("M5-T1-AC1: draft done mentions nobody (A-026)", () => {
    const message = buildDraftDoneMessage(draft("Cubo di Alex"));
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    expect(mentionedIds(message.content)).toEqual([]);
  });

  it("M5-T1-AC2: @everyone / <@123> in the name add no mentions", async () => {
    const hostile = "@everyone <@123> @here <@!123> <@&456>";
    const forbidden = ["@everyone", "@here", "<@123>", "<@!123>", "<@&456>"];
    const ids = PLAYERS.slice(0, 2);

    for (const b of BUILDERS) {
      const message = b.build(draft(hostile), ids);
      const expected = b.mentions(ids);
      for (const text of forbidden) {
        expect(message.content, `${b.type}: ${text}`).not.toContain(text);
      }
      expect(sorted(message.allowed_mentions.users), b.type).toEqual(
        sorted(expected),
      );
      expect(message.allowed_mentions.parse, b.type).toEqual([]);
      // The real mentions stay active.
      for (const id of expected) {
        expect(message.content, b.type).toContain(`<@${id}>`);
      }
      await expectValidMessage(message, expected, b.type);
    }

    const linked = buildChannelLinkedMessage({ groupName: hostile });
    for (const text of forbidden) {
      expect(linked.content, `channel linked: ${text}`).not.toContain(text);
    }
    expect(linked.allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("M5-T1-AC3: your-turn at 00:00–07:59 local has flags 4096", () => {
    const player = PLAYERS[0] ?? "";
    const cases: [string, string, string, boolean][] = [
      // Rome, winter (CET, UTC+1).
      ["Rome 23:59", "Europe/Rome", "2026-01-15T22:59:00Z", false],
      ["Rome 00:00", "Europe/Rome", "2026-01-15T23:00:00Z", true],
      ["Rome 07:59", "Europe/Rome", "2026-01-16T06:59:00Z", true],
      ["Rome 08:00", "Europe/Rome", "2026-01-16T07:00:00Z", false],
      // Rome, summer (CEST, UTC+2).
      ["Rome summer 23:59", "Europe/Rome", "2026-07-14T21:59:00Z", false],
      ["Rome summer 00:00", "Europe/Rome", "2026-07-14T22:00:00Z", true],
      ["Rome summer 07:59", "Europe/Rome", "2026-07-15T05:59:00Z", true],
      ["Rome summer 08:00", "Europe/Rome", "2026-07-15T06:00:00Z", false],
      // Rome, the day the clocks go forward (29 March 2026, 02:00 -> 03:00).
      ["Rome DST day 07:59", "Europe/Rome", "2026-03-29T05:59:00Z", true],
      ["Rome DST day 08:00", "Europe/Rome", "2026-03-29T06:00:00Z", false],
      // New York, winter (EST, UTC-5): night in UTC is evening there.
      ["New York 21:00", "America/New_York", "2026-01-16T02:00:00Z", false],
      ["New York 00:00", "America/New_York", "2026-01-16T05:00:00Z", true],
      ["New York 07:59", "America/New_York", "2026-01-16T12:59:00Z", true],
      ["New York 08:00", "America/New_York", "2026-01-16T13:00:00Z", false],
      // Tokyo (UTC+9): day in UTC is night there.
      ["Tokyo 03:00", "Asia/Tokyo", "2026-01-15T18:00:00Z", true],
      ["Tokyo 11:00", "Asia/Tokyo", "2026-01-16T02:00:00Z", false],
    ];

    for (const [label, timeZone, iso, night] of cases) {
      const message = buildYourTurnMessage(
        draft("Cubo di Alex"),
        { discordId: player, timeZone, packsWaiting: 1 },
        Date.parse(iso),
      );
      const sent = JSON.parse(JSON.stringify(message)) as Record<
        string,
        unknown
      >;
      if (night) {
        expect(sent.flags, label).toBe(4096);
      } else {
        expect(sent, label).not.toHaveProperty("flags");
      }
      expect(message.allowed_mentions.users, label).toEqual([player]);
    }
  });

  it("channel linked message has no mentions and fits Discord", async () => {
    const message = buildChannelLinkedMessage({ groupName: "Amici del cubo" });
    expect(message.content.length).toBeGreaterThan(0);
    expect(message.content.length).toBeLessThanOrEqual(MAX_CONTENT);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    expect((await postToFake(message)).status).toBe(200);

    const long = buildChannelLinkedMessage({ groupName: "x".repeat(3000) });
    expect(long.content.length).toBeLessThanOrEqual(MAX_CONTENT);
  });
});
