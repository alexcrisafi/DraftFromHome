import { describe, expect, it } from "vitest";
import * as messages from "../../src/notify/messages";
import { safeName, type WebhookMessage } from "../../src/notify/messages";

// Acceptance tests for M10-T35, message part: results and standings in the
// group's channel (D-093; design: Integrazione Discord > Messaggi nel
// canale; D-044, A-042).
//
// Contract the implementer must meet (M10-T35 plan):
// - buildResultMessage(input: ResultMessageInput): WebhookMessage, a pure
//   function exported by src/notify/messages.ts, with
//     ResultMessageInput = {
//       kind: "reported" | "corrected";
//       match: { round: number; homeUserId: string; awayUserId: string;
//                status: "reported" | "not_played";
//                gamesHome: number | null; gamesAway: number | null };
//       names: ReadonlyMap<string, string>;   // userId -> shown name
//       standings: readonly { rank: number; userId: string; points: number;
//                  matchesWon: number; matchesLost: number;
//                  matchesDrawn: number }[]; // engine StandingRow fits
//       done: boolean;                         // this save ended the tournament
//       link: string;                          // `${baseUrl}/d/${id}/matches`
//     }
// - Head line:
//     reported   «Risultato: **H** a–b **A** (Turno r)»  (en dash U+2013)
//     not_played «Partita non giocata: **H** – **A** (Turno r)»
//     corrected  «Risultato corretto: **H** a–b **A** (Turno r)»
//     corrected not_played «Risultato corretto: partita non giocata, **H** – **A** (Turno r)»
//     done       «Torneo finito! Vince **W**. Il replay è aperto.» (W = rank 1)
//     done, two players at rank 1: «Torneo finito! Vincono **A** e **B**. …»
//   Names in bold go through safeName (boldName style).
// - Then "\n```\n", one row per standings row in the given order, joined by
//   "\n", then "\n```". Row: `${rank}. ${name}  ${points} pt  W-L-D`, the
//   name padded with spaces to the longest name, the points padded on the
//   left to the widest points. W-L-D = won-lost-drawn.
// - Inside the block Markdown does not render, so the name is NOT escaped:
//   the plain name with every backtick removed (the fence cannot be closed)
//   and every control character (\p{Cc}: newline, tab, CR, NUL, …) replaced
//   by a space. Alignment is computed on that cleaned name. Long names are
//   cut so the message fits 2000 characters.
// - done adds "\n[Partite](<link>)" after the block; the partial message has
//   no link.
// - allowed_mentions exactly {parse: [], users: []}, no flags (the caller
//   applies silentAtNight).

const LINK = "https://mtg-draft.invalid/d/6d1c2b3a/matches";
const FENCE = "```";

type Kind = "reported" | "corrected";
type MatchInput = {
  round: number;
  homeUserId: string;
  awayUserId: string;
  status: "reported" | "not_played";
  gamesHome: number | null;
  gamesAway: number | null;
};
type StandingInput = {
  rank: number;
  userId: string;
  points: number;
  matchesWon: number;
  matchesLost: number;
  matchesDrawn: number;
};
type ResultMessageInput = {
  kind: Kind;
  match: MatchInput;
  names: ReadonlyMap<string, string>;
  standings: readonly StandingInput[];
  done: boolean;
  link: string;
};
type Builder = (input: ResultMessageInput) => WebhookMessage;

function build(input: ResultMessageInput): WebhookMessage {
  const builder = (messages as Record<string, unknown>).buildResultMessage;
  expect(
    builder,
    "buildResultMessage exported by src/notify/messages.ts",
  ).toBeTypeOf("function");
  return (builder as Builder)(input);
}

const NAMES = new Map([
  ["u-marco", "Marco"],
  ["u-luca", "Luca"],
  ["u-giulia", "Giulia"],
]);

function row(
  rank: number,
  userId: string,
  points: number,
  won: number,
  lost: number,
  drawn: number,
): StandingInput {
  return {
    rank,
    userId,
    points,
    matchesWon: won,
    matchesLost: lost,
    matchesDrawn: drawn,
  };
}

