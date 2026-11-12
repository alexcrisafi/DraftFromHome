// Typed client of the Worker API (design: API dell'app; D-035, DEV-004,
// DEV-005, DEV-006). Every call is same-origin and sends the session cookie.
import type { Basics, CompactCard, MatchResult } from "@mtg-draft/shared";

export type User = {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  timezone: string;
};

export type GroupListItem = { id: string; name: string; ownerUserId: string };

export type Member = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
};

export type DraftStatus = "setup" | "lobby" | "running" | "done";

export type DraftSummary = {
  id: string;
  status: DraftStatus;
  cubeName: string | null;
  // M10-T14: the name given by the admin; the title is draftTitle().
  name: string | null;
  adminUserId: string;
  createdAt: number;
};

export type GroupView = {
  id: string;
  name: string;
  ownerUserId: string;
  members: Member[];
  channel: GroupChannel;
  drafts: DraftSummary[];
};

// The group's channel (M10-T5-AC5). The Discord ids are null when the
// channel is not linked or Discord gave none; optional so that a missing
// field is read as null too.
export type GroupChannel = {
  linked: boolean;
  status: "ok" | "invalid" | null;
  guildId?: string | null;
  channelId?: string | null;
};

export type Invite = { token: string; url: string; expiresAt: number };

// Same limit as the Worker (D-035).
export const MAX_GROUP_NAME_LENGTH = 60;

// The configurable fields of a draft (A-009 as changed by D-050).
export type PackConfig = {
  packsPerPlayer: number;
  packSize: number;
  picksPerPass: number;
};

// D-050: players is null until the start, then the seat count.
export type DraftConfig = PackConfig & { players: number | null };

// The config of a started draft: players is the seat count.
export type StartedDraftConfig = PackConfig & { players: number };

// GET and PATCH /api/drafts/:id (DEV-005).
export type DraftView = {
  id: string;
  groupId: string;
  // For the back link «← <playgroup>» (DEV-017).
  groupName: string;
  adminUserId: string;
  adminPlays: boolean;
  name: string | null;
  status: DraftStatus;
  config: DraftConfig;
  cube: {
    cubecobraId: string | null;
    name: string | null;
    syncedAt: number | null;
    // Found cards only (D-036).
    cardCount: number;
  };
  // D-050: for max(joined, 2) players before the start, the seat count after.
  cubeCheck: {
    players: number;
    required: number;
    available: number;
    missing: number;
    enough: boolean;
  };
  // D-050: for how many players the found cards are enough, 0..8.
  maxPlayers: number;
  createdAt: number;
};

export type DraftPatch = Partial<PackConfig> & {
  status?: "lobby";
  // Blank or null removes the name (M10-T14).
  name?: string | null;
};

export type NotFoundCard = {
  cardIdx: number;
  scryfallId: string;
  name: string;
};

// POST /api/drafts/:id/import (D-037). `notFound` is for this call only.
export type ImportResponse = {
  status: "pending" | "done";
  batchesLeft: number;
  foundCards: number;
  notFound: NotFoundCard[];
};

export type ImportStart = {
  cubecobraId: string;
  cubeName: string;
  cards: CompactCard[];
};

