// Draft creation and configuration (M3-T2, M10-T6, M10-T8; design: API
// dell'app, Permessi e sicurezza; A-009, A-010, A-019, A-047, A-049, D-023,
// D-036, D-050, D-058, DEV-005, DEV-013). A missing draft and a draft of a group the caller is not
// a member of give the same 404.
import { cubeShortfall, validateConfig } from "@mtg-draft/engine";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_CONFIG_LIMITS,
  MAX_DRAFT_NAME_LENGTH,
  normalizeDraftName,
  PLAYER_LIMITS,
} from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { runInBackground } from "../background";
import type { Sleep } from "../discord/webhook-client";
import {
  countDraftPlayers,
  countFoundCards,
  findDraftForMember,
  findGroupName,
  insertDraft,
  updateDraftBeforeStart,
  type Draft,
  type DraftPatch,
} from "../drafts/store";
import { deleteDraftBatch } from "../drafts/delete-store";
import { configFor, isStartedDraft, toDraftView } from "../drafts/view";
import type { ExternalFetch } from "../externals";
import { findMemberGroup } from "../groups/store";
import { notifyDraftDeleted } from "../notify/draft-deleted-notice";
import { notifyRegistrationsOpen } from "../notify/registrations-notice";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

// What the «iscrizioni aperte» message needs (D-031, M5-T4).
type NoticeDeps = {
  externalFetchFor: (env: Env) => ExternalFetch;
  sleep?: Sleep | undefined;
};

function limitedInt(limits: { min: number; max: number }) {
  return z.int().min(limits.min).max(limits.max);
}

// DEV-013: drafts.players of a draft that has not started. It is never read:
// the players are the joined members (D-050), written at the start.
export const PLACEHOLDER_PLAYERS = PLAYER_LIMITS.min;

// Strict: unknown keys are 400, `players` too (D-050). The only status change
// is to "lobby" (A-010).
export const draftPatchSchema = z.strictObject({
  packsPerPlayer: limitedInt(DRAFT_CONFIG_LIMITS.packsPerPlayer).optional(),
  packSize: limitedInt(DRAFT_CONFIG_LIMITS.packSize).optional(),
  picksPerPass: limitedInt(DRAFT_CONFIG_LIMITS.picksPerPass).optional(),
  adminPlays: z.boolean().optional(),
  // M10-T14: trimmed and collapsed; blank or null removes the name.
  name: z
    .string()
    .nullable()
    .transform((raw) => (raw === null ? null : normalizeDraftName(raw)))
    .pipe(z.string().max(MAX_DRAFT_NAME_LENGTH).nullable())
    .optional(),
  status: z.literal("lobby").optional(),
});

function notFound(c: UserContext): Response {
  return c.json({ error: "not_found" }, 404);
}

function draftStarted(c: UserContext): Response {
  return c.json({ error: "draft_started" }, 409);
}

// The joined members, counted only before the start (DEV-013): after it the
// view reads drafts.players.
async function joinedBeforeStart(
  c: UserContext,
  draft: Draft,
): Promise<number> {
  return isStartedDraft(draft) ? 0 : countDraftPlayers(c.env.DB, draft.id);
}