// After Marco 2–1 Luca in round 1.
const AFTER_FIRST: StandingInput[] = [
  row(1, "u-marco", 3, 1, 0, 0),
  row(2, "u-luca", 0, 0, 1, 0),
  row(3, "u-giulia", 0, 0, 0, 0),
];

const AFTER_FIRST_BLOCK = [
  FENCE,
  "1. Marco   3 pt  1-0-0",
  "2. Luca    0 pt  0-1-0",
  "3. Giulia  0 pt  0-0-0",
  FENCE,
].join("\n");

const MARCO_LUCA: MatchInput = {
  round: 1,
  homeUserId: "u-marco",
  awayUserId: "u-luca",
  status: "reported",
  gamesHome: 2,
  gamesAway: 1,
};

const NOT_PLAYED: MatchInput = {
  ...MARCO_LUCA,
  status: "not_played",
  gamesHome: null,
  gamesAway: null,
};

function input(
  overrides: Partial<ResultMessageInput> = {},
): ResultMessageInput {
  return {
    kind: "reported",
    match: MARCO_LUCA,
    names: NAMES,
    standings: AFTER_FIRST,
    done: false,
    link: LINK,
    ...overrides,
  };
}

function wire(message: WebhookMessage): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

describe("M10-T35 buildResultMessage: head line", () => {
  it("M10-T35-AC1: a reported result gives «Risultato: **Marco** 2–1 **Luca** (Turno 1)» and the standings", () => {
    expect(build(input()).content).toBe(
      `Risultato: **Marco** 2–1 **Luca** (Turno 1)\n${AFTER_FIRST_BLOCK}`,
    );
  });

  it("M10-T35-AC1: the score is home–away with an en dash, in the round of the match", () => {
    const content = build(
      input({
        match: {
          round: 3,
          homeUserId: "u-giulia",
          awayUserId: "u-marco",
          status: "reported",
          gamesHome: 0,
          gamesAway: 2,
        },
      }),
    ).content;
    expect(content.split("\n")[0]).toBe(
      "Risultato: **Giulia** 0–2 **Marco** (Turno 3)",
    );
  });

  it("M10-T35-AC1: «non giocata» gives «Partita non giocata: **Marco** – **Luca** (Turno 1)»", () => {
    const content = build(
      input({ match: NOT_PLAYED, standings: [...AFTER_FIRST] }),
    ).content;
    expect(content.split("\n")[0]).toBe(
      "Partita non giocata: **Marco** – **Luca** (Turno 1)",
    );
  });

  it("M10-T35-AC1: an admin change gives «Risultato corretto: **Marco** 2–1 **Luca** (Turno 1)» with the standings", () => {
    expect(build(input({ kind: "corrected" })).content).toBe(
      `Risultato corretto: **Marco** 2–1 **Luca** (Turno 1)\n${AFTER_FIRST_BLOCK}`,
    );
  });

  it("M10-T35-AC1: an admin change to «non giocata» gives «Risultato corretto: partita non giocata, **Marco** – **Luca** (Turno 1)»", () => {
    const content = build(
      input({ kind: "corrected", match: NOT_PLAYED }),
    ).content;
    expect(content.split("\n")[0]).toBe(
      "Risultato corretto: partita non giocata, **Marco** – **Luca** (Turno 1)",
    );
  });

  it("M10-T35-AC1: the partial message has no link", () => {
    const content = build(input()).content;
    expect(content).not.toContain("](");
    expect(content).not.toMatch(/https?:\/\//);
  });
});

describe("M10-T35 buildResultMessage: standings block", () => {
  it("M10-T35-AC2: one row per player in the given order, names padded to the longest, «1. Marco   3 pt  1-0-0»", () => {
    const content = build(input()).content;
    const lines = content.split("\n");
    expect(lines.slice(1)).toEqual(AFTER_FIRST_BLOCK.split("\n"));
    expect(lines[2]).toBe("1. Marco   3 pt  1-0-0");
  });

  it("M10-T35-AC2: the order is the order of the standings, not of the names", () => {
    const standings = [
      row(1, "u-giulia", 6, 2, 0, 0),
      row(2, "u-luca", 1, 0, 1, 1),
      row(2, "u-marco", 1, 0, 1, 1),
    ];
    const lines = build(input({ standings })).content.split("\n");
    expect(lines.slice(1)).toEqual([
      FENCE,
      "1. Giulia  6 pt  2-0-0",
      "2. Luca    1 pt  0-1-1",
      "2. Marco   1 pt  0-1-1",
      FENCE,
    ]);
  });

  it("M10-T35-AC2: points are right-aligned when one player has two digits", () => {
    const names = new Map([
      ["u-marco", "Marco"],
      ["u-luca", "Luca"],
    ]);
    const standings = [
      row(1, "u-marco", 12, 4, 0, 0),
      row(2, "u-luca", 3, 1, 3, 0),
    ];
    const lines = build(input({ names, standings })).content.split("\n");
    expect(lines.slice(1)).toEqual([
      FENCE,
      "1. Marco  12 pt  4-0-0",
      "2. Luca    3 pt  1-3-0",
      FENCE,
    ]);
  });

  it("M10-T35-AC2: the result is the first line and the block opens on the second", () => {
    const lines = build(input()).content.split("\n");
    expect(lines[1]).toBe(FENCE);
    expect(lines.at(-1)).toBe(FENCE);
    expect(count(build(input()).content, FENCE)).toBe(2);
  });
});

describe("M10-T35 buildResultMessage: tournament done", () => {
  const FINAL: StandingInput[] = [
    row(1, "u-marco", 6, 2, 0, 0),
    row(2, "u-luca", 3, 1, 1, 0),
    row(3, "u-giulia", 0, 0, 2, 0),
  ];

  it("M10-T35-AC3: the last result gives «Torneo finito! Vince **Marco**. Il replay è aperto.», the final standings and the link to «Partite»", () => {
    expect(build(input({ standings: FINAL, done: true })).content).toBe(
      [
        "Torneo finito! Vince **Marco**. Il replay è aperto.",
        FENCE,
        "1. Marco   6 pt  2-0-0",
        "2. Luca    3 pt  1-1-0",
        "3. Giulia  0 pt  0-2-0",
        FENCE,
        `[Partite](${LINK})`,
      ].join("\n"),
    );
  });

  it("M10-T35-AC3: the final message replaces the result line, also when the last save is «non giocata» or an admin change", () => {
    for (const overrides of [
      { match: NOT_PLAYED },
      { kind: "corrected" as const },
    ]) {
      const content = build(
        input({ standings: FINAL, done: true, ...overrides }),
      ).content;
      expect(content.split("\n")[0]).toBe(
        "Torneo finito! Vince **Marco**. Il replay è aperto.",
      );
      expect(content).not.toContain("Risultato");
      expect(content).not.toContain("non giocata");
    }
  });

  it("M10-T35-AC3: the winner is the player at rank 1, whoever played the last match", () => {
    const standings = [
      row(1, "u-giulia", 6, 2, 0, 0),
      row(2, "u-marco", 3, 1, 1, 0),
      row(3, "u-luca", 0, 0, 2, 0),
    ];
    const content = build(input({ standings, done: true })).content;
    expect(content.split("\n")[0]).toBe(
      "Torneo finito! Vince **Giulia**. Il replay è aperto.",
    );
  });

  it("M10-T35-AC3: two players tied at rank 1 give «Torneo finito! Vincono **Marco** e **Luca**. Il replay è aperto.»", () => {
    const standings = [
      row(1, "u-marco", 3, 1, 1, 0),
      row(1, "u-luca", 3, 1, 1, 0),
      row(3, "u-giulia", 3, 1, 1, 0),
    ];
    const content = build(input({ standings, done: true })).content;
    expect(content.split("\n")[0]).toBe(
      "Torneo finito! Vincono **Marco** e **Luca**. Il replay è aperto.",
    );
  });
});

describe("M10-T35 buildResultMessage: mentions and hostile names", () => {
  // Raw names whose cleaning is unambiguous (no leading or trailing
  // whitespace after the cleaning).
  const HOSTILE = new Map([
    ["u-marco", "**Ma_rco**"],
    ["u-luca", "Lu\nca`"],
    ["u-giulia", "@everyone <@123>"],
  ]);
  // The same names as the block shows them.
  const CLEAN = ["**Ma_rco**", "Lu ca", "@everyone <@123>"];
  const WIDTH = 16;

  it("M10-T35-AC4: allowed_mentions is empty and there are no flags", () => {
    for (const done of [false, true]) {
      const message = wire(build(input({ done })));
      expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
      expect(message).not.toHaveProperty("flags");
    }
  });

  it("M10-T35-AC4: names in bold go through safeName", () => {
    const content = build(input({ names: HOSTILE })).content;
    const home = safeName(HOSTILE.get("u-marco") ?? "");
    const away = safeName(HOSTILE.get("u-luca") ?? "");
    expect(content.split("\n")[0]).toBe(
      `Risultato: **${home}** 2–1 **${away}** (Turno 1)`,
    );
  });

  it("M10-T35-AC4: names in the code block are plain, without escapes, backticks or control characters, aligned on the cleaned name", () => {
    const content = build(input({ names: HOSTILE })).content;
    expect(content.split("\n").slice(1)).toEqual([
      FENCE,
      `1. ${(CLEAN[0] ?? "").padEnd(WIDTH)}  3 pt  1-0-0`,
      `2. ${(CLEAN[1] ?? "").padEnd(WIDTH)}  0 pt  0-1-0`,
      `3. ${(CLEAN[2] ?? "").padEnd(WIDTH)}  0 pt  0-0-0`,
      FENCE,
    ]);
    const block = content.split("\n").slice(2, -1).join("\n");
    expect(block).not.toContain("\\");
    expect(block).not.toContain("\u200b");
  });

  it("M10-T35-AC4: control characters in a block name become spaces", () => {
    const names = new Map([
      ["u-marco", "a\tb\rc\u0000d\u0007e"],
      ["u-luca", "Luca"],
      ["u-giulia", "Giulia"],
    ]);
    const lines = build(input({ names })).content.split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[2]).toBe("1. a b c d e  3 pt  1-0-0");
    expect(lines[3]).toBe("2. Luca       0 pt  0-1-0");
  });

  it("M10-T35-AC4: backticks in names cannot close the code block, and outside it hostile names add no mention and no link", () => {
    const names = new Map([
      ["u-marco", "@everyone <@123456789012345678>"],
      ["u-luca", "a```b @here [x](https://evil.example)"],
      ["u-giulia", "```"],
    ]);
    for (const done of [false, true]) {
      const content = build(input({ names, done })).content;
      expect(count(content, FENCE)).toBe(2);
      // Head, fence, 3 rows, fence (and the link when done).
      const lines = content.split("\n");
      expect(lines.slice(2, 5).join("\n")).not.toContain("`");
      expect(lines).toHaveLength(done ? 7 : 6);
      const outside = [lines[0] ?? "", ...(done ? [lines[6] ?? ""] : [])].join(
        "\n",
      );
      expect(outside).not.toMatch(/<@!?&?\d+>/);
      expect(outside).not.toContain("@everyone");
      expect(outside).not.toContain("@here");
      expect(outside).not.toContain("](https://evil");
      expect(lines[3]).toContain("ab @here [x](https://evil.example)");
    }
  });

  it("M10-T35-AC4: 8 players with very long names fit Discord's 2000 characters", () => {
    const ids = Array.from({ length: 8 }, (_, i) => `u-${String(i)}`);
    const names = new Map(ids.map((id) => [id, `${id}${"W".repeat(300)}`]));
    const standings = ids.map((id, i) =>
      row(i + 1, id, 21 - 3 * i, 7 - i, i, 0),
    );
    for (const done of [false, true]) {
      const content = build(
        input({
          names,
          standings,
          done,
          match: { ...MARCO_LUCA, homeUserId: "u-0", awayUserId: "u-1" },
        }),
      ).content;
      expect(content.length).toBeLessThanOrEqual(2000);
      expect(content.split("\n")).toHaveLength(done ? 12 : 11);
    }
  });
});
