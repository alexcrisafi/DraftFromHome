import type { DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";
import type { AppDeps } from "../src/app";
import { drafts } from "../src/db/schema";
import type { Draft } from "../src/drafts/store";
import { createExternalFetch, type ExternalFetch } from "../src/externals";
import { apiRequest, callApp, loginAs, type TestUser } from "./helpers/auth";
import { isDraftsUpdate, spyD1, type D1Spy } from "./helpers/d1-spy";
import {
  FAKE_TOKEN_PREFIX,
  appBaseUrl,
  captureLogs,
  discordIdOf,
  discordRecorder,
  expectChannelMessage,
  linkChannel,
  messagesFor,
  newMessagesSince,
  setWebhookStatus,
  webhookIdOf,
  type CapturedLog,
  type ExecuteWebhookAnswer,
  type StoredMessage,
} from "./helpers/discord-channel";
import {
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
} from "./helpers/draft-seed";
import { groupChannelRow, setTimeZone } from "./helpers/reminder-seed";
import { DAY_HOUR, NIGHT_HOUR, zoneWithLocalHour } from "./helpers/time-zones";

// Acceptance tests for M10-T8: the «iscrizioni aperte» message (D-058;
// design: Integrazione Discord > Messaggi nel canale, Promemoria e fascia
// notturna (Notte), Rate limit; A-001, A-042, A-049, A-050, A-051, D-044,
// M5-T4).
//
// Contract (M10-T8 plan):
// - PATCH /api/drafts/:id with status "lobby" on a draft in `setup` opens the
//   registrations. Only the request whose update moved the draft from
//   `setup` (compare-and-swap) sends the message, in the background
//   (runInBackground): one message per draft. The response is unchanged.
// - The message goes through AppDeps.externalFetch (D-031), so
//   discordRecorder sees every Discord call.
// - notifyRegistrationsOpen(env, { fetch, sleep? }, draft, now) exported by
//   src/notify/registrations-notice.ts: reads the group's channel
//   (`groups`), stops when it does not work; otherwise reads the group's
//   members (`group_members` with `users`, without the admin, by joined_at,
//   LIMIT 50), builds buildRegistrationsOpenMessage, makes it silent when
//   it is night for a mentioned member (A-042) and sends it. Failures are
//   logged without the token; a 404 marks the channel invalid (M5-T4).
//   Loaded with a dynamic import, so a missing module fails only the tests
//   that call it.
//
// D1 and the fake's message list are shared by the whole file (D-019):
// every test uses its own users, group and webhook id. callApp waits for the
// waitUntil work, so the message is in the fake when callApp returns.

// 2 packs of 5, pick 1: opening needs 2 × 10 = 20 found cards (A-047).
const CONFIG: DraftConfig = {
  players: 2,
  packsPerPlayer: 2,
  packSize: 5,
  picksPerPass: 1,
};
const ENOUGH_CARDS = 30;
const TOO_FEW_CARDS = 12;
// A-050.
const MAX_MENTIONS = 50;
const SUPPRESS_NOTIFICATIONS = 4096;

// ---- Fixtures ---------------------------------------------------------------

type Table = {
  tag: string;
  admin: TestUser;
  members: TestUser[];
  groupId: string;
  webhookId: string | null;
};

type TableOptions = {
  members?: number;
  // Link the group's channel (default true).
  channel?: boolean;
};

async function seedTable(
  tag: string,
  options: TableOptions = {},
): Promise<Table> {
  const admin = await loginAs(`m10t8_${tag}_admin`);
  const members: TestUser[] = [];
  for (let i = 0; i < (options.members ?? 3); i += 1) {
    members.push(await loginAs(`m10t8_${tag}_m${String(i)}`));
  }
  const groupId = await insertGroup(
    env.DB,
    `M10-T8 ${tag}`,
    admin.userId,
    members.map((m) => m.userId),
  );
  const webhookId =
    options.channel === false ? null : await linkChannel(admin, groupId);
  return { tag, admin, members, groupId, webhookId };
}

type DraftOptions = {
  status?: DraftStatus;
  cubeName?: string | null;
  cards?: number;
  imported?: boolean;
};

let draftCounter = 0;

// A draft of the table's group, admin = the table's admin. Default: setup,
// imported cube with enough cards.
async function seedTableDraft(
  t: Table,
  options: DraftOptions = {},
): Promise<string> {
  draftCounter += 1;
  const status = options.status ?? "setup";
  const started = status === "running" || status === "done";
  const firstMember = t.members[0];
  if (started && firstMember === undefined) {
    throw new Error("a started draft needs a member");
  }
  const { draftId } = await seedDraft(env.DB, {
    groupId: t.groupId,
    adminId: t.admin.userId,
    status,
    config: CONFIG,
    cards: testCube(
      `m10t8${t.tag}d${String(draftCounter)}`,
      options.cards ?? ENOUGH_CARDS,
    ),
    seats:
      started && firstMember !== undefined
        ? [t.admin.userId, firstMember.userId]
        : [],
  });
  await env.DB.prepare("UPDATE drafts SET cube_name = ? WHERE id = ?")
    .bind(
      options.cubeName === undefined ? "Cubo di Alex" : options.cubeName,
      draftId,
    )
    .run();
  if (options.imported === false) {
    await env.DB.prepare("UPDATE drafts SET cube_synced_at = NULL WHERE id = ?")
      .bind(draftId)
      .run();
  }
  return draftId;
}

function patchDraft(
  draftId: string,
  user: TestUser,
  json: Record<string, unknown>,
  deps: AppDeps = {},
  testEnv: Env = env,
): Promise<Response> {
  return callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(draftId)}`, {
      method: "PATCH",
      cookie: user.cookie,
      json,
    }),
    deps,
    testEnv,
  );
}

function openRegistrations(
  draftId: string,
  user: TestUser,
  deps: AppDeps = {},
  testEnv: Env = env,
): Promise<Response> {
  return patchDraft(draftId, user, { status: "lobby" }, deps, testEnv);
}

async function getDraftText(draftId: string, user: TestUser): Promise<string> {
  const res = await callApp(
    apiRequest(`/api/drafts/${encodeURIComponent(draftId)}`, {
      cookie: user.cookie,
    }),
  );
  expect(res.status, "GET the draft").toBe(200);
  return res.text();
}

async function draftStatus(draftId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT status FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<{ status: string }>();
  return row?.status;
}

async function draftRow(draftId: string): Promise<Draft> {
  const [row] = await drizzle(env.DB)
    .select()
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .limit(1);
  if (row === undefined) {
    throw new Error("no draft row");
  }
  return row;
}

function hookOf(t: Table): string {
  if (t.webhookId === null) {
    throw new Error(`${t.tag}: no channel`);
  }
  return t.webhookId;
}

async function countFor(t: Table): Promise<number> {
  return (await messagesFor(hookOf(t))).length;
}

function only<T>(items: readonly T[], what: string): T {
  expect(items, what).toHaveLength(1);
  const [item] = items;
  if (item === undefined) {
    throw new Error(what);
  }
  return item;
}

function draftLink(draftId: string): string {
  return `[Apri il draft](${appBaseUrl()}/d/${draftId})`;
}

function errorLogs(logs: readonly CapturedLog[]): CapturedLog[] {
  return logs.filter((l) => l.method === "error");
}

function logText(logs: readonly CapturedLog[]): string {
  return logs.map((l) => l.text).join("\n");
}

// Answers the Execute Webhook calls of `webhookId` with `answer()`; other
// webhooks reach the fake.
function answerFor(
  webhookId: string,
  answer: () => Promise<Response>,
): ExecuteWebhookAnswer {
  return (request) =>
    webhookIdOf({ method: request.method, url: request.url }) === webhookId
      ? answer()
      : undefined;
}

// ---- Code under test (direct call, AC8) ---------------------------------------

type NotifyRegistrationsOpen = (
  env: Env,
  deps: { fetch: ExternalFetch; sleep?: (ms: number) => Promise<void> },
  draft: Draft,
  now?: number,
) => Promise<void>;

async function loadNotify(): Promise<NotifyRegistrationsOpen> {
  let mod: { notifyRegistrationsOpen?: unknown } = {};
  try {
    mod = (await import("../src/notify/registrations-notice")) as {
      notifyRegistrationsOpen?: unknown;
    };
  } catch {
    // Missing module: the expectation below names what is missing.
  }
  expect(
    mod.notifyRegistrationsOpen,
    "notifyRegistrationsOpen exported by src/notify/registrations-notice.ts",
  ).toBeTypeOf("function");
  return mod.notifyRegistrationsOpen as NotifyRegistrationsOpen;
}

// ---- SQL analysis -------------------------------------------------------------

function tablesRead(sql: string): string[] {
  return [...sql.matchAll(/\b(?:from|join)\s+["`[]?(\w+)/gi)].map((m) =>
    (m[1] ?? "").toLowerCase(),
  );
}

