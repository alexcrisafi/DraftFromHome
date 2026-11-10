// The pick log and the card data of the packs in D1 (M4-T2; design: Motore
// del draft > Pick: procedura del server; D-030, D-040).
import type { DecisionRef, PickRecord } from "@mtg-draft/engine";
import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cubeCards, picks } from "../db/schema";
import { insertMatchesStatement, type NewMatchRow } from "../matches/schedule";
import type { Draft } from "./store";

// Rows of `picks` of the draft in insertion order: the replay input.
export async function listPicks(
  db: D1Database,
  draftId: string,
): Promise<PickRecord[]> {
  return drizzle(db)
    .select({
      seatNo: picks.seatNo,
      seatPickNo: picks.seatPickNo,
      slot: picks.slot,
      round: picks.round,
      packOriginSeat: picks.packOriginSeat,
      pickNo: picks.pickNo,
      cardIdx: picks.cardIdx,
      createdAt: picks.createdAt,
    })
    .from(picks)
    .where(eq(picks.draftId, draftId))
    .orderBy(asc(picks.id));
}

// Seat and decision number of every row of the draft, in insertion order:
// all the channel notices need after a pick (D-051). No cards, no times.
export async function listDecisionRefs(
  db: D1Database,
  draftId: string,
): Promise<DecisionRef[]> {
  return drizzle(db)
    .select({ seatNo: picks.seatNo, seatPickNo: picks.seatPickNo })
    .from(picks)
    .where(eq(picks.draftId, draftId))
    .orderBy(asc(picks.id));
}

// The data of a card shown in a pack (D-040).
export type CardView = {
  cardIdx: number;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

function parseColors(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

// Indices per query: D1 allows 100 bound parameters, one goes to the draft
// id (D-042).
const CARD_IDX_CHUNK = 90;

type CardRow = Omit<CardView, "colors"> & { colors: string };

async function cardRows(
  db: D1Database,
  draftId: string,
  idxs: readonly number[],
): Promise<CardRow[]> {
  return drizzle(db)
    .select({
      cardIdx: cubeCards.cardIdx,
      name: cubeCards.name,
      manaCost: cubeCards.manaCost,
      typeLine: cubeCards.typeLine,
      cmc: cubeCards.cmc,
      colors: cubeCards.colors,
      imageUrl: cubeCards.imageUrl,
      backImageUrl: cubeCards.backImageUrl,
    })
    .from(cubeCards)
    .where(
      and(
        eq(cubeCards.draftId, draftId),
        inArray(cubeCards.cardIdx, [...idxs]),
      ),
    );
}

// The cube cards with the given indices, in the given order. Repeated
// indices give repeated cards.
export async function cardViews(
  db: D1Database,
  draftId: string,
  idxs: readonly number[],
): Promise<CardView[]> {
  const unique = [...new Set(idxs)];
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += CARD_IDX_CHUNK) {
    chunks.push(unique.slice(i, i + CARD_IDX_CHUNK));
  }
  const rows = (
    await Promise.all(chunks.map((chunk) => cardRows(db, draftId, chunk)))
  ).flat();
  const byIdx = new Map(rows.map((row) => [row.cardIdx, row]));
  return idxs.map((cardIdx) => {
    const row = byIdx.get(cardIdx);
    if (row === undefined) {
      throw new Error("card missing from cube_cards");
    }
    return { ...row, colors: parseColors(row.colors) };
  });
}

// True when `error`, or one of its causes, has `text` in its message.
function hasErrorText(error: unknown, text: string): boolean {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e.message.includes(text)) {
      return true;
    }
  }
  return false;
}

export type CommitResult = "ok" | "conflict" | "gone";

// Writes the rows of one decision in a single batch (design step 4). The same
// batch sets the draft to done when the log holds every card of the draft,
// counted in SQL, so the last of two racing picks still flips it (D-040).
// A UNIQUE violation rolls the whole batch back: "conflict" (step 5). A
// FOREIGN KEY failure means the draft was deleted meanwhile: "gone" (M10-T20).
// `matchRows`, given with the last decision of a seat, are inserted after the
// done update and only if the draft is done, so the pick that ends the draft
// creates the matches (step 7, D-043).
export async function commitPick(
  db: D1Database,
  draft: Pick<Draft, "id">,
  rows: readonly PickRecord[],
  now: number,
  matchRows: readonly NewMatchRow[] = [],
): Promise<CommitResult> {
  const insert = db.prepare(
    `INSERT INTO picks (draft_id, seat_no, seat_pick_no, slot, round,
       pack_origin_seat, pick_no, card_idx, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const done = db
    .prepare(
      `UPDATE drafts SET status = 'done', finished_at = ?2
       WHERE id = ?1 AND status = 'running'
         AND (SELECT COUNT(*) FROM picks WHERE draft_id = ?1)
           = players * packs_per_player * pack_size`,
    )
    .bind(draft.id, now);
  // The pick closes the open pack: the next one opens on GET /pack
  // (M10-T9, DEV-015). open_pick_no stays.
  const closeTimer = db
    .prepare(
      `UPDATE draft_players SET opened_at = NULL, deadline_at = NULL
       WHERE draft_id = ? AND seat_no = ? AND open_pick_no = ?`,
    )
    .bind(draft.id, rows[0]?.seatNo ?? -1, rows[0]?.seatPickNo ?? -1);
  try {
    await db.batch([
      ...rows.map((row) =>
        insert.bind(
          draft.id,
          row.seatNo,
          row.seatPickNo,
          row.slot,
          row.round,
          row.packOriginSeat,
          row.pickNo,
          row.cardIdx,
          row.createdAt,
        ),
      ),
      closeTimer,
      done,
      ...(matchRows.length > 0
        ? [insertMatchesStatement(db, draft.id, matchRows)]
        : []),
    ]);
  } catch (error) {
    if (hasErrorText(error, "UNIQUE constraint failed")) {
      return "conflict";
    }
    if (hasErrorText(error, "FOREIGN KEY constraint failed")) {
      return "gone";
    }
    throw error;
  }
  return "ok";
}