// A non-2xx answer. `code` is the `error` field of the JSON body (D-035),
// `details` the whole body (for example `missing` of cube_too_small).
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    status: number,
    code: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(`API error ${status}: ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isApiError(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}

async function apiError(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => undefined);
  if (typeof body !== "object" || body === null) {
    return new ApiError(res.status, "unknown");
  }
  const details = body as Record<string, unknown>;
  const code = typeof details.error === "string" ? details.error : "unknown";
  return new ApiError(res.status, code, details);
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin" };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  if (signal !== undefined) {
    init.signal = signal;
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    throw await apiError(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

function segment(value: string): string {
  return encodeURIComponent(value);
}

// The user of the session, or null without a valid session.
export async function getMe(): Promise<User | null> {
  try {
    return await request<User>("GET", "/api/me");
  } catch (error) {
    if (isApiError(error, 401)) {
      return null;
    }
    throw error;
  }
}

export function putTimeZone(timezone: string): Promise<User> {
  return request<User>("PUT", "/api/me", { timezone });
}

export function listGroups(): Promise<GroupListItem[]> {
  return request<GroupListItem[]>("GET", "/api/groups");
}

// ---- The user's drafts for the home (M10-T1, D-052, DEV-011) ----------------

// Same shape as HomeDraft of the worker (drafts/home-store.ts).
export type MyDraftState =
  | { kind: "pick"; packs: number }
  | {
      kind: "waiting";
      // The holder of the nearest pack that will reach the user (A-039).
      from: { username: string; displayName: string | null } | null;
    }
  | { kind: "lobby" }
  | {
      kind: "matches";
      pending: number;
      opponent: { username: string; displayName: string | null } | null;
    }
  | { kind: "deck" };

export type MyDraft = {
  id: string;
  groupId: string;
  groupName: string;
  cubeName: string | null;
  name: string | null;
  status: "lobby" | "running" | "done";
  state: MyDraftState;
};

// Order: pick, waiting, lobby, deck (A-038).
export function listMyDrafts(): Promise<MyDraft[]> {
  return request<MyDraft[]>("GET", "/api/me/drafts");
}

export function createGroup(name: string): Promise<GroupView> {
  return request<GroupView>("POST", "/api/groups", { name });
}

export function renameGroup(groupId: string, name: string): Promise<GroupView> {
  return request<GroupView>("PATCH", `/api/groups/${segment(groupId)}`, {
    name,
  });
}

export function getGroup(groupId: string): Promise<GroupView> {
  return request<GroupView>("GET", `/api/groups/${segment(groupId)}`);
}

export function createInvite(groupId: string): Promise<Invite> {
  return request<Invite>("POST", `/api/groups/${segment(groupId)}/invites`);
}

// Start of the channel link with OAuth2 (M2-T4, D-044): a full-page
// navigation, the Worker redirects to Discord and back to the group.
export function webhookLinkUrl(groupId: string): string {
  return `/auth/discord/webhook?group=${encodeURIComponent(groupId)}`;
}

// Plan B of the channel link: a pasted webhook URL (M2-T4, D-044). Errors:
// 400 invalid_request | invalid_webhook, 502 discord_error, 500
// webhook_not_configured.
export function putGroupWebhook(
  groupId: string,
  url: string,
): Promise<GroupView> {
  return request<GroupView>("PUT", `/api/groups/${segment(groupId)}/webhook`, {
    url,
  });
}

export function createDraftInvite(draftId: string): Promise<Invite> {
  return request<Invite>("POST", `/api/drafts/${segment(draftId)}/invites`);
}

export type InviteInfo = {
  groupId: string;
  draftId: string | null;
  member: boolean;
};

export function getInvite(token: string): Promise<InviteInfo> {
  return request<InviteInfo>("GET", `/api/invites/${segment(token)}`);
}

export type JoinResult = { groupId: string; draftId: string | null };

export function joinInvite(token: string): Promise<JoinResult> {
  return request<JoinResult>("POST", `/api/invites/${segment(token)}/join`);
}

export function logout(): Promise<void> {
  return request<void>("POST", "/auth/logout");
}

export function createDraft(groupId: string): Promise<DraftView> {
  return request<DraftView>("POST", `/api/groups/${segment(groupId)}/drafts`);
}

export function getDraft(draftId: string): Promise<DraftView> {
  return request<DraftView>("GET", `/api/drafts/${segment(draftId)}`);
}

export function patchDraft(
  draftId: string,
  patch: DraftPatch,
): Promise<DraftView> {
  return request<DraftView>("PATCH", `/api/drafts/${segment(draftId)}`, patch);
}

// First import call: replaces the cube copy of the draft.
export function importCubeStart(
  draftId: string,
  cube: ImportStart,
  signal?: AbortSignal,
): Promise<ImportResponse> {
  return request<ImportResponse>(
    "POST",
    `/api/drafts/${segment(draftId)}/import`,
    cube,
    signal,
  );
}

// Next import call: completes one batch of cards.
export function importCubeNext(
  draftId: string,
  signal?: AbortSignal,
): Promise<ImportResponse> {
  return request<ImportResponse>(
    "POST",
    `/api/drafts/${segment(draftId)}/import`,
    {},
    signal,
  );
}

// A joined player of a draft (GET /api/drafts/:id/players, DEV-007). The
// seat is null until the start.
export type DraftPlayer = {
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  seatNo: number | null;
  joinedAt: number;
};

type PlayersResponse = { players: DraftPlayer[] };

async function playersOf(response: Promise<PlayersResponse>) {
  return (await response).players;
}

export function getPlayers(draftId: string): Promise<DraftPlayer[]> {
  return playersOf(
    request<PlayersResponse>("GET", `/api/drafts/${segment(draftId)}/players`),
  );
}

// POST /join: the list after the join (a repeat join answers 200).
export function joinDraft(draftId: string): Promise<DraftPlayer[]> {
  return playersOf(
    request<PlayersResponse>("POST", `/api/drafts/${segment(draftId)}/join`),
  );
}

// DELETE /join: the list after the leave.
export function leaveDraft(draftId: string): Promise<DraftPlayer[]> {
  return playersOf(
    request<PlayersResponse>("DELETE", `/api/drafts/${segment(draftId)}/join`),
  );
}

// Admin only (M10-T38): adds a member of the playgroup; the list after.
export function addDraftPlayer(
  draftId: string,
  userId: string,
): Promise<DraftPlayer[]> {
  return playersOf(
    request<PlayersResponse>(
      "POST",
      `/api/drafts/${segment(draftId)}/players`,
      { userId },
    ),
  );
}

// Admin only (M10-T38): removes a player; the list after.
export function removeDraftPlayer(
  draftId: string,
  userId: string,
): Promise<DraftPlayer[]> {
  return playersOf(
    request<PlayersResponse>(
      "DELETE",
      `/api/drafts/${segment(draftId)}/players/${segment(userId)}`,
    ),
  );
}

// Admin only (D-077). 204 when deleted, 404 when already gone.
export function deleteDraft(draftId: string): Promise<void> {
  return request<void>("DELETE", `/api/drafts/${segment(draftId)}`);
}

// Admin only. The view of the started draft.
export function startDraft(draftId: string): Promise<DraftView> {
  return request<DraftView>("POST", `/api/drafts/${segment(draftId)}/start`);
}

// --- M4-T3 table ---

// Passing direction: 1 to seat + 1 (odd rounds), −1 to seat − 1 (even).
export type PassDirection = 1 | -1;

// One seat of GET /table: counts and times, never cards (D-033).
export type TableSeat = {
  seatNo: number;
  queueLength: number;
  cardsTaken: number;
  lit: boolean;
  // Arrival of the head pack (server time, ms), null when unlit.
  headArrivedAt: number | null;
  // Deadline of the open head pack (server time, ms), null without one
  // (M10-T9-AC28).
  deadline: number | null;
  // Total time of that pack's timer (M10-T26-AC3), null without a timer.
  durationMs: number | null;
};

// The info bar of the caller's seat (A-011, A-017).
export type InfoBarView = {
  round: number;
  totalRounds: number;
  // Decisions, not cards (A-011).
  pick: number;
  totalPicks: number;
  direction: PassDirection;
  cardsTaken: number;
  cardsInHand: number;
  // Head pack included (A-017).
  packsInQueue: number;
};

// GET /api/drafts/:id/table (D-040). `me` is null for a member who does not
// play; `now` is the server time, for the waits (D-041).
export type TableResponse = {
  status: "running" | "done";
  round: number;
  totalRounds: number;
  direction: PassDirection;
  seats: TableSeat[];
  me: { seatNo: number; info: InfoBarView } | null;
  now: number;
};

export function getTable(draftId: string): Promise<TableResponse> {
  return request<TableResponse>("GET", `/api/drafts/${segment(draftId)}/table`);
}

// --- end M4-T3 table ---

// --- M4-T4 pick ---

// A card of the pack in hand (D-040). The image URLs come from the catalog
// (D-024, D-025); null when the catalog has none.
export type PackCard = {
  cardIdx: number;
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  cmc: number | null;
  colors: string[];
  imageUrl: string | null;
  backImageUrl: string | null;
};

// GET /api/drafts/:id/pack and POST /api/drafts/:id/picks (D-040). `pickNo`
// counts decisions (A-011).
export type PackResponse =
  // `queued`: only on a peek answer (D-076), the packs waiting in the queue.
  | { pack: null; picked?: undefined; queued?: number }
  // An expired pack was autopicked by GET /pack: answers like a pick.
  | PickedResponse
  | {
      seatPickNo: number;
      pack: {
        round: number;
        pickNo: number;
        picksPerPass: number;
        cards: PackCard[];
      };
      // The timer of the open pack, server clock (M10-T9, D-059).
      openedAt: number;
      deadline: number;
      // Total time of this pack: deadline - openedAt (M10-T26-AC3).
      durationMs: number;
      now: number;
    };

// What POST /picks answers: no cards, the next pack opens with GET /pack.
export type PickedResponse = {
  pack: null;
  picked: { seatPickNo: number; autopicked: boolean };
  queued: number;
};

export type AutopickInput = { seatPickNo: number };

export function postAutopick(
  draftId: string,
  input: AutopickInput,
): Promise<PickedResponse> {
  return request<PickedResponse>(
    "POST",
    `/api/drafts/${segment(draftId)}/autopick`,
    input,
  );
}

export type PickInput = { seatPickNo: number; cardIdxs: number[] };

export function getPack(draftId: string): Promise<PackResponse> {
  return request<PackResponse>("GET", `/api/drafts/${segment(draftId)}/pack`);
}

// GET /pack?peek=1 (D-076): reads without opening a pack or autopicking.
export function peekPack(draftId: string): Promise<PackResponse> {
  return request<PackResponse>(
    "GET",
    `/api/drafts/${segment(draftId)}/pack?peek=1`,
  );
}

export function postPick(
  draftId: string,
  pick: PickInput,
): Promise<PickedResponse> {
  return request<PickedResponse>(
    "POST",
    `/api/drafts/${segment(draftId)}/picks`,
    pick,
  );
}

// --- end M4-T4 pick ---

// --- M6-T4 end of the draft ---

// A card of a pool: the same view as a card of the pack (D-042).
export type PoolCard = PackCard;

// GET /api/drafts/:id/pool: the caller's pool, in pick order.
export async function getPool(draftId: string): Promise<PoolCard[]> {
  const body = await request<{ cards: PoolCard[] }>(
    "GET",
    `/api/drafts/${segment(draftId)}/pool`,
  );
  return body.cards;
}

// One seat of GET /api/drafts/:id/pools (admin), cards in pick order.
export type PlayerPool = {
  userId: string;
  username: string;
  displayName: string | null;
  seatNo: number;
  cards: PoolCard[];
};

// Players in seat order.
export async function getPools(draftId: string): Promise<PlayerPool[]> {
  const body = await request<{ players: PlayerPool[] }>(
    "GET",
    `/api/drafts/${segment(draftId)}/pools`,
  );
  return body.players;
}

// The saved deck (DEV-008): the side is the rest of the pool (D-042).
export type SavedDeck = {
  main: number[];
  side: number[];
  basics: Basics;
  updatedAt: number;
};

export type DeckInput = { main: number[]; basics: Basics };

// GET /api/drafts/:id/deck: null before the first save.
export async function getDeck(draftId: string): Promise<SavedDeck | null> {
  const body = await request<{ deck: SavedDeck | null }>(
    "GET",
    `/api/drafts/${segment(draftId)}/deck`,
  );
  return body.deck;
}

export async function putDeck(
  draftId: string,
  deck: DeckInput,
): Promise<SavedDeck> {
  const body = await request<{ deck: SavedDeck }>(
    "PUT",
    `/api/drafts/${segment(draftId)}/deck`,
    deck,
  );
  return body.deck;
}

// --- end M6-T4 end of the draft ---

// --- M7-T4 matches and standings ---

export type MatchStatus = "pending" | "reported" | "not_played";

// A match of GET /api/drafts/:id/matches (D-043). The games are null until
// a result; `round` is computed at read time.
export type MatchView = {
  id: string;
  round: number;
  homeUserId: string;
  awayUserId: string;
  status: MatchStatus;
  gamesHome: number | null;
  gamesAway: number | null;
  gamesDraw: number | null;
  reportedBy: string | null;
  reportedAt: number | null;
  editedByAdminAt: number | null;
};

// A row of GET /api/drafts/:id/standings, in rank order (A-003, A-025).
export type StandingRow = {
  rank: number;
  userId: string;
  seatNo: number;
  points: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  gamesPlayed: number;
  // gamesWon ÷ gamesPlayed, null with no games.
  gameWinRate: number | null;
};

export async function getMatches(draftId: string): Promise<MatchView[]> {
  const body = await request<{ matches: MatchView[] }>(
    "GET",
    `/api/drafts/${segment(draftId)}/matches`,
  );
  return body.matches;
}

export async function getStandings(draftId: string): Promise<StandingRow[]> {
  const body = await request<{ standings: StandingRow[] }>(
    "GET",
    `/api/drafts/${segment(draftId)}/standings`,
  );
  return body.standings;
}

// A player writes once (409 already_reported with the saved match in
// `details.match`); the admin always can.
export async function postResult(
  matchId: string,
  result: MatchResult,
): Promise<MatchView> {
  const body = await request<{ match: MatchView }>(
    "POST",
    `/api/matches/${segment(matchId)}/result`,
    result,
  );
  return body.match;
}

export async function postNotPlayed(matchId: string): Promise<MatchView> {
  const body = await request<{ match: MatchView }>(
    "POST",
    `/api/matches/${segment(matchId)}/not-played`,
  );
  return body.match;
}

// --- end M7-T4 matches and standings ---

// --- M8-T3 replay ---

// A seated player of GET /api/drafts/:id/replay, in seat order.
export type ReplayPlayer = {
  seatNo: number;
  userId: string;
  username: string;
  displayName: string | null;
};

// One decision of a seat (D-046): the pack it saw before the decision and
// the cards it took. `seatPickNo` counts the decisions of the seat from 1.
export type ReplayStep = {
  seatNo: number;
  seatPickNo: number;
  round: number;
  pickNo: number;
  packOriginSeat: number;
  pack: number[];
  taken: number[];
  pickedAt: number;
};

// GET /api/drafts/:id/replay (members, 409 draft_not_done before the end;
// A-034): the cards of the steps once each, the steps in log order.
// `scope` "mine": only the caller's own picks, until the tournament is done (D-086).
export type ReplayResponse = {
  scope: "mine" | "all";
  config: StartedDraftConfig;
  players: ReplayPlayer[];
  cards: PackCard[];
  steps: ReplayStep[];
};

export function getReplay(draftId: string): Promise<ReplayResponse> {
  return request<ReplayResponse>(
    "GET",
    `/api/drafts/${segment(draftId)}/replay`,
  );
}

// --- end M8-T3 replay ---

// --- M8-T3 stats ---

// GET /api/groups/:id/stats (members; D-046): totals over the done drafts of
// the group. Thresholds and top N are applied by the page (stats-view.ts).
export type StatsDeck = { draftId: string; finishedAt: number; colors: string };

export type PlayerStats = {
  userId: string;
  username: string;
  displayName: string | null;
  drafts: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDrawn: number;
  // Games won ÷ games played, draws included (A-003); null with no games.
  gameWinRate: number | null;
  decks: StatsDeck[];
};

export type PickOrderEntry = {
  cardKey: string;
  name: string;
  avgPick: number;
  picks: number;
};

export type FirstPickEntry = { cardKey: string; name: string; count: number };

export type ColorStats = {
  colors: string;
  decks: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  winRate: number | null;
};

export type MainCardStats = {
  cardKey: string;
  name: string;
  decks: number;
  matchesWon: number;
  matchesDrawn: number;
  matchesLost: number;
  winRate: number | null;
};

export type GroupStats = {
  // For the back link «← <playgroup>» (DEV-017).
  groupName: string;
  players: PlayerStats[];
  pickOrder: PickOrderEntry[];
  firstPicks: FirstPickEntry[];
  colors: ColorStats[];
  mainCards: MainCardStats[];
};

export function getGroupStats(groupId: string): Promise<GroupStats> {
  return request<GroupStats>("GET", `/api/groups/${segment(groupId)}/stats`);
}

// --- end M8-T3 stats ---
