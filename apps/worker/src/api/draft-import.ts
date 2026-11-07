// POST /api/drafts/:id/import (M3-T3; design: Import del cubo, API dell'app,
// Permessi e sicurezza; D-024, D-025, D-036, D-037).
//
// - First call {cubecobraId, cubeName, cards}: replaces the cube copy with
//   the compact list, without catalog data.
// - Next calls {}: complete the next IMPORT_BATCH_SIZE rows with one catalog
//   lookup. Not found cards are deleted and reported in that call only.
//
// Checks, in order: membership (404), admin (403), not started (409), body
// (400). Card data comes only through CardCatalog (D-025).
import { CUBE_ID_PATTERN, compactCardSchema } from "@mtg-draft/shared";
import type { Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { CatalogError, type CardCatalog } from "../catalog/catalog";
import { findDraftForMember } from "../drafts/store";
import {
  IMPORT_BATCH_SIZE,
  MAX_CUBE_CARDS,
  batchesLeft,
  lookupIds,
  planBatch,
  type BatchPlan,
  type PendingCard,
} from "../import/batch";
import { applyBatch, pendingCubeRows, replaceCubeCards } from "../import/store";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

export const CUBE_NAME_MAX = 200;

const startImportSchema = z.strictObject({
  cubecobraId: z.string().regex(CUBE_ID_PATTERN),
  cubeName: z.string().max(CUBE_NAME_MAX),
  cards: z.array(compactCardSchema).min(1).max(MAX_CUBE_CARDS),
});

const continueImportSchema = z.strictObject({});

// Tagged, so the handler can tell the two calls apart.
export const importBodySchema = z.union([
  startImportSchema.transform((cube) => ({ kind: "start" as const, cube })),
  continueImportSchema.transform(() => ({ kind: "continue" as const })),
]);

export type ImportResponse = {
  status: "pending" | "done";
  batchesLeft: number;
  foundCards: number;
  notFound: PendingCard[];
};

const EMPTY_PLAN: BatchPlan = { updates: [], notFound: [] };

function draftStarted(c: UserContext): Response {
  return c.json({ error: "draft_started" }, 409);
}

// `catalogFor` gives the card catalog of the request.
export function postDraftImport(catalogFor: (env: Env) => CardCatalog) {
  return async (c: UserContext): Promise<Response> => {
    const draft = await findDraftForMember(
      c.env.DB,
      c.req.param("id") ?? "",
      c.var.user.id,
    );
    if (draft === undefined) {
      return c.json({ error: "not_found" }, 404);
    }
    if (draft.adminUserId !== c.var.user.id) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (draft.status === "running" || draft.status === "done") {
      return draftStarted(c);
    }
    const body = await parseJsonBody(c, importBodySchema);
    if (!body.ok) {
      return body.response;
    }

    if (body.data.kind === "start") {
      const { cube } = body.data;
      const replaced = await replaceCubeCards(c.env.DB, draft.id, cube);
      if (!replaced) {
        // Started between the read and the write.
        return draftStarted(c);
      }
      return c.json({
        status: "pending",
        batchesLeft: batchesLeft(cube.cards.length),
        foundCards: 0,
        notFound: [],
      } satisfies ImportResponse);
    }

    if (draft.cubecobraId === null) {
      return c.json({ error: "import_not_started" }, 409);
    }
    const rows = await pendingCubeRows(c.env.DB, draft.id, IMPORT_BATCH_SIZE);
    let plan = EMPTY_PLAN;
    if (rows.length > 0) {
      try {
        const lookup = await catalogFor(c.env).lookup(lookupIds(rows));
        plan = planBatch(rows, lookup);
      } catch (err) {
        if (err instanceof CatalogError) {
          return c.json({ error: "catalog_unavailable" }, 502);
        }
        throw err;
      }
    }
    const progress = await applyBatch(c.env.DB, draft.id, plan, Date.now());
    return c.json({
      status: progress.pendingCards > 0 ? "pending" : "done",
      batchesLeft: batchesLeft(progress.pendingCards),
      foundCards: progress.foundCards,
      notFound: plan.notFound,
    } satisfies ImportResponse);
  };
}