function isSelect(sql: string): boolean {
  return /^\s*select\b/i.test(sql);
}

type Read = { sql: string; params: unknown[]; tables: string[] };

function readsOf(spy: D1Spy): Read[] {
  return spy.calls
    .filter((call) => isSelect(call.sql))
    .map((call) => ({
      sql: call.sql,
      params: call.params,
      tables: tablesRead(call.sql),
    }));
}

function readTables(reads: readonly Read[]): string[] {
  return [...new Set(reads.flatMap((r) => r.tables))].sort();
}

function writesOf(spy: D1Spy): string[] {
  return spy.calls.filter((c) => !isSelect(c.sql)).map((c) => c.sql);
}

// The LIMIT of a read: a literal number, or the value bound to its `?`.
function limitOf(read: Read): unknown {
  const match = /\blimit\s+(\?|\d+)/i.exec(read.sql);
  if (match === null) {
    return undefined;
  }
  if (match[1] !== "?") {
    return Number(match[1]);
  }
  const position = (read.sql.slice(0, match.index).match(/\?/g) ?? []).length;
  return read.params[position];
}

const FORBIDDEN_TABLES = /\b(draft_players|picks|cube_cards)\b/i;

// ---- A D1 that holds the drafts updates until two arrive (AC5) ---------------

