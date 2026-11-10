import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as messages from "../../src/notify/messages";
import * as timeZone from "../../src/time-zone";

// Acceptance tests for M10-T36, pure part: when the match reminder is due
// and its text (D-094, A-077, A-050; design: Integrazione Discord >
// Messaggi nel canale; D-044).
//
// Contract the implementer must meet (M10-T36 plan):
// - isMatchReminderTime(now: number): boolean, pure, exported by
//   src/time-zone.ts: true when, in Europe/Rome, it is Tuesday or Saturday
//   and the local hour is 18 (18:00:00–18:59:59.999). Rome's local time, so
//   the DST change moves the UTC hour.
// - buildMatchReminderMessage(draft: MsgDraft, matches): WebhookMessage,
//   pure, exported by src/notify/messages.ts. `draft` is msgDraft(...) as
//   for the other draft messages (name = draftTitle(name, cubeName)), and
//     matches: readonly { round: number; homeDiscordId: string;
//                         awayDiscordId: string }[]
//   content (lines joined by "\n"):
//     Partite da giocare nel draft **X**:   X = safeName(draft.name);
//                                          «Partite da giocare:» with no name
//     <@home> contro <@away> (Turno N)     one per match, stable by round
//     Inserite il risultato nell'app. [Partite](<baseUrl>/d/<id>/matches)
//   allowed_mentions: no parse of everyone/roles/users (parse absent or
//   []), users = the distinct ids of the matches in order of first
//   appearance, at most 50 (A-050). A hostile draft name adds no mention.

type MatchLine = {
  round: number;
  homeDiscordId: string;
  awayDiscordId: string;
};
type Message = {
  content: string;
  allowed_mentions: { parse?: unknown; users?: unknown };
  flags?: number;
};

function isMatchReminderTime(now: number): boolean {
  const fn = (timeZone as Record<string, unknown>).isMatchReminderTime;
  expect(fn, "isMatchReminderTime exported by src/time-zone.ts").toBeTypeOf(
    "function",
  );
  return (fn as (now: number) => boolean)(now);
}

const BASE = "https://app.example";
const DRAFT_ID = "draft-1";
const LINK = `${BASE}/d/${DRAFT_ID}/matches`;
const DRAFT_NAME = "Cubo di Natale";

function draftOf(name: string | null, cubeName: string | null = null) {
  return messages.msgDraft({ id: DRAFT_ID, name, cubeName }, BASE);
}

function build(
  matches: readonly MatchLine[],
  draft: ReturnType<typeof draftOf> = draftOf(DRAFT_NAME),
): Message {
  const fn = (messages as Record<string, unknown>).buildMatchReminderMessage;
  expect(
    fn,
    "buildMatchReminderMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return (
    fn as (d: ReturnType<typeof draftOf>, m: readonly MatchLine[]) => Message
  )(draft, matches);
}

const utc = (iso: string) => Date.parse(iso);

function expectNoParse(message: Message): void {
  const parse = message.allowed_mentions.parse;
  expect(
    parse === undefined || (Array.isArray(parse) && parse.length === 0),
  ).toBe(true);
}

// Oracle: weekday and hour in Rome by Intl.
function romeParts(now: number): { weekday: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Rome",
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  return {
    weekday: parts.find((p) => p.type === "weekday")?.value ?? "",
    hour: Number(parts.find((p) => p.type === "hour")?.value) % 24,
  };
}

