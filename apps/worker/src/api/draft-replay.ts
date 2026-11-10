// Replay of a done draft (M8-T2; design: Statistiche, API dell'app, Permessi e
// sicurezza > Chi vede cosa; D-046, A-034). Checks in guardStartedDraft (404,
// 409 draft_not_started), then done (409 draft_not_done). Until the
// tournament is over a player gets only their own seat (scope "mine") and a
// member without a seat 409 tournament_not_done; then everyone sees every
// seat (scope "all"; D-086, M10-T29).
import { replaySteps } from "@mtg-draft/engine";
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { engineErrorResponse } from "../drafts/engine-http";
import { guardStartedDraft } from "../drafts/guard";
import { cardViews } from "../drafts/picks-store";
import { loadPlay } from "../drafts/play";
import { draftConfig } from "../drafts/view";
import { tournamentDone } from "../matches/schedule";

type UserContext = Context<UserEnv>;

// GET /drafts/:id/replay: config, seated players, the cards of the steps
// (once each) and one step per decision in log order.
async function getReplay(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, false);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, players, seatNo } = guarded;
  if (draft.status !== "done") {
    return c.json({ error: "draft_not_done" }, 409);
  }
  const all = await tournamentDone(c.env.DB, draft, players);
  if (!all && seatNo === null) {
    return c.json({ error: "tournament_not_done" }, 409);
  }
  const result = replaySteps(await loadPlay(c.env.DB, draft));
  if (!result.ok) {
    return engineErrorResponse(c, result.error);
  }
  // Scope "mine" (D-086): filter before anything is serialised.
  const steps = all
    ? result.value.steps
    : result.value.steps.filter((step) => step.seatNo === seatNo);
  const idxs = [...new Set(steps.flatMap((step) => step.pack))];
  const cards = await cardViews(c.env.DB, draft.id, idxs);
  const seated = players
    .flatMap((player) =>
      player.seatNo === null || (!all && player.seatNo !== seatNo)
        ? []
        : [
            {
              seatNo: player.seatNo,
              userId: player.userId,
              username: player.username,
              displayName: player.displayName,
            },
          ],
    )
    .sort((a, b) => a.seatNo - b.seatNo);
  return c.json({
    scope: all ? "all" : "mine",
    config: draftConfig(draft),
    players: seated,
    cards,
    steps,
  });
}

// Routes under /api; the session check is done by the parent router.
export function draftReplayRoutes() {
  return new Hono<UserEnv>().get("/drafts/:id/replay", getReplay);
}
