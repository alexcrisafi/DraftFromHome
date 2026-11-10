import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { apiRequest, callApp, type TestUser } from "./helpers/auth";
import {
  appBaseUrl,
  captureLogs,
  discordRecorder,
  FAKE_TOKEN_PREFIX,
  linkChannel,
  mentionedIds,
  messagesFor,
  newMessagesSince,
  webhookIdOf,
  type ExecuteWebhookAnswer,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  ensureFixtureMatches,
  expectedPairings,
  matchRow,
  type MatchRow,
  type Pairing,
} from "./helpers/match-fixture";
import {
  TRI,
  at,
  call,
  draftPath,
  okJson,
  setupPoolDraft,
  type PoolFixture,
  type PoolSetupOptions,
} from "./helpers/pool-fixture";
import { setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T35: results and standings in the group's
// channel (D-093; design: Integrazione Discord > Messaggi nel canale; D-044,
// A-042, M5-T4).
//
// Contract the implementer must meet (M10-T35 plan):
// - After a successful POST /api/matches/:id/result or /not-played (200),
//   one message in the background (runInBackground), once per save. No
//   message on 400, 403, 404 or 409 already_reported.
// - Head line: «Risultato: **H** a–b **A** (Turno r)» or «Partita non
//   giocata: **H** – **A** (Turno r)»; when the match already had a result
//   (admin change) «Risultato corretto: **H** a–b **A** (Turno r)» or
//   «Risultato corretto: partita non giocata, **H** – **A** (Turno r)». An
//   admin's first entry on a pending match is «Risultato: …». Names:
//   display_name, else username, through safeName.
// - Then the standings of GET /standings in a code block: "\n```\n", rows
//   `${rank}. ${name padded to the longest}  ${points padded} pt  W-L-D`,
//   "\n```". In the block the name is plain: backticks removed, control
//   characters replaced by a space, no Markdown escapes.
// - The save that ends the tournament (the match was pending and now every
//   match has a result) gives instead «Torneo finito! Vince **W**. Il replay
//   è aperto.», the block and "\n[Partite](<APP_BASE_URL>/d/<id>/matches)".
//   Once: later admin changes are «Risultato corretto: …».
// - allowed_mentions {parse: [], users: []}; silent at night for the
//   players (silentAtNight, flags 4096); a webhook error or no channel keep
//   the result; the webhook token is never logged nor returned.
//
// Fixture: TRI (3 players) done with its 3 matches; players named Marco,
// Luca and Giulia by seat. D1 and the Discord fake's messages are shared by
// the file (D-019): every fixture has its own tag, group and webhook.

const PREFIX = "m10t35";
const NAMES = ["Marco", "Luca", "Giulia"] as const;
const SUPPRESS_NOTIFICATIONS = 4096;
const FENCE = "```";

type Fixture = PoolFixture & { webhookId: string | null };

type SetupOptions = PoolSetupOptions & {
  channel?: boolean;
  hour?: number;
  names?: readonly string[];
};

type StandingRow = {
  rank: number;
  userId: string;
  points: number;
  matchesWon: number;
  matchesLost: number;
  matchesDrawn: number;
};

async function setup(
  tag: string,
  options: SetupOptions = {},
): Promise<Fixture> {
  const f = await setupPoolDraft(PREFIX, tag, TRI, {
    status: "done",
    ...options,
  });
  await ensureFixtureMatches(f);
  const names = options.names ?? NAMES;
  for (const [seat, player] of f.players.entries()) {
    await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
      .bind(at(names, seat), player.userId)
      .run();
    await setTimeZone(player, zoneWithLocalHour(options.hour ?? DAY_HOUR));
  }
  const webhookId =
    options.channel === false ? null : await linkChannel(f.member, f.groupId);
  return { ...f, webhookId };
}

function hookOf(f: Fixture): string {
  if (f.webhookId === null) {
    throw new Error("the fixture has no channel");
  }
  return f.webhookId;
}

function nameOf(
  f: Fixture,
  userId: string,
  names: readonly string[] = NAMES,
): string {
  const seat = f.players.findIndex((p) => p.userId === userId);
  return at(names, seat);
}

function userOf(f: Fixture, userId: string): TestUser {
  const user = f.players.find((p) => p.userId === userId);
  if (user === undefined) {
    throw new Error(`no player ${userId}`);
  }
  return user;
}

function pairings(f: Fixture): Pairing[] {
  return expectedPairings(f);
}

function rowOf(f: Fixture, p: Pairing): Promise<MatchRow> {
  return matchRow(f.draftId, p.home, p.away);
}

// ---- API ------------------------------------------------------------------------------

function matchPath(matchId: string, suffix: string): string {
  return `/api/matches/${encodeURIComponent(matchId)}${suffix}`;
}

function postResult(
  user: TestUser,
  matchId: string,
  gamesHome: number,
  gamesAway: number,
  deps: AppDeps = {},
): Promise<Response> {
  return callApp(
    apiRequest(matchPath(matchId, "/result"), {
      method: "POST",
      cookie: user.cookie,
      json: { gamesHome, gamesAway, gamesDraw: 0 },
    }),
    deps,
  );
}

function postNotPlayed(
  user: TestUser,
  matchId: string,
  deps: AppDeps = {},
): Promise<Response> {
  return callApp(
    apiRequest(matchPath(matchId, "/not-played"), {
      method: "POST",
      cookie: user.cookie,
    }),
    deps,
  );
}

async function expectOk(res: Response, label = "save"): Promise<string> {
  const text = await res.text();
  expect(res.status, `${label}: ${text}`).toBe(200);
  return text;
}

async function standingsOf(f: Fixture): Promise<StandingRow[]> {
  const body = await okJson<{ standings: StandingRow[] }>(
    await call(f.member, draftPath(f.draftId, "/standings")),
    "standings",
  );
  return body.standings;
}

// ---- Expected text --------------------------------------------------------------------

// The code block of AC2 for the current standings.
async function expectedBlock(
  f: Fixture,
  names: readonly string[] = NAMES,
): Promise<string> {
  const rows = await standingsOf(f);
  const shown = rows.map((r) => nameOf(f, r.userId, names));
  const nameWidth = Math.max(...shown.map((n) => [...n].length));
  const pointsWidth = Math.max(...rows.map((r) => String(r.points).length));
  const lines = rows.map((r, i) => {
    const name = at(shown, i);
    const padded = name + " ".repeat(nameWidth - [...name].length);
    return `${String(r.rank)}. ${padded}  ${String(r.points).padStart(pointsWidth)} pt  ${String(r.matchesWon)}-${String(r.matchesLost)}-${String(r.matchesDrawn)}`;
  });
  return [FENCE, ...lines, FENCE].join("\n");
}

function scoreHead(
  prefix: string,
  f: Fixture,
  p: Pairing,
  home: number,
  away: number,
): string {
  return `${prefix} **${nameOf(f, p.home)}** ${String(home)}–${String(away)} **${nameOf(f, p.away)}** (Turno ${String(p.round)})`;
}

function notPlayedHead(prefix: string, f: Fixture, p: Pairing): string {
  return `${prefix} **${nameOf(f, p.home)}** – **${nameOf(f, p.away)}** (Turno ${String(p.round)})`;
}

function matchesLink(f: Fixture): string {
  return `[Partite](${appBaseUrl()}/d/${f.draftId}/matches)`;
}

async function onlyNewMessage(
  f: Fixture,
  sent: number,
  label = "one message for the save",
): Promise<StoredMessage> {
  const fresh = await newMessagesSince(hookOf(f), sent);
  expect(fresh, label).toHaveLength(1);
  return at(fresh, 0);
}

async function sentCount(f: Fixture): Promise<number> {
  return (await messagesFor(hookOf(f))).length;
}

// Marco (seat 0) wins both his matches 2-0; the other match is 2-1 for home.
function winningScore(f: Fixture, p: Pairing): [number, number] {
  const marco = at(f.players, 0).userId;
  if (p.home === marco) {
    return [2, 0];
  }
  if (p.away === marco) {
    return [0, 2];
  }
  return [2, 1];
}

// ---- AC1 + AC2 ------------------------------------------------------------------------

describe("M10-T35 result messages: player report and admin change", () => {
  it("M10-T35-AC1: a player's report sends «Risultato: **H** 2–1 **A** (Turno r)» with the partial standings, once", async () => {
    const f = await setup("ac1report");
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));

    const message = await onlyNewMessage(f, sent);
    expect(message.content).toBe(
      `${scoreHead("Risultato:", f, p, 2, 1)}\n${await expectedBlock(f)}`,
    );
  });

  it("M10-T35-AC2: the block lists every player once, in the order of GET /standings, «1. Marco   3 pt  1-0-0»", async () => {
    const f = await setup("ac2rows");
    const marco = at(f.players, 0).userId;
    const p = pairings(f).find((x) => x.home === marco || x.away === marco);
    if (p === undefined) {
      throw new Error("no match of Marco");
    }
    const match = await rowOf(f, p);
    const [home, away] = p.home === marco ? [2, 1] : [1, 2];
    const sent = await sentCount(f);

    await expectOk(await postResult(userOf(f, p.home), match.id, home, away));

    const message = await onlyNewMessage(f, sent);
    const lines = message.content.split("\n");
    expect(lines[1]).toBe(FENCE);
    expect(lines.at(-1)).toBe(FENCE);
    const rows = lines.slice(2, -1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe("1. Marco   3 pt  1-0-0");
    const order = await standingsOf(f);
    rows.forEach((line, i) => {
      const r = at(order, i);
      expect(
        line.startsWith(`${String(r.rank)}. ${nameOf(f, r.userId)} `),
      ).toBe(true);
    });
  });

  it("M10-T35-AC1: a player's «non giocata» sends «Partita non giocata: **H** – **A** (Turno r)» with the standings", async () => {
    const f = await setup("ac1notplayed");
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postNotPlayed(userOf(f, p.away), match.id));

    const message = await onlyNewMessage(f, sent);
    expect(message.content).toBe(
      `${notPlayedHead("Partita non giocata:", f, p)}\n${await expectedBlock(f)}`,
    );
  });

  it("M10-T35-AC1: the admin changing a reported result sends «Risultato corretto: …» in the same format", async () => {
    const f = await setup("ac1corrected", { adminPlays: false });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));
    const sent = await sentCount(f);

    await expectOk(await postResult(f.admin, match.id, 0, 2), "admin change");

    const message = await onlyNewMessage(f, sent);
    expect(message.content).toBe(
      `${scoreHead("Risultato corretto:", f, p, 0, 2)}\n${await expectedBlock(f)}`,
    );
  });

  it("M10-T35-AC1: the admin changing a result to «non giocata» sends «Risultato corretto: partita non giocata, …»", async () => {
    const f = await setup("ac1correctednp", { adminPlays: false });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));
    const sent = await sentCount(f);

    await expectOk(await postNotPlayed(f.admin, match.id), "admin change");

    const message = await onlyNewMessage(f, sent);
    expect(message.content).toBe(
      `${notPlayedHead("Risultato corretto: partita non giocata,", f, p)}\n${await expectedBlock(f)}`,
    );
  });

  it("M10-T35-AC1: the admin's first entry on a pending match is «Risultato: …», not a correction", async () => {
    const f = await setup("ac1adminfirst", { adminPlays: false });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postResult(f.admin, match.id, 2, 0), "admin entry");

    const message = await onlyNewMessage(f, sent);
    expect(message.content.split("\n")[0]).toBe(
      scoreHead("Risultato:", f, p, 2, 0),
    );
  });

  it("M10-T35-AC4: a refused save (409 already_reported, 400, 403) sends no message", async () => {
    const f = await setup("ac4refused", { adminPlays: false });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));
    const sent = await sentCount(f);
    const third = f.players.find(
      (u) => u.userId !== p.home && u.userId !== p.away,
    );
    if (third === undefined) {
      throw new Error("no third player");
    }

    const again = await postResult(userOf(f, p.away), match.id, 0, 2);
    expect(again.status, "second report").toBe(409);
    const bad = await postResult(userOf(f, p.away), match.id, 5, 5);
    expect(bad.status, "invalid result").toBe(400);
    const forbidden = await postResult(third, match.id, 2, 0);
    expect(forbidden.status, "not a player of the match").toBe(403);

    expect(await newMessagesSince(hookOf(f), sent)).toEqual([]);
  });
});