type Gate = { arrive(): Promise<void>; release(): void };

function gate(parties: number): Gate {
  let waiting = 0;
  let open = false;
  let resolve: () => void = () => undefined;
  const opened = new Promise<void>((r) => {
    resolve = r;
  });
  const release = () => {
    open = true;
    resolve();
  };
  return {
    arrive() {
      if (open) {
        return Promise.resolve();
      }
      waiting += 1;
      if (waiting >= parties) {
        release();
      }
      return opened;
    },
    release,
  };
}

const EXEC_METHODS = new Set<PropertyKey>(["run", "all", "first", "raw"]);

// Every UPDATE of drafts waits at the gate, so two parallel PATCH requests
// have both read the draft in `setup` before either writes.
function gatedD1(real: D1Database, g: Gate): D1Database {
  const reals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (
    stmt: D1PreparedStatement,
    sql: string,
  ): D1PreparedStatement => {
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") {
          return (...values: unknown[]) => wrap(target.bind(...values), sql);
        }
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== "function") {
          return value;
        }
        const fn = value as (...a: unknown[]) => unknown;
        if (EXEC_METHODS.has(prop) && isDraftsUpdate(sql)) {
          return async (...args: unknown[]): Promise<unknown> => {
            await g.arrive();
            return fn.apply(target, args);
          };
        }
        return fn.bind(target);
      },
    });
    reals.set(proxy, stmt);
    return proxy;
  };
  return new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => wrap(target.prepare(sql), sql);
      }
      if (prop === "batch") {
        return (stmts: D1PreparedStatement[]) =>
          target.batch(stmts.map((s) => reals.get(s) ?? s));
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

// ---- Tests --------------------------------------------------------------------

describe("M10-T8 the message", () => {
  it("M10-T8-AC1: opening the registrations sends one «Iscrizioni aperte» message with the cube name and the link to the draft", async () => {
    const t = await seedTable("ac1");
    const draftId = await seedTableDraft(t, { cubeName: "Cubo di Alex" });
    const before = await countFor(t);
    const recorder = discordRecorder();

    const res = await openRegistrations(draftId, t.admin, recorder.deps);

    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("lobby");
    expect(await draftStatus(draftId)).toBe("lobby");
    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.content).toMatch(
      /^Iscrizioni aperte per il draft \*\*Cubo di Alex\*\*: partecipa! /,
    );
    expect(message.content.endsWith(` ${draftLink(draftId)}`)).toBe(true);
    expectChannelMessage(message, draftId, t.members.map(discordIdOf));
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      t.webhookId,
    ]);
  });

  it("M10-T8-AC1: the cube name is made harmless and a draft without a cube name gets the text without a name", async () => {
    const t = await seedTable("ac1names", { members: 1 });
    const named = await seedTableDraft(t, {
      cubeName: "Cubo *bold* @everyone",
    });
    const unnamed = await seedTableDraft(t, { cubeName: null });
    const before = await countFor(t);

    expect((await openRegistrations(named, t.admin)).status).toBe(200);
    expect((await openRegistrations(unnamed, t.admin)).status).toBe(200);

    const sent = await newMessagesSince(hookOf(t), before);
    expect(sent).toHaveLength(2);
    const [first, second] = sent as [StoredMessage, StoredMessage];
    expect(first.content).toContain(
      "Iscrizioni aperte per il draft **Cubo \\*bold\\* @",
    );
    expect(first.content).not.toContain("@everyone");
    expect(first.content).toContain(draftLink(named));
    expect(second.content).toMatch(
      /^Iscrizioni aperte per il draft: partecipa! /,
    );
    expect(second.content).toContain(draftLink(unnamed));
  });
});