async function draftResponse(
  c: UserContext,
  draft: Draft,
  status: 200 | 201 = 200,
): Promise<Response> {
  const [found, joined, groupName] = await Promise.all([
    countFoundCards(c.env.DB, draft.id),
    joinedBeforeStart(c, draft),
    findGroupName(c.env.DB, draft.groupId),
  ]);
  return c.json(toDraftView(draft, found, joined, groupName), status);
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
    name: null,
    cubeSyncedAt: null,
    players: PLACEHOLDER_PLAYERS,
    packsPerPlayer: DEFAULT_DRAFT_SETTINGS.packsPerPlayer,
    packSize: DEFAULT_DRAFT_SETTINGS.packSize,
    picksPerPass: DEFAULT_DRAFT_SETTINGS.picksPerPass,
    seed: null,
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    matchReminderOn: null,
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
// status "lobby" the imported cube and its size for PLAYER_LIMITS.min
// players (409, A-047). Nothing is saved on any error. Only the request
// whose update moves the draft from `setup` to `lobby` sends the «iscrizioni
// aperte» message, in the background (D-058, A-049).
async function patchDraft(
  c: UserContext,
  notice: NoticeDeps,
): Promise<Response> {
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
  if (isStartedDraft(draft)) {
    return draftStarted(c);
  }
  const body = await parseJsonBody(c, draftPatchSchema);
  if (!body.ok) {
    return body.response;
  }
  const { adminPlays, status, name, ...configPatch } = body.data;
  // The pack rules do not depend on the players: they are checked for the
  // smallest table (D-050).
  const config = {
    ...configFor(draft, PLAYER_LIMITS.min),
    ...configPatch,
  };
  const valid = validateConfig(config);
  if (!valid.ok) {
    return c.json({ error: "invalid_request", code: valid.error.code }, 400);
  }

  const [found, joined, groupName] = await Promise.all([
    countFoundCards(c.env.DB, draft.id),
    countDraftPlayers(c.env.DB, draft.id),
    findGroupName(c.env.DB, draft.groupId),
  ]);
  if (status === "lobby") {
    if (draft.cubeSyncedAt === null) {
      return c.json({ error: "cube_not_imported" }, 409);
    }
    const shortfall = cubeShortfall(config, found);
    if (shortfall.missing > 0) {
      return c.json(
        { error: "cube_too_small", players: config.players, ...shortfall },
        409,
      );
    }
  }

  const patch: DraftPatch = { ...configPatch };
  if (adminPlays !== undefined) {
    patch.adminPlays = adminPlays ? 1 : 0;
  }
  if (name !== undefined) {
    patch.name = name;
  }
  if (status !== undefined) {
    patch.status = status;
  }
  if (Object.keys(patch).length === 0) {
    return c.json(toDraftView(draft, found, joined, groupName));
  }
  const opening = status === "lobby" && draft.status === "setup";
  // Compare-and-swap on `setup`: of two parallel openings only one moves the
  // draft (A-049).
  const opened = opening
    ? await updateDraftBeforeStart(c.env.DB, draft.id, patch, ["setup"])
    : undefined;
  // Not an opening, or another request opened first: a plain update, which
  // answers like a repeat.
  const updated =
    opened ?? (await updateDraftBeforeStart(c.env.DB, draft.id, patch));
  if (updated === undefined) {
    // Started between the read and the update.
    return draftStarted(c);
  }
  if (opened !== undefined) {
    runInBackground(c, "registrations open notice", () =>
      notifyRegistrationsOpen(
        c.env,
        { fetch: notice.externalFetchFor(c.env), sleep: notice.sleep },
        opened,
      ),
    );
  }
  return c.json(toDraftView(updated, found, joined, groupName));
}

// DELETE /drafts/:id (M10-T20, D-077, DEV-019). Checks, in order: membership
// (404), admin (403). Any status; no body. A parallel delete that won gives
// 404 and no message. The message goes out in the background.
async function deleteDraft(
  c: UserContext,
  notice: NoticeDeps,
): Promise<Response> {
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
  const outcome = await deleteDraftBatch(c.env.DB, draft.id, draft.adminUserId);
  if (!outcome.deleted) {
    return notFound(c);
  }
  runInBackground(c, "draft deleted notice", () =>
    notifyDraftDeleted(
      c.env,
      { fetch: notice.externalFetchFor(c.env), sleep: notice.sleep },
      draft,
      outcome.timeZones,
    ),
  );
  return c.body(null, 204);
}

// Routes under /api; the session check is done by the parent router.
export function draftRoutes(
  externalFetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
) {
  const notice: NoticeDeps = { externalFetchFor, sleep };
  return new Hono<UserEnv>()
    .post("/groups/:id/drafts", postDraft)
    .get("/drafts/:id", getDraft)
    .patch("/drafts/:id", (c) => patchDraft(c, notice))
    .delete("/drafts/:id", (c) => deleteDraft(c, notice));
}
