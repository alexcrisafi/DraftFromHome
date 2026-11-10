// Seeding and clock helpers for the cron reminder and webhook error tests
// (M5-T3, M5-T4; design: Integrazione Discord > Promemoria e fascia
// notturna, Rate limit; D-044, A-001).
//
// Contract of the code under test (D-044 plan):
// - `runReminders(env, deps, now)` exported by src/notify/reminders.ts.
//   `deps.externalFetch` is the fetch for Discord (a plain ExternalFetch);
//   `deps.sleep(ms)`, optional, is the wait before a retry after a 429.
//   `now` is the time of the cron run, epoch ms: no real clock.
// - The Worker entry (src/index.ts) exports `scheduled`, which calls
//   runReminders with `controller.scheduledTime`.
//
// The module is loaded with a dynamic import, so a missing module fails
// each test on its own instead of the whole file.
//
// Drafts are written with SQL (draft-seed.ts). Their pick log is played by
// the engine at chosen times, so the arrival time of every pack (the start
// of a seat's wait) is known. D1 is isolated per file, not per test
// (D-019): every test uses its own users, group and webhook, and the
// assertions only look at that webhook.
import {
  applyPick,
  replay,
  type DraftConfig,
  type DraftState,
  type EngineResult,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import type { ExternalFetch } from "../../src/externals";
import { loginAs, type TestUser } from "./auth";
import {
  foundIdxs,
  insertGroup,
  seedDraft,
  testCube,
  type DraftStatus,
} from "./draft-seed";

export const HOUR = 3_600_000;
export const MINUTE = 60_000;

// ---- Code under test ---------------------------------------------------------

export type ReminderDeps = {
  externalFetch: ExternalFetch;
  sleep?: (ms: number) => Promise<void>;
};

export type RunReminders = (
  env: Env,
  deps: ReminderDeps,
  now: number,
) => Promise<unknown>;

export async function loadRunReminders(): Promise<RunReminders> {
  const mod = (await import("../../src/notify/reminders")) as {
    runReminders?: unknown;
  };
  expect(
    mod.runReminders,
    "runReminders exported by src/notify/reminders.ts",
  ).toBeTypeOf("function");
  return mod.runReminders as RunReminders;
}

// ---- Clock -------------------------------------------------------------------

export function utc(iso: string): number {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) {
    throw new Error(`bad date ${iso}`);
  }
  return at;
}

// Local hour 0–23 at `at` in `timeZone`: a check that a fixture really is
// the day or night case the test is about.
export function localHourIn(timeZone: string, at: number): number {
  return (
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour: "numeric",
        hourCycle: "h23",
      }).format(at),
    ) % 24
  );
}

// ---- Engine --------------------------------------------------------------------

