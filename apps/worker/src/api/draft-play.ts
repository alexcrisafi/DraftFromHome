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
  type DraftState,
} from "@mtg-draft/engine";
import { DRAFT_CONFIG_LIMITS } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { runInBackground } from "../background";
import { runAutopick, type AutopickResult } from "../drafts/autopick";
import { engineErrorResponse } from "../drafts/engine-http";
import { resolveForcedPicks } from "../drafts/forced";
import { commitPick } from "../drafts/picks-store";
import { loadPlay, pickedBody, seatPackBody } from "../drafts/play";
import {
  listOpenTimers,
  openPack,
  readTimer,
  timerOf,
} from "../drafts/timer-store";
import { guardStartedDraft, requireSeat } from "../drafts/guard";
import { newMatchRows } from "../matches/schedule";
import { autopickNotices, committedPickNotices } from "../notify/draft-events";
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

// POST /autopick: only the decision number; the seat is the caller's.
const autopickSchema = z.strictObject({ seatPickNo: z.int().min(1) });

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
  // The deadline of every seat with its head pack open; never cards.
  const now = Date.now();
  const timers = await listOpenTimers(c.env.DB, draft.id);
  const table = tableView(state.value);
  const seats = table.seats.map((seat) => {
    const timer = timers.get(seat.seatNo);
    const view = packView(state.value, seat.seatNo);
    const deadline =
      timer !== undefined && view.ok
        ? timerOf(
            timer.openPickNo,
            timer.openedAt,
            timer.deadlineAt,
            view.value.seatPickNo,
            now,
          )
        : { state: "closed" as const };
    return {
      ...seat,
      deadline: deadline.state === "closed" ? null : deadline.deadline,
      durationMs: deadline.state === "closed" ? null : deadline.durationMs,
    };
  });
  return c.json({ ...table, seats, me, now });
}

// The answer to a failed autopick on POST /autopick.
function autopickFailure(
  c: UserContext,
  result: Exclude<AutopickResult, { status: "ok" }>,
): Response {
  switch (result.status) {
    case "gone":
      return c.json({ error: "not_found" }, 404);
    case "conflict":
    case "stale":
      return c.json({ error: "stale_pick", code: "STALE_PICK" }, 409);
    case "no_pack":
      return c.json({ error: "no_pack", code: "NO_PACK" }, 409);
    case "done":
      return c.json({ error: "draft_done", code: "DRAFT_DONE" }, 409);
    case "not_opened":
      return c.json({ error: "pack_not_opened" }, 409);
    case "not_expired":
      return c.json(
        {
          error: "timer_not_expired",
          deadline: result.deadline,
          now: result.now,
        },
        409,
      );
  }
}

// The notices of a committed decision and of the forced decisions it
// uncovered, in commit order, in ONE background task after the response; a
// webhook error never undoes a pick. `first` is the triggering decision: an
// autopick sends «tempo scaduto» first, a forced one never does.
type Decision = { seatNo: number; seatPickNo: number };

function notifyDecisions(
  c: UserContext,
  events: DraftEventsFactory,
  draft: Parameters<typeof autopickNotices>[1],
  first: { decision: Decision; autopick: boolean } | null,
  forced: readonly Decision[],
): void {
  if (first === null && forced.length === 0) {
    return;
  }
  runInBackground(c, "pick notices", async () => {
    const send = events(c.env);
    if (first !== null) {
      await send(draft, () =>
        first.autopick
          ? autopickNotices(c.env.DB, draft, first.decision)
          : committedPickNotices(c.env.DB, draft, first.decision),
      );
    }
    for (const decision of forced) {
      await send(draft, () => committedPickNotices(c.env.DB, draft, decision));
    }
  });
}

// GET /drafts/:id/pack: the caller's head pack only. An expired pack is
// autopicked first and its cards never leave the server (M10-T9-AC13).
function getPack(events: DraftEventsFactory) {
  return (c: UserContext): Promise<Response> => packResponse(c, events);
}