// ---- AC3 ------------------------------------------------------------------------------

describe("M10-T35 result messages: tournament done", () => {
  it("M10-T35-AC3: the last result sends «Torneo finito! Vince **Marco**. Il replay è aperto.», the final standings and the link to «Partite», once", async () => {
    const f = await setup("ac3final", { adminPlays: false });
    const list = pairings(f);
    const sent = await sentCount(f);

    for (const p of list) {
      const [home, away] = winningScore(f, p);
      const match = await rowOf(f, p);
      await expectOk(await postResult(userOf(f, p.home), match.id, home, away));
    }

    const fresh = await newMessagesSince(hookOf(f), sent);
    expect(fresh, "one message per save").toHaveLength(list.length);
    for (const message of fresh.slice(0, -1)) {
      expect(message.content.startsWith("Risultato: ")).toBe(true);
      expect(message.content).not.toContain("Torneo finito");
    }
    expect(at(fresh, list.length - 1).content).toBe(
      `Torneo finito! Vince **Marco**. Il replay è aperto.\n${await expectedBlock(f)}\n${matchesLink(f)}`,
    );
  });

  it("M10-T35-AC3: an admin change after the end is «Risultato corretto: …», not a second «Torneo finito!»", async () => {
    const f = await setup("ac3after", { adminPlays: false });
    for (const p of pairings(f)) {
      const [home, away] = winningScore(f, p);
      const match = await rowOf(f, p);
      await expectOk(await postResult(userOf(f, p.home), match.id, home, away));
    }
    const sent = await sentCount(f);
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);

    await expectOk(await postResult(f.admin, match.id, 1, 2), "admin change");

    const message = await onlyNewMessage(f, sent);
    expect(message.content).toBe(
      `${scoreHead("Risultato corretto:", f, p, 1, 2)}\n${await expectedBlock(f)}`,
    );
    const all = await messagesFor(hookOf(f));
    expect(
      all.filter((m) => m.content.startsWith("Torneo finito!")),
      "one final message",
    ).toHaveLength(1);
  });

  it("M10-T35-AC3: a last save «non giocata» also ends the tournament with the final message", async () => {
    const f = await setup("ac3lastnp", { adminPlays: false });
    const list = pairings(f);
    const last = at(list, list.length - 1);
    for (const p of list.slice(0, -1)) {
      const [home, away] = winningScore(f, p);
      const match = await rowOf(f, p);
      await expectOk(await postResult(userOf(f, p.home), match.id, home, away));
    }
    const sent = await sentCount(f);
    const lastMatch = await rowOf(f, last);

    await expectOk(await postNotPlayed(userOf(f, last.home), lastMatch.id));

    const message = await onlyNewMessage(f, sent);
    const winner = nameOf(f, at(await standingsOf(f), 0).userId);
    expect(message.content).toBe(
      `Torneo finito! Vince **${winner}**. Il replay è aperto.\n${await expectedBlock(f)}\n${matchesLink(f)}`,
    );
  });
});