describe("M10-T8 mentions", () => {
  it("M10-T8-AC2: the message mentions every group member except the admin, and nobody else", async () => {
    const t = await seedTable("ac2");
    // A user of another group, and a member of that group who is not here.
    const outsider = await loginAs("m10t8_ac2_outsider");
    await insertGroup(env.DB, "M10-T8 ac2 other", outsider.userId, [
      t.admin.userId,
    ]);
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    const res = await openRegistrations(draftId, t.admin);

    expect(res.status).toBe(200);
    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(t.members).toHaveLength(3);
    // parse [], users = the mentioned ids = the 3 members.
    expectChannelMessage(message, draftId, t.members.map(discordIdOf));
    expect(message.content).not.toContain(discordIdOf(t.admin));
    expect(message.content).not.toContain(discordIdOf(outsider));
  });

  it("M10-T8-AC2: in a group with only the admin the message goes out without mentions, with users [] (A-051)", async () => {
    const t = await seedTable("ac2alone", { members: 0 });
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    const res = await openRegistrations(draftId, t.admin);

    expect(res.status).toBe(200);
    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
    expect(message.content).not.toContain("<@");
    expect(message.content).toMatch(/^Iscrizioni aperte per il draft /);
    expectChannelMessage(message, draftId, []);
  });

  it("M10-T8-AC3: a hostile cube name adds no mentions or masked links, and with more than 50 members only the first 50 by joining date are mentioned (A-050)", async () => {
    const admin = await loginAs("m10t8_ac3_admin");
    const members: TestUser[] = [];
    for (let i = 0; i < 55; i += 1) {
      members.push(await loginAs(`m10t8_ac3_m${String(i).padStart(2, "0")}`));
    }
    // Joining order: m54 first, m00 last, so neither the creation order nor
    // the user names give the expected 50. The admin joins in the middle.
    const base = Date.now() - 100 * 60_000;
    const joins = [
      ...members.map((m, i) => ({
        userId: m.userId,
        joinedAt: base + (54 - i) * 60_000,
      })),
      { userId: admin.userId, joinedAt: base + 20 * 60_000 + 30_000 },
    ];
    const groupId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO groups (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)",
      ).bind(groupId, "M10-T8 ac3", admin.userId, base),
      ...joins.map((j) =>
        env.DB.prepare(
          "INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)",
        ).bind(groupId, j.userId, j.joinedAt),
      ),
    ]);
    const webhookId = await linkChannel(admin, groupId);
    const t: Table = { tag: "ac3", admin, members, groupId, webhookId };
    const hostile = "@everyone <@123> [x](https://evil.example/steal) "
      .repeat(10)
      .slice(0, 300);
    expect(hostile).toHaveLength(300);
    const draftId = await seedTableDraft(t, { cubeName: hostile });
    const before = await countFor(t);

    const res = await openRegistrations(draftId, admin);

    expect(res.status).toBe(200);
    const message = only(
      await newMessagesSince(webhookId, before),
      "messages in the channel",
    );
    // m54 … m05: the 50 who joined first; m04 … m00 joined last.
    const expected = members.slice(5).map(discordIdOf);
    expect(expected).toHaveLength(MAX_MENTIONS);
    expectChannelMessage(message, draftId, expected);
    expect(message.content.length).toBeLessThanOrEqual(2000);
    for (const text of ["@everyone", "<@123>", "[x](", "[x]"]) {
      expect(message.content, text).not.toContain(text);
    }
    expect(message.content.match(/\]\(/g), "masked links").toHaveLength(1);
    for (const late of members.slice(0, 5)) {
      expect(message.content).not.toContain(discordIdOf(late));
    }
    expect(message.content).not.toContain(discordIdOf(admin));
  });
});