function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`engine error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

export type TimedDecision = { seatNo: number; at: number };

type EngineInput = {
  config: DraftConfig;
  idxs: number[];
  seed: string;
  startedAt: number;
};

function replayInput(
  f: EngineInput,
  picks: readonly PickRecord[],
): ReplayInput {
  return {
    config: f.config,
    cardIdxs: f.idxs,
    seed: f.seed,
    startedAt: f.startedAt,
    picks,
  };
}

export function stateOf(
  f: EngineInput,
  picks: readonly PickRecord[],
): DraftState {
  return expectOk(replay(replayInput(f, picks)));
}

// Plays the decisions in order, each at its own time: the seat takes the
// last n cards of its head pack.
function playAt(
  f: EngineInput,
  decisions: readonly TimedDecision[],
): PickRecord[] {
  let picks: PickRecord[] = [];
  for (const { seatNo, at } of decisions) {
    const state = stateOf(f, picks);
    const seat = state.seats[seatNo];
    const pack = seat?.queue[0];
    if (seat === undefined || pack === undefined) {
      throw new Error(`seat ${String(seatNo)} has no pack`);
    }
    const outcome = expectOk(
      applyPick(
        replayInput(f, picks),
        {
          seatNo,
          seatPickNo: seat.decisions + 1,
          cardIdxs: pack.cards.slice(-state.config.picksPerPass).reverse(),
        },
        at,
      ),
    );
    picks = [...picks, ...outcome.rows];
  }
  return picks;
}

// ---- Seeding -------------------------------------------------------------------

export type ReminderGroup = {
  // players[i] is the i-th user; with seedReminderDraft it sits at seat i.
  players: TestUser[];
  groupId: string;
};

// `count` users in one group, with the given IANA time zones (default
// Europe/Rome, the users.timezone default).
export async function seedReminderGroup(
  tag: string,
  count: number,
  timeZones: readonly string[] = [],
): Promise<ReminderGroup> {
  const players: TestUser[] = [];
  for (let i = 0; i < count; i += 1) {
    const user = await loginAs(`${tag}_p${String(i)}`);
    await setTimeZone(user, timeZones[i] ?? "Europe/Rome");
    players.push(user);
  }
  const [admin, ...others] = players;
  if (admin === undefined) {
    throw new Error("no players");
  }
  const groupId = await insertGroup(
    env.DB,
    `Reminders ${tag}`,
    admin.userId,
    others.map((p) => p.userId),
  );
  return { players, groupId };
}

export type ReminderDraft = {
  draftId: string;
  config: DraftConfig;
  idxs: number[];
  seed: string;
  startedAt: number;
  log: PickRecord[];
};

// A draft of the group with every player seated (players[i] at seat i).
// `decisions` is the pick log, played at the given times.
export async function seedReminderDraft(
  group: ReminderGroup,
  options: {
    tag: string;
    config: DraftConfig;
    startedAt: number;
    status?: DraftStatus;
    decisions?: readonly TimedDecision[];
  },
): Promise<ReminderDraft> {
  const { config, startedAt } = options;
  expect(group.players).toHaveLength(config.players);
  const admin = group.players[0];
  if (admin === undefined) {
    throw new Error("no players");
  }
  const cards = testCube(
    options.tag,
    config.players * config.packsPerPlayer * config.packSize + 4,
  );
  const seed = `${options.tag}-seed`;
  const engineInput = { config, idxs: foundIdxs(cards), seed, startedAt };
  const log = playAt(engineInput, options.decisions ?? []);
  const { draftId } = await seedDraft(env.DB, {
    groupId: group.groupId,
    adminId: admin.userId,
    status: options.status ?? "running",
    config,
    cards,
    seats: group.players.map((p) => p.userId),
    seed,
    startedAt,
    finishedAt: options.status === "done" ? startedAt + HOUR : null,
    picks: log,
  });
  return { draftId, ...engineInput, log };
}

// ---- D1 --------------------------------------------------------------------------

export async function setTimeZone(
  user: TestUser,
  timeZone: string,
): Promise<void> {
  await env.DB.prepare("UPDATE users SET timezone = ? WHERE id = ?")
    .bind(timeZone, user.userId)
    .run();
}

export async function setLastReminder(
  draftId: string,
  user: TestUser,
  at: number | null,
): Promise<void> {
  await env.DB.prepare(
    "UPDATE draft_players SET last_reminder_at = ? WHERE draft_id = ? AND user_id = ?",
  )
    .bind(at, draftId, user.userId)
    .run();
}

// last_reminder_at of every seat of the draft, by seat_no.
export async function lastReminders(
  draftId: string,
): Promise<(number | null)[]> {
  const { results } = await env.DB.prepare(
    "SELECT seat_no, last_reminder_at FROM draft_players WHERE draft_id = ? ORDER BY seat_no",
  )
    .bind(draftId)
    .all<{ seat_no: number; last_reminder_at: number | null }>();
  return results.map((row) => row.last_reminder_at);
}

export type GroupChannelRow = {
  webhook_id: string | null;
  webhook_status: "ok" | "invalid";
};

export async function groupChannelRow(
  groupId: string,
): Promise<GroupChannelRow | null> {
  return env.DB.prepare(
    "SELECT webhook_id, webhook_status FROM groups WHERE id = ?",
  )
    .bind(groupId)
    .first<GroupChannelRow>();
}

// ---- Reminder text (M10-T9-AC21, D-059, A-060) -------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The reminder text of D-059 (A-060): «Hey <@a>, devi aprire il pacchetto
// nel draft **X**!» with one late seat, «Hey <@a> <@b>, dovete …» with more,
// then the draft link. The mentioned ids themselves are checked by
// expectChannelMessage; here only their number and the wording. `draftName`
// is the bold name as the message shows it (undefined: any name, or none).
export function expectReminderText(
  content: string,
  mentionCount: number,
  draftName?: string,
): void {
  const verb = mentionCount === 1 ? "devi" : "dovete";
  const mentions = Array.from({ length: mentionCount }, () => "<@\\d+>").join(
    " ",
  );
  const name =
    draftName === undefined
      ? "(?: \\*\\*[^\\n]+\\*\\*)?"
      : ` \\*\\*${escapeRegExp(draftName)}\\*\\*`;
  expect(content).toMatch(
    new RegExp(
      `^Hey ${mentions}, ${verb} aprire il pacchetto nel draft${name}! \\[Apri il draft\\]\\(https?://[^)\\s]+/d/[^)\\s]+\\)$`,
    ),
  );
}
