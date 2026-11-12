// Lobby and start (M4-T1, M10-T6, M10-T38; design: Motore del draft > Avvio, API
// dell'app, Permessi e sicurezza; A-020, A-046, D-029, D-039, D-050, DEV-007,
// DEV-013). A missing draft and a draft of a group the caller is not a member
// of give the same 404.
import { assignSeats, buildPacks, cubeShortfall } from "@mtg-draft/engine";
import { PLAYER_LIMITS } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { runInBackground } from "../background";
import type { Sleep } from "../discord/webhook-client";
import {
  findDraftForMember,
  findGroupName,
  foundCardIdxs,
  joinDraft,
  leaveDraft,
  listDraftPlayers,
  startDraftBatch,
  type Draft,
} from "../drafts/store";
import { configFor, isStartedDraft, toDraftView } from "../drafts/view";
import type { ExternalFetch } from "../externals";
import { isGroupMember } from "../groups/store";
import type { DraftEventsFactory } from "../notify/draft-notifier";
import { notifyPlayerJoined } from "../notify/player-joined-notice";
import { invalidRequest, parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

// What the join messages need (M10-T38).
export type JoinNotice = {
  externalFetchFor: (env: Env) => ExternalFetch;
  sleep?: Sleep | undefined;
};

// Strict body of POST /drafts/:id/players.
const addPlayerSchema = z.strictObject({ userId: z.string().min(1) });

// Random bytes of the draft seed, saved as lowercase hex.
export const SEED_BYTES = 16;

function notFound(c: UserContext): Response {
  return c.json({ error: "not_found" }, 404);
}

function draftStarted(c: UserContext): Response {
  return c.json({ error: "draft_started" }, 409);
}

function newSeed(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SEED_BYTES));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function memberDraft(c: UserContext): Promise<Draft | undefined> {
  return findDraftForMember(c.env.DB, c.req.param("id") ?? "", c.var.user.id);
}

async function playersResponse(
  c: UserContext,
  draftId: string,
): Promise<Response> {
  return c.json({ players: await listDraftPlayers(c.env.DB, draftId) });
}

// GET /drafts/:id/players (DEV-007)
async function getPlayers(c: UserContext): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  return playersResponse(c, draft.id);
}

// Adds `userId` to the lobby draft `draft` (already checked as lobby): 200
// with the list, 409 draft_full, or the answer of a changed draft. The
// message goes out only when a row was really written (A-081).
async function addPlayer(
  c: UserContext,
  notice: JoinNotice,
  draft: Draft,
  userId: string,
  by: "self" | "admin",
): Promise<Response> {
  if (!(await joinDraft(c.env.DB, draft.id, userId, Date.now()))) {
    // Nothing written: already joined, full, or the status changed.
    const players = await listDraftPlayers(c.env.DB, draft.id);
    if (!players.some((player) => player.userId === userId)) {
      const now = await memberDraft(c);
      if (now === undefined) {
        return notFound(c);
      }
      if (isStartedDraft(now)) {
        return draftStarted(c);
      }
      if (now.status !== "lobby") {
        return c.json({ error: "draft_not_open" }, 409);
      }
      return c.json({ error: "draft_full" }, 409);
    }
    return c.json({ players });
  }
  runInBackground(c, "player joined notice", () =>
    notifyPlayerJoined(
      c.env,
      { fetch: notice.externalFetchFor(c.env), sleep: notice.sleep },
      draft,
      userId,
      by,
    ),
  );
  return playersResponse(c, draft.id);
}

