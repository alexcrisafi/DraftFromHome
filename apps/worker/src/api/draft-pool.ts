// Pools (M6-T1, M6-T2; design: API dell'app, Permessi e sicurezza > Chi vede
// cosa; A-006, A-020, A-024, D-042). Checks in guardStartedDraft; /pools then
// needs the draft admin, and a playing admin («plays» = has a seat) only
// once the draft is done.
import { poolText } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { engineErrorResponse } from "../drafts/engine-http";
import { guardStartedDraft, requireSeat } from "../drafts/guard";
import { seatPool, seatPools } from "../drafts/pool";

type UserContext = Context<UserEnv>;

// GET /drafts/:id/pool: the caller's pool, also partial while running.
async function getPool(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const cards = await seatPool(
    c.env.DB,
    guarded.draft,
    requireSeat(guarded.seatNo),
  );
  if (!cards.ok) {
    return engineErrorResponse(c, cards.error);
  }
  return c.json({ cards: cards.value });
}

// GET /drafts/:id/pool.txt: the same pool as text, in pick order.
async function getPoolText(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const cards = await seatPool(
    c.env.DB,
    guarded.draft,
    requireSeat(guarded.seatNo),
  );
  if (!cards.ok) {
    return engineErrorResponse(c, cards.error);
  }
  return c.body(poolText(cards.value.map((card) => card.name)), 200, {
    "Content-Type": "text/plain; charset=utf-8",
  });
}

// GET /drafts/:id/pools: every seat's pool, for the draft admin.
async function getPools(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, false);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft, players, seatNo } = guarded;
  if (draft.adminUserId !== c.var.user.id) {
    return c.json({ error: "forbidden" }, 403);
  }
  if (seatNo !== null && draft.status !== "done") {
    return c.json({ error: "forbidden" }, 403);
  }
  const pools = await seatPools(c.env.DB, draft);
  if (!pools.ok) {
    return engineErrorResponse(c, pools.error);
  }
  const seated = players.flatMap((player) =>
    player.seatNo === null ? [] : [{ ...player, seatNo: player.seatNo }],
  );
  return c.json({
    players: seated
      .sort((a, b) => a.seatNo - b.seatNo)
      .map((player) => {
        const cards = pools.value[player.seatNo];
        if (cards === undefined) {
          throw new Error("seat without a pool");
        }
        return {
          userId: player.userId,
          username: player.username,
          displayName: player.displayName,
          seatNo: player.seatNo,
          cards,
        };
      }),
  });
}

// Routes under /api; the session check is done by the parent router.
export function draftPoolRoutes() {
  return new Hono<UserEnv>()
    .get("/drafts/:id/pool", getPool)
    .get("/drafts/:id/pool.txt", getPoolText)
    .get("/drafts/:id/pools", getPools);
}
