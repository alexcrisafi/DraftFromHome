// Lobby and start (M4-T1; design: Motore del draft > Avvio, API dell'app,
// Permessi e sicurezza; A-005, A-020, D-029, D-039, DEV-007). A missing draft
// and a draft of a group the caller is not a member of give the same 404.
import { assignSeats, buildPacks, cubeShortfall } from "@mtg-draft/engine";
import { Hono, type Context } from "hono";
import type { UserEnv } from "../auth/require-user";
import { runInBackground } from "../background";
import {
  findDraftForMember,
  foundCardIdxs,
  joinDraft,
  leaveDraft,
  listDraftPlayers,
  startDraftBatch,
  type Draft,
} from "../drafts/store";
import { draftConfig, toDraftView } from "../drafts/view";
import type { DraftEventsFactory } from "../notify/draft-notifier";

type UserContext = Context<UserEnv>;

// Random bytes of the draft seed, saved as lowercase hex.
export const SEED_BYTES = 16;

function notFound(c: UserContext): Response {
  return c.json({ error: "not_found" }, 404);
}

function draftStarted(c: UserContext): Response {
  return c.json({ error: "draft_started" }, 409);
}

function isStarted(draft: Pick<Draft, "status">): boolean {
  return draft.status === "running" || draft.status === "done";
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

// POST /drafts/:id/join. Only in the lobby; a repeat join answers 200.
async function postJoin(c: UserContext): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (isStarted(draft)) {
    return draftStarted(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  const userId = c.var.user.id;
  if (!(await joinDraft(c.env.DB, draft.id, userId, Date.now()))) {
    // Nothing written: already joined, full, or the status changed.
    const players = await listDraftPlayers(c.env.DB, draft.id);
    if (!players.some((player) => player.userId === userId)) {
      const now = await memberDraft(c);
      if (now === undefined) {
        return notFound(c);
      }
      if (isStarted(now)) {
        return draftStarted(c);
      }
      if (now.status !== "lobby") {
        return c.json({ error: "draft_not_open" }, 409);
      }
      return c.json({ error: "draft_full" }, 409);
    }
    return c.json({ players });
  }
  return playersResponse(c, draft.id);
}

// DELETE /drafts/:id/join. In setup and lobby; a repeat leave answers 200.
async function deleteJoin(c: UserContext): Promise<Response> {
  const draft = await memberDraft(c);
  if (draft === undefined) {
    return notFound(c);
  }
  if (isStarted(draft)) {
    return draftStarted(c);
  }
  await leaveDraft(c.env.DB, draft.id, c.var.user.id);
  const now = await memberDraft(c);
  if (now === undefined) {
    return notFound(c);
  }
  if (isStarted(now)) {
    // Started between the read and the delete: nothing was removed.
    return draftStarted(c);
  }
  return playersResponse(c, draft.id);
}

// POST /drafts/:id/start. Checks, in order: membership (404), admin (403),
// not started (409), lobby (409), imported cube and its size (409), joined
// players = players (409, A-005). Then seed and seats in one compare-and-swap
// batch (D-039), and the «draft iniziato» message in the background (step 5,
// D-044).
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
  if (isStarted(draft)) {
    return draftStarted(c);
  }
  if (draft.status !== "lobby") {
    return c.json({ error: "draft_not_open" }, 409);
  }
  if (draft.cubeSyncedAt === null) {
    return c.json({ error: "cube_not_imported" }, 409);
  }
  const config = draftConfig(draft);
  const cardIdxs = await foundCardIdxs(c.env.DB, draft.id);
  const shortfall = cubeShortfall(config, cardIdxs.length);
  if (shortfall.missing > 0) {
    return c.json({ error: "cube_too_small", ...shortfall }, 409);
  }
  const players = await listDraftPlayers(c.env.DB, draft.id);
  if (players.length !== draft.players) {
    return c.json(
      {
        error: "wrong_player_count",
        joined: players.length,
        players: draft.players,
      },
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
    if (now !== undefined && isStarted(now)) {
      return draftStarted(c);
    }
    return c.json({ error: "draft_changed" }, 409);
  }
  const running: Draft = {
    ...draft,
    status: "running",
    seed,
    startedAt,
    adminPlays,
  };
  runInBackground(c, "draft started notice", () =>
    events(c.env)(running, () => Promise.resolve([{ type: "DRAFT_STARTED" }])),
  );
  return c.json(toDraftView(running, cardIdxs.length));
}

// Routes under /api; the session check is done by the parent router.
export function lobbyRoutes(events: DraftEventsFactory) {
  return new Hono<UserEnv>()
    .get("/drafts/:id/players", getPlayers)
    .post("/drafts/:id/join", postJoin)
    .delete("/drafts/:id/join", deleteJoin)
    .post("/drafts/:id/start", (c) => postStart(c, events));
}