describe("M10-T8 night", () => {
  it("M10-T8-AC4: silent (flags 4096) when it is night for at least one mentioned member", async () => {
    const t = await seedTable("ac4night");
    const [night, ...day] = t.members as [TestUser, ...TestUser[]];
    await setTimeZone(night, zoneWithLocalHour(NIGHT_HOUR));
    for (const member of day) {
      await setTimeZone(member, zoneWithLocalHour(DAY_HOUR));
    }
    await setTimeZone(t.admin, zoneWithLocalHour(DAY_HOUR));
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    expect((await openRegistrations(draftId, t.admin)).status).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.flags).toBe(SUPPRESS_NOTIFICATIONS);
    expectChannelMessage(message, draftId, t.members.map(discordIdOf));
  });

  it("M10-T8-AC4: not silent when it is day for every mentioned member, even if it is night for the admin", async () => {
    const t = await seedTable("ac4day");
    for (const member of t.members) {
      await setTimeZone(member, zoneWithLocalHour(DAY_HOUR));
    }
    await setTimeZone(t.admin, zoneWithLocalHour(NIGHT_HOUR));
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    expect((await openRegistrations(draftId, t.admin)).status).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.flags).toBe(0);
    expectChannelMessage(message, draftId, t.members.map(discordIdOf));
  });

  it("M10-T8-AC4: in a group with only the admin, the admin's night does not make the message silent", async () => {
    const t = await seedTable("ac4alone", { members: 0 });
    await setTimeZone(t.admin, zoneWithLocalHour(NIGHT_HOUR));
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    expect((await openRegistrations(draftId, t.admin)).status).toBe(200);

    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expect(message.flags).toBe(0);
  });
});

