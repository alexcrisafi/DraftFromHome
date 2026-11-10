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
import { cubeCards, draftPlayers } from "../db/schema";
import { newMatchRows } from "../matches/schedule";
import { commitPick } from "./picks-store";
import { loadPlay } from "./play";
import type { Draft, DraftPlayer } from "./store";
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
  | { status: "done" };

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
    })
    .from(draftPlayers)
    .where(
      and(eq(draftPlayers.draftId, draft.id), eq(draftPlayers.seatNo, seatNo)),
    );
  const input = await loadPlay(db, draft);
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
  return committed === "conflict"
    ? { status: "conflict" }
    : { status: "ok", state: outcome.value.state };
}
