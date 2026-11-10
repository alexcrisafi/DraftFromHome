// The drafts of the home (M10-T1; D-052, DEV-010, DEV-011, A-038, A-039).
// One D1 batch of direct SQL statements (like stats/store.ts): the caller's
// drafts, the decisions per pack of the caller's running drafts and the
// seats of those drafts. The state of each running draft comes from the
// pick counts only (seatProgress), never from a replay of the cards.
//
// Parameters are numbered: ?1 the caller's user id, ?2 the smallest
// finished_at still shown. Every statement finds draft_players by user_id
// (draft_players_user_idx, migration 0004) or by draft_id, never by a scan.
// Guarded by test/m10-t1-my-drafts.test.ts (AC5).
import { seatProgress, type PackCount } from "@mtg-draft/engine";

// ---- Response of GET /api/me/drafts --------------------------------------------

export type HomeHolder = { username: string; displayName: string | null };

export type HomeState =
  | { kind: "pick"; packs: number }
  | { kind: "waiting"; from: HomeHolder | null }
  | { kind: "lobby" }
  | { kind: "matches"; pending: number; opponent: HomeHolder | null }
  | { kind: "deck" };

export type HomeDraft = {
  id: string;
  groupId: string;
  groupName: string;
  cubeName: string | null;
  name: string | null;
  status: "lobby" | "running" | "done";
  state: HomeState;
};

// ---- SQL -----------------------------------------------------------------------

// The caller's running drafts where they have a seat.
const RUNNING_IDS = `(SELECT me.draft_id FROM draft_players me
  JOIN drafts r ON r.id = me.draft_id
  WHERE me.user_id = ?1 AND me.seat_no IS NOT NULL AND r.status = 'running')`;

// The caller's drafts shown in the home (A-038): lobbies they joined,
// running drafts with their seat, done drafts with their seat, finished
// since ?2 and without their deck. Only drafts of groups they belong to.
const DRAFTS_SQL = `SELECT d.id, d.group_id, g.name AS group_name, d.cube_name,
  d.name, d.status, d.created_at, d.started_at, d.players, d.packs_per_player,
  d.pack_size, d.picks_per_pass, dp.seat_no
FROM draft_players dp
JOIN drafts d ON d.id = dp.draft_id
JOIN group_members gm ON gm.group_id = d.group_id AND gm.user_id = dp.user_id
JOIN groups g ON g.id = d.group_id
LEFT JOIN decks k ON k.draft_id = dp.draft_id AND k.user_id = dp.user_id
WHERE dp.user_id = ?1
  AND (d.status = 'lobby'
    OR (d.status = 'running' AND dp.seat_no IS NOT NULL)
    OR (d.status = 'done' AND dp.seat_no IS NOT NULL
      AND ((k.draft_id IS NULL AND d.finished_at >= ?2)
        OR EXISTS (SELECT 1 FROM matches pm
          WHERE pm.draft_id = d.id AND pm.status = 'pending'
            AND (pm.home_user_id = ?1 OR pm.away_user_id = ?1)))))`;

// Decisions taken from each pack of the caller's running drafts: the
// highest pick_no of the pack (decision number inside the pack).
const PACKS_SQL = `SELECT p.draft_id, p.round, p.pack_origin_seat,
  MAX(p.pick_no) AS decisions
FROM picks p
WHERE p.draft_id IN ${RUNNING_IDS}
GROUP BY p.draft_id, p.round, p.pack_origin_seat`;

// The seats of the caller's running drafts, only to name the holder of the
// pack the caller waits for (A-039).
const SEATS_SQL = `SELECT dp.draft_id, dp.seat_no, u.username, u.display_name
FROM draft_players dp
JOIN users u ON u.id = dp.user_id
WHERE dp.draft_id IN ${RUNNING_IDS} AND dp.seat_no IS NOT NULL`;

// The caller's matches without a result in done drafts (M10-T32, D-090),
// with the opponent. Found by draft_players.user_id, then matches by draft_id.
const MATCHES_SQL = `SELECT m.draft_id, u.username, u.display_name
FROM draft_players me
JOIN drafts d ON d.id = me.draft_id AND d.status = 'done'
JOIN matches m ON m.draft_id = me.draft_id AND m.status = 'pending'
  AND (m.home_user_id = ?1 OR m.away_user_id = ?1)
JOIN users u ON u.id = CASE WHEN m.home_user_id = ?1
  THEN m.away_user_id ELSE m.home_user_id END
WHERE me.user_id = ?1`;

// Every statement of the batch, in order; exported for the query plan test.
export const HOME_STATEMENTS: Readonly<Record<string, string>> = {
  drafts: DRAFTS_SQL,
  packs: PACKS_SQL,
  seats: SEATS_SQL,
  matches: MATCHES_SQL,
};

// ---- Rows ----------------------------------------------------------------------

