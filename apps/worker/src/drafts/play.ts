// Inputs and outputs of a running draft (M4-T2; design: Motore del draft >
// Pick: procedura del server, steps 1 and 2; D-040).
import {
  packView,
  type DraftState,
  type PickRecord,
  type ReplayInput,
} from "@mtg-draft/engine";
import { cardViews, type CardView } from "./picks-store";
import type { PackTimer } from "./timer-store";
import type { Draft } from "./store";
import { draftConfig } from "./view";

// The draft was deleted (M10-T20, D-077): the callers answer 404.
export class DraftGoneError extends Error {
  constructor() {
    super("draft deleted");
    this.name = "DraftGoneError";
  }
}

// Everything the replay needs, read from D1 in one batch that also checks
// the draft still exists (a delete in flight: DraftGoneError). A started
// draft always has a seed and a start time; without them the row is broken:
// throw (500).
export async function loadPlay(
  db: D1Database,
  draft: Draft,
): Promise<ReplayInput> {
  if (draft.seed === null || draft.startedAt === null) {
    throw new Error("started draft without seed or start time");
  }
  // One result type per statement: D1 types a batch with a single row type.
  const [cards, picks, exists] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT card_idx AS cardIdx FROM cube_cards
         WHERE draft_id = ? AND image_url IS NOT NULL ORDER BY card_idx`,
      )
      .bind(draft.id),
    db
      .prepare(
        `SELECT seat_no AS seatNo, seat_pick_no AS seatPickNo, slot, round,
           pack_origin_seat AS packOriginSeat, pick_no AS pickNo,
           card_idx AS cardIdx, created_at AS createdAt
         FROM picks WHERE draft_id = ? ORDER BY id`,
      )
      .bind(draft.id),
    db.prepare("SELECT 1 AS found FROM drafts WHERE id = ?").bind(draft.id),
  ]);
  if (cards === undefined || picks === undefined || exists === undefined) {
    throw new Error("loadPlay batch returned fewer results than statements");
  }
  if (exists.results.length === 0) {
    throw new DraftGoneError();
  }
  return {
    config: draftConfig(draft),
    cardIdxs: (cards.results as { cardIdx: number }[]).map(
      (row) => row.cardIdx,
    ),
    seed: draft.seed,
    startedAt: draft.startedAt,
    picks: picks.results as PickRecord[],
  };
}

// What GET /pack and POST /picks answer (D-040).
export type SeatPackBody =
  | { pack: null }
  | {
      seatPickNo: number;
      pack: {
        round: number;
        pickNo: number;
        picksPerPass: number;
        cards: CardView[];
      };
      // The timer of the open pack (M10-T9-AC10).
      openedAt: number;
      deadline: number;
      // The total time of this pack, deadline - openedAt (M10-T26-AC3).
      durationMs: number;
      now: number;
    };

// What POST /picks answers: no cards of the next pack, only how many packs
// wait in the seat's queue (M10-T9-AC11).
export type PickedBody = {
  pack: null;
  picked: { seatPickNo: number; autopicked: boolean };
  queued: number;
};

// The seat's head pack with its card data; nothing about other packs.
// `timer` is the running or expired timer of the head pack; without one the
// body is `{pack: null}` (a pack picked meanwhile).
export async function seatPackBody(
  db: D1Database,
  draftId: string,
  state: DraftState,
  seatNo: number,
  timer: PackTimer,
  now: number,
): Promise<SeatPackBody> {
  const view = packView(state, seatNo);
  if (!view.ok) {
    throw new Error(`engine error ${view.error.code}`);
  }
  const { seatPickNo, pack } = view.value;
  if (pack === null || timer.state === "closed") {
    return { pack: null };
  }
  return {
    seatPickNo,
    pack: {
      round: pack.round,
      pickNo: pack.pickNo,
      picksPerPass: state.config.picksPerPass,
      cards: await cardViews(db, draftId, pack.cards),
    },
    openedAt: timer.openedAt,
    deadline: timer.deadline,
    durationMs: timer.durationMs,
    now,
  };
}

export function pickedBody(
  state: DraftState,
  seatNo: number,
  seatPickNo: number,
  autopicked: boolean,
): PickedBody {
  return {
    pack: null,
    picked: { seatPickNo, autopicked },
    queued: state.seats[seatNo]?.queue.length ?? 0,
  };
}
