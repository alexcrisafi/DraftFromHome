// The autopick of an expired pack (M10-T9, D-059, A-057, A-058, DEV-015).
// Used by POST /autopick and by GET /pack. Exactly once: the commit is the
// one of a manual pick, so the UNIQUE index of `picks` decides the winner.
// Nothing here logs or returns card names or indices (M10-T9-AC17).
import {
  applyPick,
  autopickChoice,
  replay,
  type AutopickCard,
  type DraftState,
} from "@mtg-draft/engine";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { errorName } from "../background";
import { MAX_AUTOPICKS_PER_RUN } from "../config";
import { cubeCards, draftPlayers, drafts } from "../db/schema";
import type { ExternalFetch } from "../externals";
import { newMatchRows } from "../matches/schedule";
import type { Sleep } from "../discord/webhook-client";
import { autopickNotices, committedPickNotices } from "../notify/draft-events";
import { discordDraftEvents } from "../notify/draft-notifier";
import { listDraftPlayers, type Draft, type DraftPlayer } from "./store";
import { resolveForcedPicks } from "./forced";
import { commitPick } from "./picks-store";
import { DraftGoneError, loadPlay } from "./play";
import { timerOf } from "./timer-store";

// Indices per query: D1 allows 100 bound parameters, one goes to the draft
// id (D-042).
const CARD_IDX_CHUNK = 90;

export type AutopickResult =
  | { status: "ok"; state: DraftState }
  | { status: "conflict" }
  | { status: "not_expired"; deadline: number; now: number }
  | { status: "not_opened" }
  | { status: "stale" }
  | { status: "no_pack" }
  | { status: "done" }
  | { status: "gone" };

function parseColors(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

// Only the fields the autopick reads.
async function autopickCards(
  db: D1Database,
  draftId: string,
  idxs: readonly number[],
): Promise<AutopickCard[]> {
  const unique = [...new Set(idxs)];
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += CARD_IDX_CHUNK) {
    chunks.push(unique.slice(i, i + CARD_IDX_CHUNK));
  }
  const rows = (
    await Promise.all(
      chunks.map((chunk) =>
        drizzle(db)
          .select({
            cardIdx: cubeCards.cardIdx,
            typeLine: cubeCards.typeLine,
            colors: cubeCards.colors,
            elo: cubeCards.elo,
          })
          .from(cubeCards)
          .where(
            and(
              eq(cubeCards.draftId, draftId),
              inArray(cubeCards.cardIdx, chunk),
            ),
          ),
      ),
    )
  ).flat();
  return rows.map((row) => ({ ...row, colors: parseColors(row.colors) }));
}

export async function runAutopick(
  db: D1Database,
  draft: Draft,
  players: readonly DraftPlayer[],
  seatNo: number,
  seatPickNo: number,
  now: number,
): Promise<AutopickResult> {
  // The timer is read before the log: a pick landing in between shows in
  // the replay as stale, never as an unopened pack.
  const [row] = await drizzle(db)
    .select({
      openPickNo: draftPlayers.openPickNo,
      openedAt: draftPlayers.openedAt,
      deadlineAt: draftPlayers.deadlineAt,
    })
    .from(draftPlayers)
    .where(
      and(eq(draftPlayers.draftId, draft.id), eq(draftPlayers.seatNo, seatNo)),
    );
  let input;
  try {
    input = await loadPlay(db, draft);
  } catch (err) {
    if (err instanceof DraftGoneError) {
      return { status: "gone" };
    }
    throw err;
  }
  const replayed = replay(input);
  if (!replayed.ok) {
    throw new Error(`engine error ${replayed.error.code}`);
  }
  const state = replayed.value;
  const seat = state.seats[seatNo];
  if (seat === undefined) {
    throw new Error("autopick for a seat outside the table");
  }
  if (state.status === "done") {
    return { status: "done" };
  }
  if (seatPickNo !== seat.decisions + 1) {
    return { status: "stale" };
  }
  const head = seat.queue[0];
  if (head === undefined) {
    return { status: "no_pack" };
  }
  const timer = timerOf(
    row?.openPickNo ?? null,
    row?.openedAt ?? null,
    row?.deadlineAt ?? null,
    seatPickNo,
    now,
  );
  if (timer.state === "closed") {
    return { status: "not_opened" };
  }
  if (timer.state === "running") {
    return { status: "not_expired", deadline: timer.deadline, now };
  }
  const cards = await autopickCards(db, draft.id, [
    ...head.cards,
    ...seat.pool,
  ]);
  const choice = autopickChoice(state, seatNo, cards, input.seed);
  if (!choice.ok) {
    throw new Error(`engine error ${choice.error.code}`);
  }
  const outcome = applyPick(
    input,
    { seatNo, seatPickNo, cardIdxs: choice.value },
    now,
  );
  if (!outcome.ok) {
    throw new Error(`engine error ${outcome.error.code}`);
  }
  const seatDecisions =
    (draft.packsPerPlayer * draft.packSize) / draft.picksPerPass;
  const matchRows = seatPickNo === seatDecisions ? newMatchRows(players) : [];
  const committed = await commitPick(
    db,
    draft,
    outcome.value.rows,
    now,
    matchRows,
  );
  return committed === "ok"
    ? { status: "ok", state: outcome.value.state }
    : { status: committed };
}

