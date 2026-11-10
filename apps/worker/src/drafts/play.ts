// Inputs and outputs of a running draft (M4-T2; design: Motore del draft >
// Pick: procedura del server, steps 1 and 2; D-040).
import { packView, type DraftState, type ReplayInput } from "@mtg-draft/engine";
import { cardViews, listPicks, type CardView } from "./picks-store";
import type { PackTimer } from "./timer-store";
import { foundCardIdxs, type Draft } from "./store";
import { draftConfig } from "./view";

// Everything the replay needs, read from D1. A started draft always has a
// seed and a start time; without them the row is broken: throw (500).
export async function loadPlay(
  db: D1Database,
  draft: Draft,
): Promise<ReplayInput> {
  if (draft.seed === null || draft.startedAt === null) {
    throw new Error("started draft without seed or start time");
  }
  const [cardIdxs, picks] = await Promise.all([
    foundCardIdxs(db, draft.id),
    listPicks(db, draft.id),
  ]);
  return {
    config: draftConfig(draft),
    cardIdxs,
    seed: draft.seed,
    startedAt: draft.startedAt,
    picks,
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
