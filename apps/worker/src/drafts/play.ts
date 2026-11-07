// Inputs and outputs of a running draft (M4-T2; design: Motore del draft >
// Pick: procedura del server, steps 1 and 2; D-040).
import { packView, type DraftState, type ReplayInput } from "@mtg-draft/engine";
import { cardViews, listPicks, type CardView } from "./picks-store";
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
    };

// The seat's head pack with its card data; nothing about other packs.
export async function seatPackBody(
  db: D1Database,
  draftId: string,
  state: DraftState,
  seatNo: number,
): Promise<SeatPackBody> {
  const view = packView(state, seatNo);
  if (!view.ok) {
    throw new Error(`engine error ${view.error.code}`);
  }
  const { seatPickNo, pack } = view.value;
  if (pack === null) {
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
  };
}
