import { discordFake } from "@mtg-draft/fakes";
import { describe, expect, it } from "vitest";
import {
  buildDraftDoneMessage,
  buildDraftStartedMessage,
  buildPickDoneMessage,
  buildReminderMessage,
  buildRoundStartedMessage,
  silentAtNight,
  type MsgDraft,
  type WebhookMessage,
} from "../../src/notify/messages";

// Acceptance tests for M10-T4 (message part): the channel messages by waves
// of picks (D-051; design: Integrazione Discord > Messaggi nel canale;
// Promemoria e fascia notturna; A-001, A-036, A-042, A-043, A-044).
//
// Contract (M10-T4 plan):
// - buildPickDoneMessage(draft, { round, pickNo, totalRounds, discordIds }):
//   «Tutti hanno scelto il pick k! Via al pick k+1 (round r di N) nel draft
//   **name**.» + the mentions + the link (A-043). pickNo is the pick k that
//   every seat has done.
// - Round message unchanged («Inizia il round r di N …», A-044); draft done
//   unchanged, without mentions (A-036).
// - silentAtNight(message, timeZones, now): the same message with
//   flags = 4096 when for at least one zone it is 00:00–07:59 local
//   (A-001, A-042, NIGHT_SILENCE_RULE "any"); without the flag (or 0) when it
//   is day for every zone. Content and mentions are unchanged.
// - Every message: content ≤ 2000, `allowed_mentions` explicit with
//   parse [] and users = exactly the mentioned ids; names cannot add
//   mentions.

const BASE_URL = "https://mtg-draft.invalid";
const DRAFT_ID = "0b7e4c1a-9d2f-4e3b-8a6c-5f4e3d2c1b0a";
const MAX_CONTENT = 2000;
const SUPPRESS_NOTIFICATIONS = 4096;

const PLAYERS = [
  "200000000000000001",
  "200000000000000002",
  "200000000000000003",
  "200000000000000004",
  "200000000000000005",
  "200000000000000006",
  "200000000000000007",
  "2000000000000000008",
];

const LONG_NAME = "Cubo ".repeat(60);

function draft(name: string | null): MsgDraft {
  return { id: DRAFT_ID, name, baseUrl: BASE_URL };
}

function link(): string {
  return `[Apri il draft](${BASE_URL}/d/${DRAFT_ID})`;
}