describe("M10-T36 isMatchReminderTime", () => {
  it("M10-T36-AC1: Tuesday and Saturday 18:00–18:59 in Rome (winter, CET = UTC+1)", () => {
    // Tue 10 Nov 2026 and Sat 14 Nov 2026.
    expect(isMatchReminderTime(utc("2026-11-10T17:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-11-10T17:30:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-11-10T17:59:59.999Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-11-14T17:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-11-14T17:45:00.000Z"))).toBe(true);
  });

  it("M10-T36-AC1: 17:59 and 19:00 in Rome are not the reminder time", () => {
    expect(isMatchReminderTime(utc("2026-11-10T16:59:59.999Z"))).toBe(false);
    expect(isMatchReminderTime(utc("2026-11-10T18:00:00.000Z"))).toBe(false);
    expect(isMatchReminderTime(utc("2026-11-14T16:00:00.000Z"))).toBe(false);
    expect(isMatchReminderTime(utc("2026-11-14T18:00:00.000Z"))).toBe(false);
    // 18:00 UTC is not 18:00 in Rome.
    expect(isMatchReminderTime(utc("2026-11-10T18:30:00.000Z"))).toBe(false);
  });

  it("M10-T36-AC1: other weekdays at 18:00 in Rome are not the reminder time", () => {
    // Mon 9, Wed 11, Thu 12, Fri 13, Sun 15 Nov 2026 at 18:00 CET.
    for (const day of ["09", "11", "12", "13", "15"]) {
      expect(
        isMatchReminderTime(utc(`2026-11-${day}T17:00:00.000Z`)),
        `2026-11-${day}`,
      ).toBe(false);
    }
  });

  it("M10-T36-AC1: summer time (CEST = UTC+2) uses Rome's local hour", () => {
    // DST starts Sun 29 Mar 2026. Tue 31 Mar: 18:00 CEST = 16:00 UTC.
    expect(isMatchReminderTime(utc("2026-03-31T16:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-03-31T16:59:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-03-31T17:00:00.000Z"))).toBe(false);
    expect(isMatchReminderTime(utc("2026-03-31T15:59:00.000Z"))).toBe(false);
    // Sat 28 Mar is still winter time: 18:00 CET = 17:00 UTC.
    expect(isMatchReminderTime(utc("2026-03-28T17:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-03-28T16:00:00.000Z"))).toBe(false);
    // DST ends Sun 25 Oct 2026. Sat 24 Oct is summer time, Tue 27 Oct winter.
    expect(isMatchReminderTime(utc("2026-10-24T16:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-10-24T17:00:00.000Z"))).toBe(false);
    expect(isMatchReminderTime(utc("2026-10-27T17:00:00.000Z"))).toBe(true);
    expect(isMatchReminderTime(utc("2026-10-27T16:00:00.000Z"))).toBe(false);
  });

  it("M10-T36-AC1: property: true exactly on Tue/Sat at hour 18 in Rome", () => {
    fc.assert(
      fc.property(
        fc.integer({
          min: utc("2024-01-01T00:00:00Z"),
          max: utc("2030-12-31T23:59:59Z"),
        }),
        (now) => {
          const { weekday, hour } = romeParts(now);
          const expected =
            (weekday === "Tue" || weekday === "Sat") && hour === 18;
          expect(isMatchReminderTime(now)).toBe(expected);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe("M10-T36 buildMatchReminderMessage", () => {
  it("M10-T36-AC2: header with the draft name, one line per match in round order, then the link to «Partite»", () => {
    const message = build([
      { round: 3, homeDiscordId: "111", awayDiscordId: "444" },
      { round: 1, homeDiscordId: "222", awayDiscordId: "333" },
      { round: 2, homeDiscordId: "111", awayDiscordId: "333" },
      { round: 1, homeDiscordId: "111", awayDiscordId: "444" },
    ]);
    expect(message.content).toBe(
      [
        "Partite da giocare nel draft **Cubo di Natale**:",
        "<@222> contro <@333> (Turno 1)",
        "<@111> contro <@444> (Turno 1)",
        "<@111> contro <@333> (Turno 2)",
        "<@111> contro <@444> (Turno 3)",
        `Inserite il risultato nell'app. [Partite](${LINK})`,
      ].join("\n"),
    );
    expect(message.flags).toBeUndefined();
  });

  it("M10-T36-AC2: without a draft name the cube name is used", () => {
    const message = build(
      [{ round: 2, homeDiscordId: "555", awayDiscordId: "666" }],
      draftOf(null, "Vintage Cube"),
    );
    expect(message.content).toBe(
      `Partite da giocare nel draft **Vintage Cube**:\n<@555> contro <@666> (Turno 2)\nInserite il risultato nell'app. [Partite](${LINK})`,
    );
  });

  it("M10-T36-AC2: with neither draft nor cube name the header is «Partite da giocare:»", () => {
    for (const draft of [draftOf(null, null), draftOf("   ", null)]) {
      const message = build(
        [{ round: 2, homeDiscordId: "555", awayDiscordId: "666" }],
        draft,
      );
      expect(message.content).toBe(
        `Partite da giocare:\n<@555> contro <@666> (Turno 2)\nInserite il risultato nell'app. [Partite](${LINK})`,
      );
    }
  });

  it("M10-T36-AC3: a hostile draft name goes through safeName and adds no mention or link", () => {
    const hostile = "@everyone <@123> [x](https://evil.example)";
    const message = build(
      [{ round: 1, homeDiscordId: "555", awayDiscordId: "666" }],
      draftOf(hostile),
    );
    expect(message.content).toBe(
      `Partite da giocare nel draft **${messages.safeName(hostile)}**:\n<@555> contro <@666> (Turno 1)\nInserite il risultato nell'app. [Partite](${LINK})`,
    );
    expect(message.content).not.toContain("<@123>");
    expect(message.content).not.toContain("@everyone");
    expect(message.content).not.toContain("[x](https://evil.example)");
    expectNoParse(message);
    expect(message.allowed_mentions.users).toEqual(["555", "666"]);
  });

  it("M10-T36-AC3: allowed_mentions lists exactly the players of the matches, no parse", () => {
    const message = build([
      { round: 1, homeDiscordId: "222", awayDiscordId: "333" },
      { round: 1, homeDiscordId: "111", awayDiscordId: "444" },
      { round: 2, homeDiscordId: "111", awayDiscordId: "333" },
    ]);
    expectNoParse(message);
    expect(message.allowed_mentions.users).toEqual([
      "222",
      "333",
      "111",
      "444",
    ]);
    const mentioned = [...message.content.matchAll(/<@!?&?(\d+)>/g)].map(
      (m) => m[1],
    );
    expect(new Set(mentioned)).toEqual(new Set(["111", "222", "333", "444"]));
    expect(message.content).not.toMatch(/@everyone|@here|<@&/);
  });

  it("M10-T36-AC3: at most 50 users in allowed_mentions (A-050)", () => {
    // 30 matches between 60 distinct players.
    const matches = Array.from({ length: 30 }, (_, i) => ({
      round: 1,
      homeDiscordId: String(1000 + 2 * i),
      awayDiscordId: String(1001 + 2 * i),
    }));
    const message = build(matches);
    expectNoParse(message);
    const expected = matches
      .flatMap((m) => [m.homeDiscordId, m.awayDiscordId])
      .slice(0, 50);
    expect(message.allowed_mentions.users).toEqual(expected);
  });

  it("M10-T36-AC3: property: users are the distinct ids of the matches, capped at 50", () => {
    const id = fc.integer({ min: 100, max: 160 }).map(String);
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            round: fc.integer({ min: 1, max: 7 }),
            homeDiscordId: id,
            awayDiscordId: id,
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (matches) => {
          const message = build(matches);
          const users = message.allowed_mentions.users as string[];
          const all = new Set(
            matches.flatMap((m) => [m.homeDiscordId, m.awayDiscordId]),
          );
          expect(users.length).toBe(Math.min(all.size, 50));
          expect(new Set(users).size).toBe(users.length);
          for (const u of users) {
            expect(all.has(u)).toBe(true);
          }
          expectNoParse(message);
        },
      ),
    );
  });
});