describe("M10-T8 once per draft", () => {
  it("M10-T8-AC5: two parallel PATCH status lobby from setup send one message", async () => {
    const t = await seedTable("ac5parallel");
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);
    const recorder = discordRecorder();
    const g = gate(2);
    const testEnv: Env = { ...env, DB: gatedD1(env.DB, g) };

    const [a, b] = await Promise.all(
      [0, 1].map(() =>
        openRegistrations(draftId, t.admin, recorder.deps, testEnv).finally(
          () => {
            g.release();
          },
        ),
      ),
    );

    // The request that lost the race still answers like a repeat (200).
    expect(a?.status).toBe(200);
    expect(b?.status).toBe(200);
    expect(await draftStatus(draftId)).toBe("lobby");
    only(await newMessagesSince(hookOf(t), before), "messages in the channel");
    expect(recorder.executeWebhookCalls()).toHaveLength(1);
  });

  it("M10-T8-AC5: a repeated PATCH status lobby in lobby answers 200 and sends nothing, nor does a PATCH of the configuration", async () => {
    const t = await seedTable("ac5repeat");
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    expect((await openRegistrations(draftId, t.admin)).status).toBe(200);
    only(await newMessagesSince(hookOf(t), before), "message of the opening");
    const afterOpen = await countFor(t);
    const recorder = discordRecorder();

    const repeat = await openRegistrations(draftId, t.admin, recorder.deps);
    expect(repeat.status, "repeated opening").toBe(200);
    const config = await patchDraft(
      draftId,
      t.admin,
      { packSize: 6 },
      recorder.deps,
    );
    expect(config.status, "configuration change in lobby").toBe(200);
    const both = await patchDraft(
      draftId,
      t.admin,
      { status: "lobby", packSize: 7 },
      recorder.deps,
    );
    expect(both.status, "status lobby with a configuration change").toBe(200);

    expect(await draftStatus(draftId)).toBe("lobby");
    expect(await newMessagesSince(hookOf(t), afterOpen)).toEqual([]);
    expect(recorder.executeWebhookCalls()).toEqual([]);
  });

  type Refusal = {
    label: string;
    status: number;
    error: string;
    draft: DraftOptions;
    // The member, not the admin, asks.
    byMember?: boolean;
  };

  const REFUSALS: Refusal[] = [
    {
      label: "a member who is not the admin",
      status: 403,
      error: "forbidden",
      draft: {},
      byMember: true,
    },
    {
      label: "a cube not imported",
      status: 409,
      error: "cube_not_imported",
      draft: { imported: false },
    },
    {
      label: "a cube too small for 2 players",
      status: 409,
      error: "cube_too_small",
      draft: { cards: TOO_FEW_CARDS },
    },
    {
      label: "a draft already started",
      status: 409,
      error: "draft_started",
      draft: { status: "running" },
    },
  ];

  for (const [i, refusal] of REFUSALS.entries()) {
    it(`M10-T8-AC5: a refused opening (${String(refusal.status)} ${refusal.error}) sends nothing; a good one in the same group sends one`, async () => {
      const t = await seedTable(`ac5refused${String(i)}`);
      const refused = await seedTableDraft(t, refusal.draft);
      const control = await seedTableDraft(t);
      const before = await countFor(t);
      const recorder = discordRecorder();
      const member = t.members[0];
      if (member === undefined) {
        throw new Error("no member");
      }

      const res = await openRegistrations(
        refused,
        refusal.byMember === true ? member : t.admin,
        recorder.deps,
      );

      expect(res.status, refusal.label).toBe(refusal.status);
      expect(((await res.json()) as { error?: string }).error).toBe(
        refusal.error,
      );
      expect(recorder.executeWebhookCalls(), refusal.label).toEqual([]);
      expect(await newMessagesSince(hookOf(t), before)).toEqual([]);

      // The same channel works: the good opening sends its message.
      expect(
        (await openRegistrations(control, t.admin, recorder.deps)).status,
      ).toBe(200);
      const message = only(
        await newMessagesSince(hookOf(t), before),
        "messages in the channel",
      );
      expect(message.content).toContain(draftLink(control));
      expect(message.content).not.toContain(`/d/${refused}`);
      expect(recorder.executeWebhookCalls()).toHaveLength(1);
    });
  }
});

