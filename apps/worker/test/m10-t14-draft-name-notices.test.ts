import type { DraftConfig } from "@mtg-draft/engine";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import {
  linkChannel,
  messagesFor,
  newMessagesSince,
  type StoredMessage,
} from "./helpers/discord-channel";
import { insertGroup, seedDraft, testCube } from "./helpers/draft-seed";
import {
  HOUR,
  localHourIn,
  seedReminderDraft,
  seedReminderGroup,
  setTimeZone,
  utc,
} from "./helpers/reminder-seed";
import { DAY_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T14-AC6, worker side: the channel messages use
// the draft name (D-064, A-064; design: Integrazione Discord > Messaggi nel
// canale; D-044, D-051, D-058).
//
// Contract:
// - Every channel message of a draft («iscrizioni aperte», start, wave of
//   picks, new round, end, reminder) names the draft with
//   draftTitle(drafts.name, drafts.cube_name) (shared, M10-T14-AC7): the
//   draft name when there is one, else the cube name, else no name (the
//   builders of src/notify/messages.ts then leave out « **…**»).
// - PATCH /api/drafts/:id with {name, status: "lobby"} on a draft in setup
//   saves the name and sends «Iscrizioni aperte» with the NEW name.
// - The names here have no Markdown characters, so safeName leaves them as
//   they are and the test can look for «**<name>**».
//
// The draft is played through the real API (start, GET /pack, POST /picks)
// and the reminder runs through the Worker's scheduled handler. Every player
// is in a daytime zone, so no message is silent. D1 and the fake's message
// list are shared by the whole file: every test uses its own users, group
// and webhook id.

/** 2 players, 2 packs of 5, pick 1: 5 decisions a round, 2 rounds. */
const CONFIG: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};
const CUBE_NAME = "Cubo di Alex";
const MAX_CALLS = 60;

type Table = {
  admin: TestUser;
  member: TestUser;
  groupId: string;
  webhookId: string;
};

async function seedTable(tag: string): Promise<Table> {
  const admin = await loginAs(`m10t14n_${tag}_admin`);
  const member = await loginAs(`m10t14n_${tag}_member`);
  const zone = zoneWithLocalHour(DAY_HOUR);
  await setTimeZone(admin, zone);
  await setTimeZone(member, zone);
  const groupId = await insertGroup(
    env.DB,
    `M10-T14 notices ${tag}`,
    admin.userId,
    [member.userId],
  );
  const webhookId = await linkChannel(admin, groupId);
  return { admin, member, groupId, webhookId };
}

// A draft of the table with an imported cube named `cubeName`. In the lobby
// both people joined.
async function seedTableDraft(
  t: Table,
  tag: string,
  status: "setup" | "lobby",
  cubeName: string | null,
): Promise<string> {
  const { draftId } = await seedDraft(env.DB, {
    groupId: t.groupId,
    adminId: t.admin.userId,
    status,
    config: CONFIG,
    cards: testCube(tag, 30),
    seats: status === "lobby" ? [t.admin.userId, t.member.userId] : [],
  });
  await env.DB.prepare("UPDATE drafts SET cube_name = ? WHERE id = ?")
    .bind(cubeName, draftId)
    .run();
  return draftId;
}

async function call(
  user: TestUser,
  path: string,
  method: string,
  json?: unknown,
): Promise<Response> {
  return callApp(
    apiRequest(path, {
      method,
      cookie: user.cookie,
      ...(json === undefined ? {} : { json }),
    }),
  );
}

async function ok(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  expect(res.status, `${what}: ${text}`).toBe(200);
  return JSON.parse(text) as unknown;
}

function draftPath(draftId: string): string {
  return `/api/drafts/${encodeURIComponent(draftId)}`;
}

type PackBody =
  | { pack: null }
  | { seatPickNo: number; pack: { cards: { cardIdx: number }[] } };