function pickDone(
  d: MsgDraft,
  ids: string[],
  wave: { round: number; pickNo: number; totalRounds: number } = {
    round: 2,
    pickNo: 3,
    totalRounds: 3,
  },
): WebhookMessage {
  expect(
    buildPickDoneMessage,
    "buildPickDoneMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return buildPickDoneMessage(d, { ...wave, discordIds: ids });
}

function silent(
  message: WebhookMessage,
  timeZones: readonly string[],
  now: number,
): WebhookMessage {
  expect(
    silentAtNight,
    "silentAtNight exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return silentAtNight(message, [...timeZones], now);
}

type Builder = {
  type: string;
  build(d: MsgDraft, ids: string[]): WebhookMessage;
  // Mentions expected for `ids`.
  mentions(ids: string[]): string[];
};

const unique = (ids: string[]) => [...new Set(ids)];

// The messages of a draft (start, pick, round, done) and the reminder.
const BUILDERS: Builder[] = [
  {
    type: "draft started",
    build: (d, ids) => buildDraftStartedMessage(d, ids),
    mentions: unique,
  },
  {
    type: "pick done",
    build: (d, ids) => pickDone(d, ids),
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
    type: "reminder",
    build: (d, ids) => buildReminderMessage(d, ids),
    mentions: unique,
  },
  {
    type: "draft done",
    build: (d) => buildDraftDoneMessage(d),
    mentions: () => [],
  },
];

// The draft messages that go through silentAtNight (not the reminder).
const DRAFT_MESSAGES = BUILDERS.filter((b) => b.type !== "reminder");

function mentionedIds(content: string): string[] {
  return [...content.matchAll(/<@!?(\d+)>/g)].flatMap((m) =>
    m[1] === undefined ? [] : [m[1]],
  );
}

function sorted(ids: string[]): string[] {
  return [...ids].sort();
}

// The message as Discord receives it (JSON).
function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

async function postToFake(message: WebhookMessage): Promise<Response> {
  const id = "1500000000000000002";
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
  expect(sorted(unique(mentionedIds(message.content))), label).toEqual(
    sorted(unique(expectedMentions)),
  );
  expect((await postToFake(message)).status, `${label}: fake answer`).toBe(200);
}

describe("M10-T4 pick done message", () => {
  it("M10-T4-AC3: «Tutti hanno scelto il pick k! Via al pick k+1» with the round, every mention and the link (A-043)", async () => {
    const ids = PLAYERS.slice(0, 2);
    const message = pickDone(draft("Cubo di Alex"), ids);
    expect(message.content).toBe(
      `Tutti hanno scelto il pick 3! Via al pick 4 (round 2 di 3) nel draft **Cubo di Alex**. <@${PLAYERS[0] ?? ""}> <@${PLAYERS[1] ?? ""}> ${link()}`,
    );
    expect(message.allowed_mentions).toEqual({ parse: [], users: ids });
    await expectValidMessage(message, ids, "pick done");

    const first = pickDone(draft("Cubo di Alex"), ids, {
      round: 1,
      pickNo: 1,
      totalRounds: 1,
    });
    expect(first.content).toContain(
      "Tutti hanno scelto il pick 1! Via al pick 2 (round 1 di 1) nel draft **Cubo di Alex**.",
    );

    const unnamed = pickDone(draft(null), ids, {
      round: 3,
      pickNo: 14,
      totalRounds: 3,
    });
    expect(unnamed.content).toContain(
      "Tutti hanno scelto il pick 14! Via al pick 15 (round 3 di 3)",
    );
    expect(unnamed.content).not.toContain("**");
    await expectValidMessage(unnamed, ids, "pick done without a name");
  });
});

describe("M10-T4 mentions and length", () => {
  for (const b of BUILDERS) {
    it(`M10-T4-AC8: ${b.type}: explicit allowed_mentions with exactly the mentioned users, content ≤ 2000 with 8 players and a 300-char name`, async () => {
      expect(LONG_NAME).toHaveLength(300);
      const cases: [string, MsgDraft, string[]][] = [
        ["short name, 3 players", draft("Cubo di Alex"), PLAYERS.slice(0, 3)],
        ["300-char name, 8 players", draft(LONG_NAME), PLAYERS],
        [
          "duplicated ids",
          draft("Cubo di Alex"),
          [PLAYERS[1] ?? "", PLAYERS[1] ?? "", PLAYERS[2] ?? ""],
        ],
      ];
      for (const [label, d, ids] of cases) {
        const message = b.build(d, ids);
        expect(wire(message).allowed_mentions, label).toEqual({
          parse: [],
          users: b.mentions(ids),
        });
        await expectValidMessage(message, b.mentions(ids), label);
      }
    });
  }

  it("M10-T4-AC8: a draft name with @everyone or <@123> adds no mentions to any message", async () => {
    const hostile = "@everyone <@123> @here <@!123> <@&456>";
    const forbidden = ["@everyone", "@here", "<@123>", "<@!123>", "<@&456>"];
    const ids = PLAYERS.slice(0, 3);
    for (const b of BUILDERS) {
      const message = b.build(draft(hostile), ids);
      for (const text of forbidden) {
        expect(message.content, `${b.type}: ${text}`).not.toContain(text);
      }
      expect(message.allowed_mentions, b.type).toEqual({
        parse: [],
        users: b.mentions(ids),
      });
      await expectValidMessage(message, b.mentions(ids), b.type);
    }
  });

  it("M10-T4-AC8: draft done mentions nobody (A-036)", () => {
    const message = buildDraftDoneMessage(draft("Cubo di Alex"));
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    expect(mentionedIds(message.content)).toEqual([]);
  });
});

// [label, time zone, UTC instant, night?]
const ZONE_CASES: [string, string, string, boolean][] = [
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
  // New York, winter (EST, UTC-5).
  ["New York 21:00", "America/New_York", "2026-01-16T02:00:00Z", false],
  ["New York 00:00", "America/New_York", "2026-01-16T05:00:00Z", true],
  ["New York 07:59", "America/New_York", "2026-01-16T12:59:00Z", true],
  ["New York 08:00", "America/New_York", "2026-01-16T13:00:00Z", false],
  // Tokyo (UTC+9): day in UTC is night there.
  ["Tokyo 03:00", "Asia/Tokyo", "2026-01-15T18:00:00Z", true],
  ["Tokyo 11:00", "Asia/Tokyo", "2026-01-16T02:00:00Z", false],
];

function expectSilent(
  message: WebhookMessage,
  original: WebhookMessage,
  night: boolean,
  label: string,
): void {
  const sent = wire(message);
  if (night) {
    expect(sent.flags, label).toBe(SUPPRESS_NOTIFICATIONS);
  } else {
    expect(sent.flags ?? 0, label).toBe(0);
  }
  expect(message.content, label).toBe(original.content);
  expect(message.allowed_mentions, label).toEqual(original.allowed_mentions);
}

describe("M10-T4 silent at night", () => {
  it("M10-T4-AC7: one player at 00:00–07:59 local makes the message silent (flags 4096); day gives no flag", () => {
    for (const b of DRAFT_MESSAGES) {
      for (const [label, zone, iso, night] of ZONE_CASES) {
        const built = () => b.build(draft("Cubo di Alex"), PLAYERS.slice(0, 2));
        const message = silent(built(), [zone], Date.parse(iso));
        expectSilent(message, built(), night, `${b.type}, ${label}`);
      }
    }
  });

  it("M10-T4-AC7: silent if at least one player of the draft is at night, loud only when it is day for everyone (A-042)", () => {
    // 2026-01-15T18:00Z: Rome 19:00, New York 13:00, Tokyo 03:00.
    const evening = Date.parse("2026-01-15T18:00:00Z");
    // 2026-01-16T09:00Z: Rome 10:00, New York 04:00, Tokyo 18:00.
    const morning = Date.parse("2026-01-16T09:00:00Z");
    // 2026-01-15T14:00Z: Rome 15:00, New York 09:00, Tokyo 23:00.
    const allDay = Date.parse("2026-01-15T14:00:00Z");
    // 2026-01-15T23:30Z: Rome 00:30, New York 18:30, Tokyo 08:30.
    const romeNight = Date.parse("2026-01-15T23:30:00Z");
    const zones = ["Europe/Rome", "America/New_York", "Asia/Tokyo"];
    const cases: [string, readonly string[], number, boolean][] = [
      ["Tokyo at night, the others by day", zones, evening, true],
      ["New York at night, the others by day", zones, morning, true],
      ["Rome at night, the others by day", zones, romeNight, true],
      ["day for everyone", zones, allDay, false],
      [
        "day for two players",
        ["Europe/Rome", "America/New_York"],
        evening,
        false,
      ],
      ["night for everyone", ["Asia/Tokyo", "Asia/Tokyo"], evening, true],
      [
        "eight players, one at night",
        [...Array.from({ length: 7 }, () => "Europe/Rome"), "Asia/Tokyo"],
        evening,
        true,
      ],
    ];
    for (const b of DRAFT_MESSAGES) {
      for (const [label, zs, now, night] of cases) {
        const built = () => b.build(draft("Cubo di Alex"), PLAYERS.slice(0, 3));
        expectSilent(
          silent(built(), zs, now),
          built(),
          night,
          `${b.type}, ${label}`,
        );
      }
    }
  });

  it("M10-T4-AC7: a silent message is accepted by Discord (fake) with the same mentions", async () => {
    const tokyoNight = Date.parse("2026-01-15T18:00:00Z");
    for (const b of DRAFT_MESSAGES) {
      const ids = PLAYERS.slice(0, 3);
      const message = silent(
        b.build(draft("Cubo di Alex"), ids),
        ["Europe/Rome", "Asia/Tokyo"],
        tokyoNight,
      );
      expect(message.flags, b.type).toBe(SUPPRESS_NOTIFICATIONS);
      await expectValidMessage(message, b.mentions(ids), b.type);
    }
  });
});
