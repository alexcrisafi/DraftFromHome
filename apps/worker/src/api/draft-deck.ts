// Decks (M6-T3; design: Mazzi, API dell'app; A-004, A-022, D-042, DEV-008).
// Checks of PUT, in order: guardStartedDraft (404, 409 draft_not_started,
// 403 not_a_player), done (409 draft_not_done), body (400 invalid_request),
// pool (400 CARD_NOT_IN_POOL). GET has no done check.
import {
  BASIC_COLORS,
  MAX_BASICS_PER_COLOR,
  MAX_POOL_SIZE,
  type BasicColor,
} from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { loadDeck, saveDeck } from "../drafts/deck-store";
import { engineErrorResponse } from "../drafts/engine-http";
import { guardStartedDraft, requireSeat } from "../drafts/guard";
import { seatPoolIdxs } from "../drafts/pool";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

const basicCount = z.int().min(0).max(MAX_BASICS_PER_COLOR).default(0);

// Strict: unknown keys (side, userId, C, Wastes, ...) are 400. A missing
// color counts 0.
const deckSchema = z.strictObject({
  main: z
    .array(z.int().min(0))
    .max(MAX_POOL_SIZE)
    .refine((main) => new Set(main).size === main.length),
  basics: z.strictObject(
    Object.fromEntries(BASIC_COLORS.map((color) => [color, basicCount])) as {
      [K in BasicColor]: typeof basicCount;
    },
  ),
});

// PUT /drafts/:id/deck: replaces the caller's deck.
async function putDeck(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  const { draft } = guarded;
  const seatNo = requireSeat(guarded.seatNo);
  if (draft.status !== "done") {
    return c.json({ error: "draft_not_done" }, 409);
  }
  const body = await parseJsonBody(c, deckSchema);
  if (!body.ok) {
    return body.response;
  }
  const pool = await seatPoolIdxs(c.env.DB, draft, seatNo);
  if (!pool.ok) {
    return engineErrorResponse(c, pool.error);
  }
  const mine = new Set(pool.value);
  if (!body.data.main.every((cardIdx) => mine.has(cardIdx))) {
    return c.json({ error: "invalid_request", code: "CARD_NOT_IN_POOL" }, 400);
  }
  const deck = await saveDeck(
    c.env.DB,
    draft.id,
    c.var.user.id,
    pool.value,
    body.data,
    Date.now(),
  );
  return c.json({ deck });
}

// GET /drafts/:id/deck: the caller's saved deck, or null (DEV-008).
async function getDeck(c: UserContext): Promise<Response> {
  const guarded = await guardStartedDraft(c, true);
  if (!guarded.ok) {
    return guarded.response;
  }
  return c.json({
    deck: await loadDeck(c.env.DB, guarded.draft.id, c.var.user.id),
  });
}

// Routes under /api; the session check is done by the parent router.
export function draftDeckRoutes() {
  return new Hono<UserEnv>()
    .get("/drafts/:id/deck", getDeck)
    .put("/drafts/:id/deck", putDeck);
}