// Starts the lobby and plays it to the end; returns every message the
// channel got from the start on.
async function startAndPlay(t: Table, draftId: string): Promise<string[]> {
  const before = (await messagesFor(t.webhookId)).length;
  await ok(
    await call(t.admin, `${draftPath(draftId)}/start`, "POST"),
    "POST start",
  );
  for (let sweep = 0; ; sweep += 1) {
    expect(sweep, "sweeps").toBeLessThan(MAX_CALLS);
    const table = (await ok(
      await call(t.admin, `${draftPath(draftId)}/table`, "GET"),
      "GET table",
    )) as { status: string };
    if (table.status === "done") {
      break;
    }
    let picked = false;
    for (const player of [t.admin, t.member]) {
      const body = (await ok(
        await call(player, `${draftPath(draftId)}/pack`, "GET"),
        "GET pack",
      )) as PackBody;
      if (body.pack === null) {
        continue;
      }
      const card = body.pack.cards[0];
      if (card === undefined) {
        throw new Error("empty pack");
      }
      await ok(
        await call(player, `${draftPath(draftId)}/picks`, "POST", {
          seatPickNo: body.seatPickNo,
          cardIdxs: [card.cardIdx],
        }),
        "POST picks",
      );
      picked = true;
    }
    expect(picked, "a seat had a pack").toBe(true);
  }
  return (await newMessagesSince(t.webhookId, before)).map((m) => m.content);
}

function one(contents: readonly string[], pattern: RegExp): string[] {
  const found = contents.filter((c) => pattern.test(c));
  expect(
    found.length,
    `${String(pattern)} in ${JSON.stringify(contents)}`,
  ).toBeGreaterThan(0);
  return found;
}

// The start, a wave of picks, a new round and the end: every kind is there.
type Kinds = {
  started: string[];
  wave: string[];
  round: string[];
  done: string[];
};

function kinds(contents: readonly string[]): Kinds {
  return {
    started: one(contents, /^Il draft.* è iniziato!/),
    wave: one(contents, /^Tutti hanno scelto il pick \d+!/),
    round: one(contents, /^Inizia il round 2 di 2 nel draft/),
    done: one(contents, /^Il draft.* è finito/),
  };
}

// ---- Registrations open ------------------------------------------------------------

