// The channel notices of a draft (design: Motore del draft > Avvio step 5,
// Pick: procedura del server step 6; D-044, D-051). Notices go to the whole
// table: no personal «tocca a te».
import {
  decisionNotice,
  type DecisionRef,
  type EngineResult,
  type TableNotice,
} from "@mtg-draft/engine";
import { listDecisionRefs } from "../drafts/picks-store";
import type { Draft } from "../drafts/store";
import { draftConfig } from "../drafts/view";

// One notice becomes one channel message.
export type DraftNotice =
  | { readonly type: "DRAFT_STARTED" }
  // The app picked for the seat after the timer (M10-T9, A-059).
  | { readonly type: "PICK_TIMED_OUT"; readonly seatNo: number }
  | TableNotice;

export type CommittedDecision = DecisionRef;

// The notices of a committed decision, from where its rows landed in the log
// (D-044, D-051). With concurrent picks every decision gets the notice of its
// own place in the log, so none is lost or sent twice. `log` is read after
// the commit. Empty when the decision is not in the log. Pure.
export function pickNotices(
  draft: Draft,
  log: readonly DecisionRef[],
  decision: CommittedDecision,
): EngineResult<DraftNotice[]> {
  const notice = decisionNotice(draftConfig(draft), log, decision);
  if (!notice.ok) {
    return notice;
  }
  return { ok: true, value: notice.value === null ? [] : [notice.value] };
}

// Step 6: the notices of the decision, from the seat and decision number of
// the rows read after the commit (D-051). No replay and no cube_cards.
// Throws on an engine error; the caller logs it.
export async function committedPickNotices(
  db: D1Database,
  draft: Draft,
  decision: CommittedDecision,
): Promise<DraftNotice[]> {
  const notices = pickNotices(
    draft,
    await listDecisionRefs(db, draft.id),
    decision,
  );
  if (!notices.ok) {
    throw new Error(`engine error ${notices.error.code}`);
  }
  return notices.value;
}

// The notices of an autopick: «tempo scaduto» first, then the round-based
// ones as for a manual pick (M10-T9-AC16).
export async function autopickNotices(
  db: D1Database,
  draft: Draft,
  decision: CommittedDecision,
): Promise<DraftNotice[]> {
  return [
    { type: "PICK_TIMED_OUT", seatNo: decision.seatNo },
    ...(await committedPickNotices(db, draft, decision)),
  ];
}