describe("M10-T8 Discord errors", () => {
  const FAILURES: [string, () => Promise<Response>][] = [
    [
      "a 500 from the webhook",
      () =>
        Promise.resolve(
          Response.json(
            { message: "Internal error", code: 0 },
            { status: 500 },
          ),
        ),
    ],
    [
      "a network error",
      () => Promise.reject(new TypeError("Network connection lost")),
    ],
  ];

  for (const [label, answer] of FAILURES) {
    it(`M10-T8-AC6: with ${label} the PATCH answers 200 with the same body, the draft is in lobby and the error is logged without the token`, async () => {
      const t = await seedTable(`ac6${label.replace(/\W+/g, "")}`);
      const draftId = await seedTableDraft(t);
      const webhookId = hookOf(t);
      const before = await countFor(t);
      const recorder = discordRecorder(answerFor(webhookId, answer));

      const { result: res, logs } = await captureLogs(() =>
        openRegistrations(draftId, t.admin, recorder.deps),
      );
      const text = await res.text();

      expect(res.status).toBe(200);
      expect(await draftStatus(draftId)).toBe("lobby");
      // The same body as for a draft in lobby, read back.
      expect(JSON.parse(text)).toEqual(
        JSON.parse(await getDraftText(draftId, t.admin)),
      );
      expect(text).not.toContain(FAKE_TOKEN_PREFIX);

      // The message was attempted and failed.
      expect(
        recorder.executeWebhookCalls().map(webhookIdOf).length,
        "Execute Webhook calls",
      ).toBeGreaterThanOrEqual(1);
      expect(
        recorder
          .executeWebhookCalls()
          .every((c) => webhookIdOf(c) === webhookId),
      ).toBe(true);
      expect(await newMessagesSince(webhookId, before)).toEqual([]);
      expect(errorLogs(logs).length, "error lines in the logs").toBeGreaterThan(
        0,
      );
      expect(logText(logs)).not.toContain(FAKE_TOKEN_PREFIX);
      expect(logText(logs)).not.toContain("/webhooks/");
      expect((await groupChannelRow(t.groupId))?.webhook_status).toBe("ok");
    });
  }

  it("M10-T8-AC6: with a 404 the channel becomes invalid and no more calls go out", async () => {
    const t = await seedTable("ac6notfound");
    const draftId = await seedTableDraft(t);
    const next = await seedTableDraft(t);
    const webhookId = hookOf(t);
    const recorder = discordRecorder(
      answerFor(webhookId, () =>
        Promise.resolve(
          Response.json(
            { message: "Unknown Webhook", code: 10015 },
            { status: 404 },
          ),
        ),
      ),
    );

    const { result: res, logs } = await captureLogs(() =>
      openRegistrations(draftId, t.admin, recorder.deps),
    );

    expect(res.status).toBe(200);
    expect(await draftStatus(draftId)).toBe("lobby");
    expect(recorder.executeWebhookCalls().map(webhookIdOf)).toEqual([
      webhookId,
    ]);
    expect(await groupChannelRow(t.groupId)).toEqual({
      webhook_id: webhookId,
      webhook_status: "invalid",
    });
    expect(logText(logs)).not.toContain(FAKE_TOKEN_PREFIX);

    // The next opening in the group does not call Discord at all.
    const later = discordRecorder();
    expect((await openRegistrations(next, t.admin, later.deps)).status).toBe(
      200,
    );
    expect(later.discordCalls()).toEqual([]);
  });
});

describe("M10-T8 without a working channel", () => {
  it("M10-T8-AC7: without a linked channel the opening answers 200, with no request to Discord and no error in the logs", async () => {
    const t = await seedTable("ac7none", { channel: false });
    const draftId = await seedTableDraft(t);
    const recorder = discordRecorder();

    const { result: res, logs } = await captureLogs(() =>
      openRegistrations(draftId, t.admin, recorder.deps),
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("lobby");
    expect(await draftStatus(draftId)).toBe("lobby");
    expect(recorder.discordCalls()).toEqual([]);
    expect(errorLogs(logs)).toEqual([]);

    // Control: the same opening in a group with a channel does send.
    const withChannel = await seedTable("ac7control");
    const control = await seedTableDraft(withChannel);
    const before = await countFor(withChannel);
    expect((await openRegistrations(control, withChannel.admin)).status).toBe(
      200,
    );
    only(
      await newMessagesSince(hookOf(withChannel), before),
      "messages in the control channel",
    );
  });

  it("M10-T8-AC7: with the channel invalid the opening answers 200, with no request to Discord and no error in the logs", async () => {
    const t = await seedTable("ac7invalid");
    const draftId = await seedTableDraft(t);
    const control = await seedTableDraft(t);
    await setWebhookStatus(t.groupId, "invalid");
    const before = await countFor(t);
    const recorder = discordRecorder();

    const { result: res, logs } = await captureLogs(() =>
      openRegistrations(draftId, t.admin, recorder.deps),
    );

    expect(res.status).toBe(200);
    expect(await draftStatus(draftId)).toBe("lobby");
    expect(recorder.discordCalls()).toEqual([]);
    expect(errorLogs(logs)).toEqual([]);
    expect(await newMessagesSince(hookOf(t), before)).toEqual([]);

    // Control: the same channel back to ok gets the next opening.
    await setWebhookStatus(t.groupId, "ok");
    expect((await openRegistrations(control, t.admin)).status).toBe(200);
    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages after the channel is ok again",
    );
    expect(message.content).toContain(draftLink(control));
  });
});

