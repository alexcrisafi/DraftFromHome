// Matches and standings (M7-T2, M7-T3; design: Mazzi, partite e classifica,
// API dell'app, Permessi e sicurezza; A-002, A-003, A-025, D-043).
//
// Draft routes: guardStartedDraft (404, 409 draft_not_started), then done
// (409 draft_not_done). Match routes, in order: membership (404, same answer
// for a missing match), player of the match or draft admin (403 forbidden),
// body (400 invalid_request). A player writes once, while the match is
// pending, else 409 already_reported with the saved match; the admin always
// can, with edited_by_admin_at. A playing admin on a pending match of their
// own writes as a player.
import { standings } from "@mtg-draft/engine";
import { isValidMatchResult } from "@mtg-draft/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { UserEnv } from "../auth/require-user";
import { guardStartedDraft } from "../drafts/guard";
import {
  listDraftPlayers,
  type Draft,
  type DraftPlayer,
} from "../drafts/store";
import { ensureMatches } from "../matches/schedule";
import {
  findMatchForMember,
  listMatches,
  matchView,
  notPlayedAsAdmin,
  notPlayedAsPlayer,
  reportAsAdmin,
  reportAsPlayer,
  roundsOf,
  sortedMatchViews,
  type Match,
  type PlayerWrite,
} from "../matches/store";
import { runInBackground } from "../background";
import type { Sleep } from "../discord/webhook-client";
import type { ExternalFetch } from "../externals";
import { notifyMatchResult } from "../notify/match-result-notice";
import { parseJsonBody } from "./json-body";

type UserContext = Context<UserEnv>;

type NoticeDeps = {
  externalFetchFor: (env: Env) => ExternalFetch;
  sleep?: Sleep | undefined;
};

const resultSchema = z
  .strictObject({
    gamesHome: z.int(),
    gamesAway: z.int(),
    gamesDraw: z.int(),
  })
  .refine(isValidMatchResult);

type DoneDraft =
  | { ok: true; draft: Draft; players: DraftPlayer[]; list: Match[] }
  | { ok: false; response: Response };

// The checks of the draft routes, then the matches, created if missing
// (drafts finished before M7).
async function doneDraftMatches(c: UserContext): Promise<DoneDraft> {
  const guarded = await guardStartedDraft(c, false);
  if (!guarded.ok) {
    return guarded;
  }
  const { draft, players } = guarded;
  if (draft.status !== "done") {
    return {
      ok: false,
      response: c.json({ error: "draft_not_done" }, 409),
    };
  }
  let list = await listMatches(c.env.DB, draft.id);
  if (list.length < roundsOf(players).size) {
    await ensureMatches(c.env.DB, draft, players);
    list = await listMatches(c.env.DB, draft.id);
  }
  return { ok: true, draft, players, list };
}

// GET /drafts/:id/matches
async function getMatches(c: UserContext): Promise<Response> {
  const done = await doneDraftMatches(c);
  if (!done.ok) {
    return done.response;
  }
  return c.json({
    matches: sortedMatchViews(done.list, roundsOf(done.players)),
  });
}

// GET /drafts/:id/standings
async function getStandings(c: UserContext): Promise<Response> {
  const done = await doneDraftMatches(c);
  if (!done.ok) {
    return done.response;
  }
  const seated = done.players.flatMap((p) =>
    p.seatNo === null ? [] : [{ userId: p.userId, seatNo: p.seatNo }],
  );
  return c.json({ standings: standings(seated, done.list) });
}

type MatchWrite = {
  asPlayer: (
    db: D1Database,
    matchId: string,
    userId: string,
    now: number,
  ) => Promise<PlayerWrite>;
  asAdmin: (db: D1Database, matchId: string, now: number) => Promise<Match>;
};

// The checks and the write of the match routes. `write` is called after the
// 404 and 403 checks; it returns a Response for a bad body.
function matchRoute(
  notice: NoticeDeps,
  write: (c: UserContext) => Promise<MatchWrite | Response>,
) {
  return async (c: UserContext): Promise<Response> => {
    const userId = c.var.user.id;
    const found = await findMatchForMember(
      c.env.DB,
      c.req.param("id") ?? "",
      userId,
    );
    if (found === undefined) {
      return c.json({ error: "not_found" }, 404);
    }
    const { match, draft } = found;
    const isPlayer = match.homeUserId === userId || match.awayUserId === userId;
    const isAdmin = draft.adminUserId === userId;
    if (!isPlayer && !isAdmin) {
      return c.json({ error: "forbidden" }, 403);
    }
    const ops = await write(c);
    if (ops instanceof Response) {
      return ops;
    }
    const rounds = roundsOf(await listDraftPlayers(c.env.DB, draft.id));
    const now = Date.now();
    // One notice per successful save, after the write (M10-T35, D-093).
    const notify = (): void => {
      runInBackground(c, "match result notice", () =>
        notifyMatchResult(
          c.env,
          { fetch: notice.externalFetchFor(c.env), sleep: notice.sleep },
          {
            draft,
            matchId: match.id,
            kind: match.status === "pending" ? "reported" : "corrected",
            wasPending: match.status === "pending",
          },
        ),
      );
    };
    if (isPlayer) {
      const outcome = await ops.asPlayer(c.env.DB, match.id, userId, now);
      if (outcome.ok) {
        notify();
        return c.json({ match: matchView(outcome.match, rounds) });
      }
      if (!isAdmin) {
        return c.json(
          {
            error: "already_reported",
            match: matchView(outcome.match, rounds),
          },
          409,
        );
      }
    }
    const saved = await ops.asAdmin(c.env.DB, match.id, now);
    notify();
    return c.json({ match: matchView(saved, rounds) });
  };
}

// POST /matches/:id/result
const postResult = (notice: NoticeDeps) =>
  matchRoute(notice, async (c) => {
    const body = await parseJsonBody(c, resultSchema);
    if (!body.ok) {
      return body.response;
    }
    const result = body.data;
    return {
      asPlayer: (db, matchId, userId, now) =>
        reportAsPlayer(db, matchId, userId, result, now),
      asAdmin: (db, matchId, now) => reportAsAdmin(db, matchId, result, now),
    };
  });

// POST /matches/:id/not-played: no body.
const postNotPlayed = (notice: NoticeDeps) =>
  matchRoute(notice, () =>
    Promise.resolve({ asPlayer: notPlayedAsPlayer, asAdmin: notPlayedAsAdmin }),
  );

// Routes under /api; the session check is done by the parent router.
export function matchRoutes(
  externalFetchFor: (env: Env) => ExternalFetch,
  sleep?: Sleep,
) {
  const notice: NoticeDeps = { externalFetchFor, sleep };
  return new Hono<UserEnv>()
    .get("/drafts/:id/matches", getMatches)
    .get("/drafts/:id/standings", getStandings)
    .post("/matches/:id/result", postResult(notice))
    .post("/matches/:id/not-played", postNotPlayed(notice));
}
