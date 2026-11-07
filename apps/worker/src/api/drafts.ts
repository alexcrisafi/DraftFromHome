// Draft creation and configuration (M3-T2; design: API dell'app, Permessi e
// sicurezza; A-009, A-010, A-019, D-023, D-036, DEV-005). A missing draft and
// a draft of a group the caller is not a member of give the same 404.
import { cubeShortfall, validateConfig } from "@mtg-draft/engine";
import { DEFAULT_DRAFT_SETTINGS, DRAFT_CONFIG_LIMITS } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import {
  countFoundCards,
  findDraftForMember,
  insertDraft,
  updateDraftBeforeStart,
  type Draft,
  type DraftPatch,
} from "../drafts/store";
import { draftConfig, toDraftView } from "../drafts/view";
import { findMemberGroup } from "../groups/store";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

function limitedInt(limits: { min: number; max: number }) {
  return z.int().min(limits.min).max(limits.max);
}

// Strict: unknown keys are 400. The only status change is to "lobby" (A-010).
export const draftPatchSchema = z.strictObject({
  players: limitedInt(DRAFT_CONFIG_LIMITS.players).optional(),
  packsPerPlayer: limitedInt(DRAFT_CONFIG_LIMITS.packsPerPlayer).optional(),
  packSize: limitedInt(DRAFT_CONFIG_LIMITS.packSize).optional(),
  picksPerPass: limitedInt(DRAFT_CONFIG_LIMITS.picksPerPass).optional(),
  adminPlays: z.boolean().optional(),
  status: z.literal("lobby").optional(),
});

function notFound(c: UserContext): Response {
  return c.json({ error: "not_found" }, 404);
}

function draftStarted(c: UserContext): Response {
  return c.json({ error: "draft_started" }, 409);
}

function isStarted(draft: Draft): boolean {
  return draft.status === "running" || draft.status === "done";
}

async function draftResponse(
  c: UserContext,
  draft: Draft,
  status: 200 | 201 = 200,
): Promise<Response> {
  const found = await countFoundCards(c.env.DB, draft.id);
  return c.json(toDraftView(draft, found), status);
}

// POST /groups/:id/drafts. No body: the draft starts with the defaults.
async function postDraft(c: UserContext): Promise<Response> {
  const group = await findMemberGroup(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (group === undefined) {
    return notFound(c);
  }
  const draft: Draft = {
    id: crypto.randomUUID(),
    groupId: group.id,
    adminUserId: c.var.user.id,
    adminPlays: DEFAULT_DRAFT_SETTINGS.adminPlays ? 1 : 0,
    status: "setup",
    cubecobraId: null,
    cubeName: null,
    cubeSyncedAt: null,
    players: DEFAULT_DRAFT_SETTINGS.players,
    packsPerPlayer: DEFAULT_DRAFT_SETTINGS.packsPerPlayer,
    packSize: DEFAULT_DRAFT_SETTINGS.packSize,
    picksPerPass: DEFAULT_DRAFT_SETTINGS.picksPerPass,
    seed: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
  };
  await insertDraft(c.env.DB, draft);
  return draftResponse(c, draft, 201);
}

// GET /drafts/:id
async function getDraft(c: UserContext): Promise<Response> {
  const draft = await findDraftForMember(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (draft === undefined) {
    return notFound(c);
  }
  return draftResponse(c, draft);
}

// PATCH /drafts/:id. Checks, in order: membership (404), admin (403), not
// started (409), body (400), merged config (400 + engine code), then for
// status "lobby" the imported cube and its size (409). Nothing is saved on
// any error.
async function patchDraft(c: UserContext): Promise<Response> {
  const draft = await findDraftForMember(
    c.env.DB,
    c.req.param("id") ?? "",
    c.var.user.id,
  );
  if (draft === undefined) {
    return notFound(c);
  }
  if (draft.adminUserId !== c.var.user.id) {
    return c.json({ error: "forbidden" }, 403);
  }
  if (isStarted(draft)) {
    return draftStarted(c);
  }
  const body = await parseJsonBody(c, draftPatchSchema);
  if (!body.ok) {
    return body.response;
  }
  const { adminPlays, status, ...configPatch } = body.data;
  const config = { ...draftConfig(draft), ...configPatch };
  const valid = validateConfig(config);
  if (!valid.ok) {
    return c.json({ error: "invalid_request", code: valid.error.code }, 400);
  }

  const found = await countFoundCards(c.env.DB, draft.id);
  if (status === "lobby") {
    if (draft.cubeSyncedAt === null) {
      return c.json({ error: "cube_not_imported" }, 409);
    }
    const shortfall = cubeShortfall(config, found);
    if (shortfall.missing > 0) {
      return c.json({ error: "cube_too_small", ...shortfall }, 409);
    }
  }

  const patch: DraftPatch = { ...configPatch };
  if (adminPlays !== undefined) {
    patch.adminPlays = adminPlays ? 1 : 0;
  }
  if (status !== undefined) {
    patch.status = status;
  }
  if (Object.keys(patch).length === 0) {
    return c.json(toDraftView(draft, found));
  }
  const updated = await updateDraftBeforeStart(c.env.DB, draft.id, patch);
  if (updated === undefined) {
    // Started between the read and the update.
    return draftStarted(c);
  }
  return c.json(toDraftView(updated, found));
}

// Routes under /api; the session check is done by the parent router.
export function draftRoutes() {
  return new Hono<UserEnv>()
    .post("/groups/:id/drafts", postDraft)
    .get("/drafts/:id", getDraft)
    .patch("/drafts/:id", patchDraft);
}