describe("M10-T8 D1 reads of the message", () => {
  async function notifyWithSpy(
    t: Table,
    draftId: string,
    fetch: ExternalFetch = createExternalFetch(env),
  ): Promise<D1Spy> {
    const notify = await loadNotify();
    const draft = await draftRow(draftId);
    const spy = spyD1(env.DB);
    await notify({ ...env, DB: spy.db }, { fetch }, draft, Date.now());
    return spy;
  }

  it("M10-T8-AC8: with a working channel it reads the group's channel first, then the members with LIMIT 50; never draft_players, picks or cube_cards; no writes", async () => {
    const t = await seedTable("ac8ok");
    const draftId = await seedTableDraft(t);
    const before = await countFor(t);

    const spy = await notifyWithSpy(t, draftId);

    const reads = readsOf(spy);
    const [first] = reads;
    expect(first?.tables, "first read").toEqual(["groups"]);
    expect(
      reads.filter((r) => r.tables.includes("groups")),
      "reads of groups",
    ).toHaveLength(1);
    expect(readTables(reads)).toEqual(["group_members", "groups", "users"]);
    const membersReads = reads.filter((r) =>
      r.tables.includes("group_members"),
    );
    expect(membersReads.length, "reads of the members").toBeGreaterThan(0);
    for (const read of membersReads) {
      expect(limitOf(read), read.sql).toBe(MAX_MENTIONS);
    }
    expect(
      spy.calls.filter((c) => FORBIDDEN_TABLES.test(c.sql)).map((c) => c.sql),
    ).toEqual([]);
    expect(writesOf(spy)).toEqual([]);
    const message = only(
      await newMessagesSince(hookOf(t), before),
      "messages in the channel",
    );
    expectChannelMessage(message, draftId, t.members.map(discordIdOf));
  });

  it("M10-T8-AC8: without a linked channel, or with the channel invalid, it reads only groups and writes nothing", async () => {
    const none = await seedTable("ac8none", { channel: false });
    const invalid = await seedTable("ac8invalid");
    await setWebhookStatus(invalid.groupId, "invalid");

    for (const t of [none, invalid]) {
      const draftId = await seedTableDraft(t);
      const recorder = discordRecorder();
      const fetch = recorder.deps.externalFetch?.(env);
      if (fetch === undefined) {
        throw new Error("no recorder fetch");
      }

      const spy = await notifyWithSpy(t, draftId, fetch);

      const reads = readsOf(spy);
      expect(readTables(reads), t.tag).toEqual(["groups"]);
      expect(reads, `${t.tag}: reads`).toHaveLength(1);
      expect(writesOf(spy), `${t.tag}: writes`).toEqual([]);
      expect(recorder.discordCalls(), `${t.tag}: Discord calls`).toEqual([]);
    }
  });

  it("M10-T8-AC8: the only write is the 404 of M5-T4, which marks the channel invalid", async () => {
    const t = await seedTable("ac8notfound");
    const draftId = await seedTableDraft(t);
    const webhookId = hookOf(t);
    const recorder = discordRecorder(
      answerFor(webhookId, () =>
        Promise.resolve(
          Response.json(
            { message: "Unknown Webhook", code: 10015 },
            { status: 404 },
          ),
        ),
      ),
    );
    const fetch = recorder.deps.externalFetch?.(env);
    if (fetch === undefined) {
      throw new Error("no recorder fetch");
    }

    const { result: spy } = await captureLogs(() =>
      notifyWithSpy(t, draftId, fetch),
    );

    const writes = writesOf(spy);
    expect(writes, "writes").toHaveLength(1);
    expect(writes[0]).toMatch(/^\s*update\s+["`[]?groups["`\]]?\s/i);
    expect((await groupChannelRow(t.groupId))?.webhook_status).toBe("invalid");
    expect(
      spy.calls.filter((c) => FORBIDDEN_TABLES.test(c.sql)).map((c) => c.sql),
    ).toEqual([]);
  });
});