describe("M10-T14 «iscrizioni aperte» with the draft name", () => {
  it('M10-T14-AC6: one PATCH {name, status: "lobby"} saves the name and sends «Iscrizioni aperte» with the new name', async () => {
    const t = await seedTable("open");
    const draftId = await seedTableDraft(t, "m10t14nopen", "setup", CUBE_NAME);
    const before = (await messagesFor(t.webhookId)).length;

    const view = (await ok(
      await call(t.admin, draftPath(draftId), "PATCH", {
        name: "  Draft   del lunedì ",
        status: "lobby",
      }),
      "PATCH name + lobby",
    )) as { name?: unknown; status?: unknown };
    expect(view.status).toBe("lobby");
    expect(view).toHaveProperty("name", "Draft del lunedì");

    const sent = await newMessagesSince(t.webhookId, before);
    expect(sent).toHaveLength(1);
    const [message] = sent as [StoredMessage];
    expect(message.content).toMatch(
      /^Iscrizioni aperte per il draft \*\*Draft del lunedì\*\*: partecipa!/,
    );
    expect(message.content).not.toContain(CUBE_NAME);
  });

  it("M10-T14-AC6: without a name «Iscrizioni aperte» uses the cube name; without both, no name", async () => {
    const t = await seedTable("openfallback");
    const withCube = await seedTableDraft(
      t,
      "m10t14nopencube",
      "setup",
      CUBE_NAME,
    );
    const without = await seedTableDraft(t, "m10t14nopennone", "setup", null);

    const before = (await messagesFor(t.webhookId)).length;
    await ok(
      await call(t.admin, draftPath(withCube), "PATCH", {
        name: null,
        status: "lobby",
      }),
      "PATCH lobby, cube name",
    );
    await ok(
      await call(t.admin, draftPath(without), "PATCH", {
        name: "   ",
        status: "lobby",
      }),
      "PATCH lobby, no names",
    );
    const sent = (await newMessagesSince(t.webhookId, before)).map(
      (m) => m.content,
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatch(
      /^Iscrizioni aperte per il draft \*\*Cubo di Alex\*\*: partecipa!/,
    );
    expect(sent[1]).toMatch(/^Iscrizioni aperte per il draft: partecipa!/);
    expect(sent[1]).not.toContain("**");
  });
});

// ---- Start, picks, rounds, end ------------------------------------------------------

describe("M10-T14 draft messages with the draft name", () => {
  it("M10-T14-AC6: the start, pick, round and end messages carry the draft name, not the cube name", async () => {
    const t = await seedTable("named");
    const draftId = await seedTableDraft(t, "m10t14nnamed", "lobby", CUBE_NAME);
    await ok(
      await call(t.admin, draftPath(draftId), "PATCH", {
        name: "Draft del lunedì",
      }),
      "PATCH name",
    );

    const contents = await startAndPlay(t, draftId);
    const found = kinds(contents);
    expect(found.started.at(0)).toMatch(
      /^Il draft \*\*Draft del lunedì\*\* è iniziato!/,
    );
    expect(found.done.at(0)).toMatch(
      /^Il draft \*\*Draft del lunedì\*\* è finito/,
    );
    for (const content of contents) {
      expect(content).toContain("**Draft del lunedì**");
      expect(content).not.toContain(CUBE_NAME);
    }
  });

  it("M10-T14-AC6: with name null they carry the cube name; with both null no name and no **", async () => {
    const t = await seedTable("fallback");
    const withCube = await seedTableDraft(
      t,
      "m10t14nfbcube",
      "lobby",
      CUBE_NAME,
    );
    const cubeContents = await startAndPlay(t, withCube);
    kinds(cubeContents);
    for (const content of cubeContents) {
      expect(content).toContain(`**${CUBE_NAME}**`);
    }

    const without = await seedTableDraft(t, "m10t14nfbnone", "lobby", null);
    const bareContents = await startAndPlay(t, without);
    const found = kinds(bareContents);
    expect(found.started.at(0)).toMatch(/^Il draft è iniziato!/);
    expect(found.done.at(0)).toMatch(/^Il draft è finito/);
    for (const content of bareContents) {
      expect(content).not.toContain("**");
    }
  });
});

// ---- Reminder ------------------------------------------------------------------------

// 13:00 in Rome.
const NOW = utc("2026-11-12T12:00:00Z");
const ROME = "Europe/Rome";

/** 2 players, 1 pack of 5, pick 1. */
const DUO: DraftConfig = {
  players: 2,
  packsPerPlayer: 1,
  packSize: 5,
  picksPerPass: 1,
};

// The cron runs over every running draft of the file's D1: drafts of the
// tests already finished are retired.
afterEach(async () => {
  await env.DB.prepare(
    "UPDATE drafts SET status = 'done' WHERE status = 'running'",
  ).run();
});

async function fireReminders(
  webhookId: string,
  scheduledTime: number,
): Promise<string[]> {
  const handler = (worker as ExportedHandler<Env>).scheduled;
  expect(handler, "scheduled handler of the Worker entry").toBeTypeOf(
    "function",
  );
  const before = (await messagesFor(webhookId)).length;
  const ctx = createExecutionContext();
  await handler?.(
    createScheduledController({ scheduledTime, cron: "0 * * * *" }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return (await newMessagesSince(webhookId, before)).map((m) => m.content);
}

async function reminderFor(
  tag: string,
  names: { name: string | null; cubeName: string | null },
): Promise<string> {
  expect(localHourIn(ROME, NOW)).toBe(13);
  const group = await seedReminderGroup(`m10t14r_${tag}`, 2, [ROME, ROME]);
  const draft = await seedReminderDraft(group, {
    tag: `m10t14r${tag}`,
    config: DUO,
    startedAt: NOW - 10 * HOUR,
  });
  await env.DB.prepare("UPDATE drafts SET name = ?, cube_name = ? WHERE id = ?")
    .bind(names.name, names.cubeName, draft.draftId)
    .run();
  const admin = group.players[0];
  if (admin === undefined) {
    throw new Error("no players");
  }
  const webhookId = await linkChannel(admin, group.groupId);
  const sent = await fireReminders(webhookId, NOW);
  expect(sent, "one reminder").toHaveLength(1);
  return sent[0] ?? "";
}

describe("M10-T14 reminder with the draft name", () => {
  it("M10-T14-AC6: the reminder of the scheduled run carries the draft name", async () => {
    const content = await reminderFor("named", {
      name: "Draft del lunedì",
      cubeName: CUBE_NAME,
    });
    expect(content).toContain("nel draft **Draft del lunedì**");
    expect(content).not.toContain(CUBE_NAME);
  });

  it("M10-T14-AC6: the reminder uses the cube name without a name, and no name without both", async () => {
    const cube = await reminderFor("cube", { name: null, cubeName: CUBE_NAME });
    expect(cube).toContain(`nel draft **${CUBE_NAME}**`);
    const bare = await reminderFor("bare", { name: null, cubeName: null });
    expect(bare).not.toContain("**");
  });
});
