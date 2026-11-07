// The draft API (M4-T2; design: Motore del draft > Pick: procedura del
// server, API dell'app, Permessi e sicurezza; D-033, D-040). Checks, in
// order: membership (404, same answer for a missing draft), started (409),
// seat (403, pack and picks only). The player is always the caller: no
// request field chooses the seat.
import {
  applyPick,
  infoBar,
  notifications,
  replay,
  tableView,
  type DraftEvent,
} from "@mtg-draft/engine";
import { DRAFT_CONFIG_LIMITS } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { engineErrorResponse } from "../drafts/engine-http";
import { commitPick } from "../drafts/picks-store";
import { loadPlay, seatPackBody } from "../drafts/play";
import {
  findDraftForMember,
  listDraftPlayers,
  type Draft,
} from "../drafts/store";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

// Receives the events of each committed pick (M5-T2 sends them to Discord).
export type DraftEventsSink = (
  draft: Draft,
  events: readonly DraftEvent[],
) => Promise<void>;

export type DraftEventsFactory = (env: Env) => DraftEventsSink;

// Strict: unknown keys (seatNo, userId, ...) are 400. An empty cardIdxs is
// valid here and answered by the engine (WRONG_PICK_COUNT). Upper bound of
// cardIdxs: the largest picks_per_pass (A-009); the engine checks the exact
// count.
const pickSchema = z.strictObject({
  seatPickNo: z.int().min(1),
  cardIdxs: z.array(z.int().min(0)).max(DRAFT_CONFIG_LIMITS.picksPerPass.max),
});

type Guarded =
  | { ok: true; draft: Draft; seatNo: number | null }
  | { ok: false; response: Response };

// Membership, then started, then (when `needSeat`) the caller's seat.
async function guard(c: UserContext, needSeat: boolean): Promise<Guarded> {
  const userId = c.var.user.id;
  const draft = await findDraftForMember(
    c.env.DB,
    c.req.param("id") ?? "",
    userId,
  );
  if (draft === undefined) {
    return { ok: false, response: c.json({ error: "not_found" }, 404) };
  }
  if (draft.status !== "running" && draft.status !== "done") {
    return {
      ok: false,
      response: c.json({ error: "draft_not_started" }, 409),
    };
  }
  const players = await listDraftPlayers(c.env.DB, draft.id);
  const seatNo =
    players.find((player) => player.userId === userId)?.seatNo ?? null;
  if (needSeat && seatNo === null) {
    return { ok: false, response: c.json({ error: "not_a_player" }, 403) };
  }
  return { ok: true, draft, seatNo };
}

// GET /drafts/:id/table: counts and times only, never cards (D-033).
async function getTable(c: UserContext): Promise<Response> {
  const guarded = await guard(c, false);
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
  const guarded = await guard(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, seatNo } = guarded;
  if (seatNo === null) {
    throw new Error("guard let a seatless caller through");
  }
  const state = replay(await loadPlay(c.env.DB, draft));
  if (!state.ok) {
    return engineErrorResponse(c, state.error);
  }
  return c.json(await seatPackBody(c.env.DB, draft.id, state.value, seatNo));
}

// POST /drafts/:id/picks (design: Pick: procedura del server).
function postPicks(events: DraftEventsFactory) {
  return async (c: UserContext): Promise<Response> => {
    const guarded = await guard(c, true);
    if (!guarded.ok) {
      return guarded.response;
    }
    const { draft, seatNo } = guarded;
    if (seatNo === null) {
      throw new Error("guard let a seatless caller through");
    }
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
    const { rows, previous, state } = outcome.value;
    if ((await commitPick(c.env.DB, draft, rows, now)) === "conflict") {
      return c.json({ error: "stale_pick", code: "STALE_PICK" }, 409);
    }
    await events(c.env)(draft, notifications(previous, state));
    return c.json(await seatPackBody(c.env.DB, draft.id, state, seatNo));
  };
}

const noEvents: DraftEventsFactory = () => () => Promise.resolve();

// Routes under /api; the session check is done by the parent router.
export function draftPlayRoutes(events: DraftEventsFactory = noEvents) {
  return new Hono<UserEnv>()
    .get("/drafts/:id/table", getTable)
    .get("/drafts/:id/pack", getPack)
    .post("/drafts/:id/picks", postPicks(events));
}
