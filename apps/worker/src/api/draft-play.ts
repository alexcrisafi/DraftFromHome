// The draft API (M4-T2; design: Motore del draft > Pick: procedura del
// server, API dell'app, Permessi e sicurezza; D-033, D-040). Checks in
// guardStartedDraft; the seat check is for pack and picks only. The player
// is always the caller: no request field chooses the seat.
import {
  applyPick,
  infoBar,
  packView,
  replay,
  tableView,
} from "@mtg-draft/engine";
import { DRAFT_CONFIG_LIMITS } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { runInBackground } from "../background";
import { engineErrorResponse } from "../drafts/engine-http";
import { commitPick } from "../drafts/picks-store";
import { loadPlay, pickedBody, seatPackBody } from "../drafts/play";
import { openPack } from "../drafts/timer-store";
import { guardStartedDraft, requireSeat } from "../drafts/guard";
import { newMatchRows } from "../matches/schedule";
import { committedPickNotices } from "../notify/draft-events";
import type { DraftEventsFactory } from "../notify/draft-notifier";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

// Strict: unknown keys (seatNo, userId, ...) are 400. An empty cardIdxs is
// valid here and answered by the engine (WRONG_PICK_COUNT). Upper bound of
// cardIdxs: the largest pack (A-009), so any count a pack can hold reaches
// the engine, which checks the exact count.
const pickSchema = z.strictObject({
  seatPickNo: z.int().min(1),
  cardIdxs: z.array(z.int().min(0)).max(DRAFT_CONFIG_LIMITS.packSize.max),
});

// GET /drafts/:id/table: counts and times only, never cards (D-033).
async function getTable(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, false);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, seatNo } = guarded;
  const state = replay(await loadPlay(c.env.DB, draft));
  if (!state.ok) {
    return engineErrorResponse(c, state.error);
  }
  let me = null;
  if (seatNo !== null) {
    const info = infoBar(state.value, seatNo);
    if (!info.ok) {
      return engineErrorResponse(c, info.error);
    }
    me = { seatNo, info: info.value };
  }
  return c.json({ ...tableView(state.value), me, now: Date.now() });
}

// GET /drafts/:id/pack: the caller's head pack only.
async function getPack(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft } = guarded;
  const seatNo = requireSeat(guarded.seatNo);
  const state = replay(await loadPlay(c.env.DB, draft));
  if (!state.ok) {
    return engineErrorResponse(c, state.error);
  }
  // Only a head pack is opened; without one nothing is written (D-059).
  const view = packView(state.value, seatNo);
  if (!view.ok) {
    return engineErrorResponse(c, view.error);
  }
  const now = Date.now();
  const timer =
    view.value.pack === null
      ? ({ state: "closed" } as const)
      : await openPack(c.env.DB, draft.id, seatNo, view.value.seatPickNo, now);
  return c.json(
    await seatPackBody(c.env.DB, draft.id, state.value, seatNo, timer, now),
  );
}

// POST /drafts/:id/picks (design: Pick: procedura del server).
function postPicks(events: DraftEventsFactory) {
  return async (c: UserContext): Promise<Response> => {
    const guarded = await guardStartedDraft(c, true);
    if (!guarded.ok) {
      return guarded.response;
    }
    const { draft, players } = guarded;
    const seatNo = requireSeat(guarded.seatNo);
    const body = await parseJsonBody(c, pickSchema);
    if (!body.ok) {
      return body.response;
    }
    const now = Date.now();
    const outcome = applyPick(
      await loadPlay(c.env.DB, draft),
      { seatNo, ...body.data },
      now,
    );
    if (!outcome.ok) {
      return engineErrorResponse(c, outcome.error);
    }
    const { rows, state } = outcome.value;
    // The seat's last decision may end the draft: it carries the matches
    // (step 7, D-043).
    const seatDecisions =
      (draft.packsPerPlayer * draft.packSize) / draft.picksPerPass;
    const matchRows =
      body.data.seatPickNo === seatDecisions ? newMatchRows(players) : [];
    if (
      (await commitPick(c.env.DB, draft, rows, now, matchRows)) === "conflict"
    ) {
      return c.json({ error: "stale_pick", code: "STALE_PICK" }, 409);
    }
    // Step 6: the notice of the decision, from its place in the log read
    // after the commit (D-044, D-051).
    const decision = { seatNo, seatPickNo: body.data.seatPickNo };
    runInBackground(c, "pick notices", () =>
      events(c.env)(draft, () =>
        committedPickNotices(c.env.DB, draft, decision),
      ),
    );
    return c.json(pickedBody(state, seatNo, body.data.seatPickNo, false));
  };
}

// Routes under /api; the session check is done by the parent router.
export function draftPlayRoutes(events: DraftEventsFactory) {
  return new Hono<UserEnv>()
    .get("/drafts/:id/table", getTable)
    .get("/drafts/:id/pack", getPack)
    .post("/drafts/:id/picks", postPicks(events));
}
