// Replay of a done draft (M8-T2; design: Statistiche, API dell'app, Permessi e
// sicurezza > Chi vede cosa; D-046, A-034). Checks in guardStartedDraft (404,
// 409 draft_not_started), then done (409 draft_not_done). Every member sees
// every seat (A-034).
import { replaySteps } from "@mtg-draft/engine";
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { engineErrorResponse } from "../drafts/engine-http";
import { guardStartedDraft } from "../drafts/guard";
import { cardViews } from "../drafts/picks-store";
import { loadPlay } from "../drafts/play";
import { draftConfig } from "../drafts/view";

type UserContext = Context<UserEnv>;

// GET /drafts/:id/replay: config, seated players, the cards of the steps
// (once each) and one step per decision in log order.
async function getReplay(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, false);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, players } = guarded;
  if (draft.status !== "done") {
    return c.json({ error: "draft_not_done" }, 409);
  }
  const result = replaySteps(await loadPlay(c.env.DB, draft));
  if (!result.ok) {
    return engineErrorResponse(c, result.error);
  }
  const { steps } = result.value;
  const idxs = [...new Set(steps.flatMap((step) => step.pack))];
  const cards = await cardViews(c.env.DB, draft.id, idxs);
  const seated = players
    .flatMap((player) =>
      player.seatNo === null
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
  return c.json({ config: draftConfig(draft), players: seated, cards, steps });
}

// Routes under /api; the session check is done by the parent router.
export function draftReplayRoutes() {
  return new Hono<UserEnv>().get("/drafts/:id/replay", getReplay);
}
