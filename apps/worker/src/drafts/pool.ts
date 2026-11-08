// The pools of a started draft (M6-T1, M6-T2; design: API dell'app, Chi vede
// cosa; D-042): engine pool(state, seat), in pick order, with the cube card
// data.
import { pool, replay, type EngineResult } from "@mtg-draft/engine";
import { cardViews, type CardView } from "./picks-store";
import { loadPlay } from "./play";
import type { Draft } from "./store";

// The pool of every seat, indexed by seat number: one replay and one
// cardViews call for the whole table.
export async function seatPools(
  db: D1Database,
  draft: Draft,
): Promise<EngineResult<CardView[][]>> {
  const state = replay(await loadPlay(db, draft));
  if (!state.ok) {
    return state;
  }
  const idxsBySeat: number[][] = [];
  for (let seatNo = 0; seatNo < state.value.seats.length; seatNo += 1) {
    const idxs = pool(state.value, seatNo);
    if (!idxs.ok) {
      return idxs;
    }
    idxsBySeat.push(idxs.value);
  }
  const cards = await cardViews(db, draft.id, idxsBySeat.flat());
  let offset = 0;
  const pools = idxsBySeat.map((idxs) => {
    const seatCards = cards.slice(offset, offset + idxs.length);
    offset += idxs.length;
    return seatCards;
  });
  return { ok: true, value: pools };
}

// The card indices of one seat's pool, in pick order.
export async function seatPoolIdxs(
  db: D1Database,
  draft: Draft,
  seatNo: number,
): Promise<EngineResult<number[]>> {
  const state = replay(await loadPlay(db, draft));
  if (!state.ok) {
    return state;
  }
  return pool(state.value, seatNo);
}

// The pool of one seat, with the card data.
export async function seatPool(
  db: D1Database,
  draft: Draft,
  seatNo: number,
): Promise<EngineResult<CardView[]>> {
  const idxs = await seatPoolIdxs(db, draft, seatNo);
  if (!idxs.ok) {
    return idxs;
  }
  return { ok: true, value: await cardViews(db, draft.id, idxs.value) };
}