// POST /drafts/:id/join. Only in the lobby, with at most PLAYER_LIMITS.max
// joined (A-046); a repeat join answers 200.
async function postJoin(c: UserContext, notice: JoinNotice): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (isStartedDraft(draft)) {
    return draftStarted(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  return addPlayer(c, notice, draft, c.var.user.id, "self");
}

// POST /drafts/:id/players (M10-T38, D-096). Checks, in order: membership
// (404), admin (403), body (400), not started (409), lobby (409), `userId` a
// member of the playgroup (400). Then as POST /join.
async function postPlayers(
  c: UserContext,
  notice: JoinNotice,
): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (draft.adminUserId !== c.var.user.id) {
    return c.json({ error: "forbidden" }, 403);
  }
  const body = await parseJsonBody(c, addPlayerSchema);
  if (!body.ok) {
    return body.response;
  }
  if (isStartedDraft(draft)) {
    return draftStarted(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  const { userId } = body.data;
  if (!(await isGroupMember(c.env.DB, draft.groupId, userId))) {
    return invalidRequest(c);
  }
  return addPlayer(c, notice, draft, userId, "admin");
}

// Removes `userId` from the draft: in setup and lobby; a repeat removal
// answers 200.
async function removePlayer(
  c: UserContext,
  draft: Draft,
  userId: string,
): Promise<Response> {
  if (isStartedDraft(draft)) {
    return draftStarted(c);
  }
  await leaveDraft(c.env.DB, draft.id, userId);
  const now = await memberDraft(c);
  if (now === undefined) {
    return notFound(c);
  }
  if (isStartedDraft(now)) {
    // Started between the read and the delete: nothing was removed.
    return draftStarted(c);
  }
  return playersResponse(c, draft.id);
}

// DELETE /drafts/:id/join.
async function deleteJoin(c: UserContext): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  return removePlayer(c, draft, c.var.user.id);
}

// DELETE /drafts/:id/players/:userId (M10-T38, D-096): the admin removes a
// player. No message (A-081).
async function deletePlayer(c: UserContext): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (draft.adminUserId !== c.var.user.id) {
    return c.json({ error: "forbidden" }, 403);
  }
  return removePlayer(c, draft, c.req.param("userId") ?? "");
}

// POST /drafts/:id/start. Checks, in order: membership (404), admin (403),
// not started (409), lobby (409), imported cube (409), joined members within
// PLAYER_LIMITS (409), found cards for the joined members (409) (D-050,
// DEV-013). Then seed and seats in one compare-and-swap batch that also sets
// drafts.players to the joined count (D-039), and the «draft iniziato»
// message in the background (step 5, D-044).
async function postStart(
  c: UserContext,
  events: DraftEventsFactory,
): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (draft.adminUserId !== c.var.user.id) {
    return c.json({ error: "forbidden" }, 403);
  }
  if (isStartedDraft(draft)) {
    return draftStarted(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  if (draft.cubeSyncedAt === null) {
    return c.json({ error: "cube_not_imported" }, 409);
  }
  const players = await listDraftPlayers(c.env.DB, draft.id);
  const joined = players.length;
  if (joined < PLAYER_LIMITS.min || joined > PLAYER_LIMITS.max) {
    return c.json(
      {
        error: "wrong_player_count",
        joined,
        min: PLAYER_LIMITS.min,
        max: PLAYER_LIMITS.max,
      },
      409,
    );
  }
  const config = configFor(draft, joined);
  const cardIdxs = await foundCardIdxs(c.env.DB, draft.id);
  const shortfall = cubeShortfall(config, cardIdxs.length);
  if (shortfall.missing > 0) {
    return c.json(
      { error: "cube_too_small", players: joined, ...shortfall },
      409,
    );
  }

  const seed = newSeed();
  const userIds = players.map((player) => player.userId);
  const seats = assignSeats(userIds, seed);
  // The packs are never saved; building them here checks that the engine
  // accepts this cube and config before the draft is locked.
  const packs = buildPacks(config, cardIdxs, seed);
  if (!seats.ok || !packs.ok) {
    throw new Error("engine rejected a checked start");
  }
  // A-020: the admin plays exactly when they joined.
  const adminPlays = userIds.includes(draft.adminUserId) ? 1 : 0;
  const startedAt = Date.now();
  const started = await startDraftBatch(c.env.DB, draft, {
    seed,
    startedAt,
    adminPlays,
    seats: seats.value,
  });
  if (!started) {
    const now = await memberDraft(c);
    if (now !== undefined && isStartedDraft(now)) {
      return draftStarted(c);
    }
    return c.json({ error: "draft_changed" }, 409);
  }
  const running: Draft = {
    ...draft,
    players: joined,
    status: "running",
    seed,
    startedAt,
    adminPlays,
  };
  runInBackground(c, "draft started notice", () =>
    events(c.env)(running, () => Promise.resolve([{ type: "DRAFT_STARTED" }])),
  );
  const groupName = await findGroupName(c.env.DB, running.groupId);
  return c.json(toDraftView(running, cardIdxs.length, joined, groupName));
}

// Routes under /api; the session check is done by the parent router.
export function lobbyRoutes(
  events: DraftEventsFactory,
  externalFetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
) {
  const notice: JoinNotice = { externalFetchFor, sleep };
  return new Hono<UserEnv>()
    .get("/drafts/:id/players", getPlayers)
    .post("/drafts/:id/players", (c) => postPlayers(c, notice))
    .delete("/drafts/:id/players/:userId", deletePlayer)
    .post("/drafts/:id/join", (c) => postJoin(c, notice))
    .delete("/drafts/:id/join", deleteJoin)
    .post("/drafts/:id/start", (c) => postStart(c, events));
}