// ---- AC4 ------------------------------------------------------------------------------

// Answers the Execute Webhook calls of `webhookId` with `response()`.
function failWebhook(
  webhookId: string,
  response: () => Response,
): ExecuteWebhookAnswer {
  return (request) =>
    webhookIdOf({ method: request.method, url: request.url }) === webhookId
      ? Promise.resolve(response())
      : undefined;
}

describe("M10-T35 result messages: mentions, night, failures", () => {
  it("M10-T35-AC4: no mentions: allowed_mentions is empty, also with hostile names", async () => {
    const hostile = [
      "@everyone <@123456789012345678>",
      "a```b @here [x](https://evil.example)",
      "**Giulia**",
    ];
    const f = await setup("ac4mentions", { names: hostile });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));

    const message = await onlyNewMessage(f, sent);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    const lines = message.content.split("\n");
    expect(lines).toHaveLength(6);
    expect(message.content.split(FENCE)).toHaveLength(3);
    // Outside the code block (the head line) names are escaped.
    const head = lines[0] ?? "";
    expect(mentionedIds(head)).toEqual([]);
    expect(head).not.toContain("@everyone");
    expect(head).not.toContain("@here");
    expect(head).not.toContain("](https://evil");
    // Inside the block names are plain, without backticks.
    const block = lines.slice(2, -1).join("\n");
    expect(block).toContain("ab @here [x](https://evil.example)");
    expect(block).toContain("**Giulia**");
    expect(block).not.toContain("`");
  });

  it("M10-T35-AC4: by day the message is not silent (flags 0)", async () => {
    const f = await setup("ac4day", { hour: DAY_HOUR });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));

    expect((await onlyNewMessage(f, sent)).flags).toBe(0);
  });

  it("M10-T35-AC4: at night for the players the message is silent (A-042): flags 4096", async () => {
    const f = await setup("ac4night", { hour: NIGHT_HOUR });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const sent = await sentCount(f);

    await expectOk(await postResult(userOf(f, p.home), match.id, 2, 1));

    expect((await onlyNewMessage(f, sent)).flags).toBe(SUPPRESS_NOTIFICATIONS);
  });

  for (const [label, response] of [
    ["500", () => new Response("upstream error", { status: 500 })],
    [
      "404 Unknown Webhook",
      () =>
        Response.json(
          { message: "Unknown Webhook", code: 10015 },
          { status: 404 },
        ),
    ],
  ] as const) {
    it(`M10-T35-AC4: a webhook answering ${label} keeps the result: 200, saved, the token never logged nor returned`, async () => {
      const f = await setup(`ac4fail${label.slice(0, 3)}`);
      const p = at(pairings(f), 0);
      const match = await rowOf(f, p);
      const recorder = discordRecorder(failWebhook(hookOf(f), response));

      const { result: res, logs } = await captureLogs(() =>
        postResult(userOf(f, p.home), match.id, 2, 1, recorder.deps),
      );

      const text = await expectOk(res);
      expect(
        recorder
          .executeWebhookCalls()
          .filter((r) => webhookIdOf(r) === hookOf(f)).length,
        "the message was attempted",
      ).toBeGreaterThan(0);
      const saved = await rowOf(f, p);
      expect([saved.status, saved.games_home, saved.games_away]).toEqual([
        "reported",
        2,
        1,
      ]);
      expect(text).not.toContain(FAKE_TOKEN_PREFIX);
      for (const [name, value] of res.headers) {
        expect(value, `header ${name}`).not.toContain(FAKE_TOKEN_PREFIX);
      }
      for (const log of logs) {
        expect(log.text, `${log.method} log`).not.toContain(FAKE_TOKEN_PREFIX);
      }
    });
  }

  it("M10-T35-AC4: a successful send logs nothing with the token", async () => {
    const f = await setup("ac4logs");
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const recorder = discordRecorder();
    const sent = await sentCount(f);

    const { result: res, logs } = await captureLogs(() =>
      postResult(userOf(f, p.home), match.id, 2, 1, recorder.deps),
    );

    const text = await expectOk(res);
    expect(text).not.toContain(FAKE_TOKEN_PREFIX);
    expect(
      recorder
        .executeWebhookCalls()
        .filter((r) => webhookIdOf(r) === hookOf(f)),
      "one Execute Webhook call",
    ).toHaveLength(1);
    await onlyNewMessage(f, sent);
    for (const log of logs) {
      expect(log.text, `${log.method} log`).not.toContain(FAKE_TOKEN_PREFIX);
    }
  });

  it("M10-T35-AC4: without a channel no Discord call is made and the result is saved", async () => {
    const f = await setup("ac4nochannel", { channel: false });
    const p = at(pairings(f), 0);
    const match = await rowOf(f, p);
    const recorder = discordRecorder();

    await expectOk(
      await postResult(userOf(f, p.home), match.id, 2, 1, recorder.deps),
    );

    expect(recorder.discordCalls()).toEqual([]);
    expect((await rowOf(f, p)).status).toBe("reported");
  });
});