type DraftRow = {
  id: string;
  group_id: string;
  group_name: string;
  cube_name: string | null;
  name: string | null;
  status: "lobby" | "running" | "done";
  created_at: number;
  started_at: number | null;
  players: number;
  packs_per_player: number;
  pack_size: number;
  picks_per_pass: number;
  seat_no: number | null;
};

type PackRow = {
  draft_id: string;
  round: number;
  pack_origin_seat: number;
  decisions: number;
};

type SeatRow = {
  draft_id: string;
  seat_no: number;
  username: string;
  display_name: string | null;
};

type MatchRow = {
  draft_id: string;
  username: string;
  display_name: string | null;
};

// D1 results are untyped; each statement's columns are fixed by its SQL
// above, so the cast is safe.
function rows<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[];
}

// Home order: pick, waiting, lobby, deck (D-052).
const KIND_ORDER: Readonly<Record<HomeState["kind"], number>> = {
  pick: 0,
  waiting: 1,
  lobby: 2,
  matches: 3,
  deck: 4,
};

function runningState(
  row: DraftRow,
  packs: readonly PackCount[],
  holders: ReadonlyMap<number, HomeHolder>,
): HomeState | undefined {
  if (row.seat_no === null) {
    return undefined;
  }
  const progress = seatProgress(
    {
      players: row.players,
      packsPerPlayer: row.packs_per_player,
      packSize: row.pack_size,
      picksPerPass: row.picks_per_pass,
    },
    packs,
    row.seat_no,
  );
  if (!progress.ok) {
    // A running draft always has a valid config and seat; skip it if not.
    return undefined;
  }
  const { queueLength, nextFrom } = progress.value;
  if (queueLength > 0) {
    return { kind: "pick", packs: queueLength };
  }
  return {
    kind: "waiting",
    from: nextFrom === null ? null : (holders.get(nextFrom) ?? null),
  };
}

function stateOf(
  row: DraftRow,
  packs: readonly PackCount[],
  holders: ReadonlyMap<number, HomeHolder>,
  pending: readonly HomeHolder[],
): HomeState | undefined {
  switch (row.status) {
    case "lobby":
      return { kind: "lobby" };
    case "done":
      // A done draft without matches rows counts as having none.
      return pending.length > 0
        ? {
            kind: "matches",
            pending: pending.length,
            opponent: pending.length === 1 ? (pending[0] ?? null) : null,
          }
        : { kind: "deck" };
    case "running":
      return runningState(row, packs, holders);
  }
}

// The drafts of the caller's home. `since` is the smallest finished_at of
// a done draft still shown.
export async function listHomeDrafts(
  db: D1Database,
  userId: string,
  since: number,
): Promise<HomeDraft[]> {
  const [draftsResult, packsResult, seatsResult, matchesResult] =
    await db.batch([
      db.prepare(DRAFTS_SQL).bind(userId, since),
      db.prepare(PACKS_SQL).bind(userId),
      db.prepare(SEATS_SQL).bind(userId),
      db.prepare(MATCHES_SQL).bind(userId),
    ]);

  const pendingOf = new Map<string, HomeHolder[]>();
  for (const row of rows<MatchRow>(matchesResult)) {
    const list = pendingOf.get(row.draft_id) ?? [];
    list.push({ username: row.username, displayName: row.display_name });
    pendingOf.set(row.draft_id, list);
  }

  const packsOf = new Map<string, PackCount[]>();
  for (const row of rows<PackRow>(packsResult)) {
    const list = packsOf.get(row.draft_id) ?? [];
    list.push({
      round: row.round,
      originSeat: row.pack_origin_seat,
      decisions: row.decisions,
    });
    packsOf.set(row.draft_id, list);
  }
  const holdersOf = new Map<string, Map<number, HomeHolder>>();
  for (const row of rows<SeatRow>(seatsResult)) {
    const seats = holdersOf.get(row.draft_id) ?? new Map<number, HomeHolder>();
    seats.set(row.seat_no, {
      username: row.username,
      displayName: row.display_name,
    });
    holdersOf.set(row.draft_id, seats);
  }

  const items: { row: DraftRow; item: HomeDraft }[] = [];
  for (const row of rows<DraftRow>(draftsResult)) {
    const state = stateOf(
      row,
      packsOf.get(row.id) ?? [],
      holdersOf.get(row.id) ?? new Map<number, HomeHolder>(),
      pendingOf.get(row.id) ?? [],
    );
    if (state === undefined) {
      continue;
    }
    items.push({
      row,
      item: {
        id: row.id,
        groupId: row.group_id,
        groupName: row.group_name,
        cubeName: row.cube_name,
        name: row.name,
        status: row.status,
        state,
      },
    });
  }

  // Inside each kind: started_at desc (lobbies have none: created_at desc).
  items.sort(
    (a, b) =>
      KIND_ORDER[a.item.state.kind] - KIND_ORDER[b.item.state.kind] ||
      (b.row.started_at ?? 0) - (a.row.started_at ?? 0) ||
      b.row.created_at - a.row.created_at ||
      a.row.id.localeCompare(b.row.id),
  );
  return items.map(({ item }) => item);
}