async function packResponse(
  c: UserContext,
  events: DraftEventsFactory,
): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, players } = guarded;
  const seatNo = requireSeat(guarded.seatNo);
  // peek is exactly "1" or absent (D-076); anything else is a bad request.
  const peekValues = c.req.queries("peek");
  const peeking = peekValues !== undefined;
  if (peeking && (peekValues.length !== 1 || peekValues[0] !== "1")) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const state = replay(await loadPlay(c.env.DB, draft));
  if (!state.ok) {
    return engineErrorResponse(c, state.error);
  }
  if (peeking) {
    return peekResponse(c, draft.id, state.value, seatNo);
  }
  // A forced head left by a draft from before M10-T26 is picked first
  // (AC4); the next head, if any, is then the one opened.
  const forced = await resolveForcedPicks(
    c.env.DB,
    draft,
    players,
    Date.now(),
    state.value,
  );
  if (forced === null) {
    return c.json({ error: "not_found" }, 404);
  }
  notifyDecisions(c, events, draft, null, forced.decisions);
  const current = forced.state;
  // Only a head pack is opened; without one nothing is written (D-059).
  const view = packView(current, seatNo);
  if (!view.ok) {
    return engineErrorResponse(c, view.error);
  }
  const now = Date.now();
  const timer =
    view.value.pack === null
      ? ({ state: "closed" } as const)
      : await openPack(
          c.env.DB,
          draft.id,
          seatNo,
          view.value.seatPickNo,
          now,
          view.value.pack.cards.length,
        );
  if (timer.state === "expired" && view.value.pack !== null) {
    const { seatPickNo } = view.value;
    const result = await runAutopick(
      c.env.DB,
      draft,
      players,
      seatNo,
      seatPickNo,
      now,
    );
    if (result.status === "ok") {
      // Reload after our own commit: no stale state (DEV-021).
      const after = await resolveForcedPicks(c.env.DB, draft, players, now);
      notifyDecisions(
        c,
        events,
        draft,
        { decision: { seatNo, seatPickNo }, autopick: true },
        after?.decisions ?? [],
      );
      return c.json(
        pickedBody(after?.state ?? result.state, seatNo, seatPickNo, true),
      );
    }
    if (result.status === "gone") {
      return c.json({ error: "not_found" }, 404);
    }
    // Another decision won: answer as after a pick, the next pack stays
    // closed.
    const after = replay(await loadPlay(c.env.DB, draft));
    if (!after.ok) {
      return engineErrorResponse(c, after.error);
    }
    return c.json(pickedBody(after.value, seatNo, seatPickNo, false));
  }
  return c.json(
    await seatPackBody(c.env.DB, draft.id, current, seatNo, timer, now),
  );
}

// GET /pack?peek=1 (D-076): never writes. A head pack open and running is
// the plain body; otherwise {pack: null, queued} with the packs waiting
// (an expired or unopened head pack counts).
async function peekResponse(
  c: UserContext,
  draftId: string,
  state: DraftState,
  seatNo: number,
): Promise<Response> {
  const view = packView(state, seatNo);
  if (!view.ok) {
    return engineErrorResponse(c, view.error);
  }
  const now = Date.now();
  if (view.value.pack !== null) {
    const timer = await readTimer(
      c.env.DB,
      draftId,
      seatNo,
      view.value.seatPickNo,
      now,
    );
    if (timer.state === "running") {
      return c.json(
        await seatPackBody(c.env.DB, draftId, state, seatNo, timer, now),
      );
    }
  }
  return c.json({ pack: null, queued: state.seats[seatNo]?.queue.length ?? 0 });
}

// POST /drafts/:id/autopick (M10-T9-AC12).
function postAutopick(events: DraftEventsFactory) {
  return async (c: UserContext): Promise<Response> => {
    const guarded = await guardStartedDraft(c, true);
    if (!guarded.ok) {
      return guarded.response;
    }
    const { draft, players } = guarded;
    const seatNo = requireSeat(guarded.seatNo);
    const body = await parseJsonBody(c, autopickSchema);
    if (!body.ok) {
      return body.response;
    }
    const { seatPickNo } = body.data;
    const now = Date.now();
    const result = await runAutopick(
      c.env.DB,
      draft,
      players,
      seatNo,
      seatPickNo,
      now,
    );
    if (result.status !== "ok") {
      return autopickFailure(c, result);
    }
    const after = await resolveForcedPicks(c.env.DB, draft, players, now);
    notifyDecisions(
      c,
      events,
      draft,
      { decision: { seatNo, seatPickNo }, autopick: true },
      after?.decisions ?? [],
    );
    return c.json(
      pickedBody(after?.state ?? result.state, seatNo, seatPickNo, true),
    );
  };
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
    const committed = await commitPick(c.env.DB, draft, rows, now, matchRows);
    if (committed === "gone") {
      return c.json({ error: "not_found" }, 404);
    }
    if (committed === "conflict") {
      return c.json({ error: "stale_pick", code: "STALE_PICK" }, 409);
    }
    // Forced picks the decision uncovered, each its own commit; the state is
    // reloaded after our commit (M10-T26, DEV-021).
    const after = await resolveForcedPicks(c.env.DB, draft, players, now);
    // Step 6: the notices, ours first, then the forced ones, in one task
    // (D-044, D-051).
    notifyDecisions(
      c,
      events,
      draft,
      {
        decision: { seatNo, seatPickNo: body.data.seatPickNo },
        autopick: false,
      },
      after?.decisions ?? [],
    );
    return c.json(
      pickedBody(after?.state ?? state, seatNo, body.data.seatPickNo, false),
    );
  };
}

// Routes under /api; the session check is done by the parent router.
export function draftPlayRoutes(events: DraftEventsFactory) {
  return new Hono<UserEnv>()
    .get("/drafts/:id/table", getTable)
    .get("/drafts/:id/pack", getPack(events))
    .post("/drafts/:id/picks", postPicks(events))
    .post("/drafts/:id/autopick", postAutopick(events));
}