export type AutopickRunDeps = {
  externalFetch: ExternalFetch;
  // The wait before a 429 retry; default realSleep.
  sleep?: Sleep;
};

type ExpiredTimer = {
  draft_id: string;
  seat_no: number;
  open_pick_no: number;
  opened_at: number;
};

// Clears a timer whose pack was already picked: no pick, no message.
async function clearTimer(db: D1Database, timer: ExpiredTimer): Promise<void> {
  await db
    .prepare(
      `UPDATE draft_players SET opened_at = NULL, deadline_at = NULL
       WHERE draft_id = ?1 AND seat_no = ?2 AND opened_at = ?3`,
    )
    .bind(timer.draft_id, timer.seat_no, timer.opened_at)
    .run();
}

// The rows looked at per run: a wider window than the attempts, so the
// timers of a draft that keeps failing cannot fill it and starve the others
// (M10-T9-AC19). Still one LIMIT on the partial index of open timers.
const AUTOPICK_WINDOW = MAX_AUTOPICKS_PER_RUN * 4;

// The 5-minute cron (M10-T9-AC19, DEV-015): autopicks the oldest expired
// timers of running drafts, with or without a Discord channel. Only real
// attempts count against MAX_AUTOPICKS_PER_RUN; a stale timer is cleared for
// free. The selection reads only the partial index of open timers. After an
// error on a draft its other timers are skipped for the run. Errors are
// logged by code and do not stop the other drafts; the notices are sent and
// awaited within the run.
export async function runAutopicks(
  env: Env,
  deps: AutopickRunDeps,
  now: number,
): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT dp.draft_id, dp.seat_no, dp.open_pick_no, dp.opened_at
     FROM draft_players dp
     JOIN drafts d ON d.id = dp.draft_id AND d.status = 'running'
     WHERE dp.deadline_at IS NOT NULL AND dp.deadline_at <= ?1
     ORDER BY dp.deadline_at
     LIMIT ?2`,
  )
    .bind(now, AUTOPICK_WINDOW)
    .all<ExpiredTimer>();
  const events = discordDraftEvents(() => deps.externalFetch, deps.sleep)(env);
  // The draft and its players, read once per draft.
  const loaded = new Map<
    string,
    { draft: Draft; players: DraftPlayer[] } | undefined
  >();
  const failed = new Set<string>();
  let attempts = 0;
  for (const timer of results) {
    if (failed.has(timer.draft_id)) {
      continue;
    }
    try {
      if (!loaded.has(timer.draft_id)) {
        const [draft] = await drizzle(env.DB)
          .select()
          .from(drafts)
          .where(eq(drafts.id, timer.draft_id));
        loaded.set(
          timer.draft_id,
          draft === undefined
            ? undefined
            : { draft, players: await listDraftPlayers(env.DB, draft.id) },
        );
      }
      const entry = loaded.get(timer.draft_id);
      if (entry === undefined) {
        continue;
      }
      if (attempts >= MAX_AUTOPICKS_PER_RUN) {
        break;
      }
      attempts += 1;
      const { draft, players } = entry;
      const decision = {
        seatNo: timer.seat_no,
        seatPickNo: timer.open_pick_no,
      };
      const result = await runAutopick(
        env.DB,
        draft,
        players,
        decision.seatNo,
        decision.seatPickNo,
        now,
      );
      if (result.status === "ok") {
        // State reloaded after our commit (DEV-021); one chain of notices.
        const forced = await resolveForcedPicks(env.DB, draft, players, now);
        await events(draft, () => autopickNotices(env.DB, draft, decision));
        for (const next of forced?.decisions ?? []) {
          await events(draft, () => committedPickNotices(env.DB, draft, next));
        }
      } else if (
        result.status === "stale" ||
        result.status === "no_pack" ||
        result.status === "done"
      ) {
        await clearTimer(env.DB, timer);
        // A cleared stale timer is not a real attempt.
        attempts -= 1;
      }
    } catch (err) {
      failed.add(timer.draft_id);
      console.error(`autopick failed: ${errorName(err)}`);
    }
  }
}
