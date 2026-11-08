// Group statistics (M8-T1; design: Statistiche; D-046, A-003, A-004,
// A-028..A-035). Every read is one D1 batch of direct SQL statements (like
// import/store.ts, D-037): the aggregations need CTEs, UNION ALL and
// json_each, and the batch counts as one query of the invocation. Each
// statement has one parameter, ?1 the group id.
//
// Only drafts in `done` count, and of their matches only the `reported` ones
// (AC7). The card key is the oracle_id, or `name:<name>` without it (D-046).
// Deck statistics use the marked decks only, the rows of `decks` (A-004).
// The SQL aggregates per row of the result; the deck colour key needs the
// shared threshold (deckColors), so the per-colour totals are summed here.
import {
  CARD_COLORS,
  deckColors,
  winRate,
  type ColorCounts,
} from "@mtg-draft/shared";

// ---- Response of GET /api/groups/:id/stats -----------------------------------

export type DeckEntry = { draftId: string; finishedAt: number; colors: string };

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
  decks: DeckEntry[];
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
  players: PlayerStats[];
  // By avgPick asc, picks desc, name, cardKey.
  pickOrder: PickOrderEntry[];
  // By count desc, name, cardKey.
  firstPicks: FirstPickEntry[];
  colors: ColorStats[];
  mainCards: MainCardStats[];
};

// ---- SQL fragments -------------------------------------------------------------
//
// Every table read by draft is filtered with `draft_id IN DONE_IDS`, never
// joined to the done drafts: drafts has no index on group_id, and with a join
// SQLite scans the whole of picks, deck_cards, matches and draft_players and
// looks each draft up. With IN it reads the done ids once and searches the
// draft_id indexes (picks_draft_card_uq, matches_draft_id_idx, the primary
// keys of deck_cards, decks and draft_players). Guarded by
// test/stats-query-plan.test.ts.

// The ids of the done drafts of the group.
const DONE_IDS = `(SELECT id FROM drafts WHERE group_id = ?1 AND status = 'done')`;

// One row per side of each reported match of a done draft: the games won
// by the side, by the opponent, and the drawn games.
const SIDES = `sides AS (
  SELECT m.draft_id, m.home_user_id AS user_id,
    COALESCE(m.games_home, 0) AS mine, COALESCE(m.games_away, 0) AS theirs,
    COALESCE(m.games_draw, 0) AS draws
  FROM matches m
  WHERE m.draft_id IN ${DONE_IDS} AND m.status = 'reported'
  UNION ALL
  SELECT m.draft_id, m.away_user_id,
    COALESCE(m.games_away, 0), COALESCE(m.games_home, 0),
    COALESCE(m.games_draw, 0)
  FROM matches m
  WHERE m.draft_id IN ${DONE_IDS} AND m.status = 'reported'
)`;

// A match is won with more games won than the opponent, lost with fewer,
// drawn otherwise: the same rule as the engine's standings (design:
// Classifica del draft; A-003). A draw is not a win (A-033).
const RESULT_COLUMNS = `SUM(mine > theirs) AS won, SUM(mine = theirs) AS drawn,
  SUM(mine < theirs) AS lost`;

// The match record of each player in each done draft.
const DECK_RESULTS = `deck_results AS (
  SELECT draft_id, user_id, ${RESULT_COLUMNS} FROM sides
  GROUP BY draft_id, user_id
)`;

// The marked decks of the done drafts (A-004), with the end of the draft
// read by primary key.
const MARKED = `marked AS (
  SELECT d.draft_id, d.user_id,
    (SELECT f.finished_at FROM drafts f WHERE f.id = d.draft_id) AS finished_at
  FROM decks d
  WHERE d.draft_id IN ${DONE_IDS}
)`;

// The main cards of the marked decks of the done drafts, with their cube
// row: FROM MAIN_CARDS_JOIN WHERE MAIN_CARDS_WHERE, alias dc for deck_cards
// and cc for cube_cards.
const MAIN_CARDS_JOIN = `deck_cards dc
  JOIN cube_cards cc ON cc.draft_id = dc.draft_id AND cc.card_idx = dc.card_idx`;
const MAIN_CARDS_WHERE = `dc.draft_id IN ${DONE_IDS} AND dc.zone = 'main'
  AND EXISTS (SELECT 1 FROM decks d
    WHERE d.draft_id = dc.draft_id AND d.user_id = dc.user_id)`;

const CARD_KEY = `COALESCE(cc.oracle_id, 'name:' || cc.name)`;

// Lands never count for the deck colours (A-030), not even coloured ones
// like Dryad Arbor: a card is a land when the type line of its front face
// (before " // ") has the type Land. Case-sensitive, so "Island" in a
// subtype does not match.
const FRONT_TYPE_LINE = `(CASE WHEN instr(COALESCE(cc.type_line, ''), ' // ') > 0
  THEN substr(cc.type_line, 1, instr(cc.type_line, ' // ') - 1)
  ELSE COALESCE(cc.type_line, '') END)`;
const NOT_LAND = `instr(${FRONT_TYPE_LINE}, 'Land') = 0`;

// The users with a seat in a done draft, with their totals.
const PLAYERS_SQL = `WITH ${SIDES},
seated AS (
  SELECT dp.user_id, COUNT(*) AS drafts
  FROM draft_players dp
  WHERE dp.draft_id IN ${DONE_IDS} AND dp.seat_no IS NOT NULL
  GROUP BY dp.user_id
),
results AS (
  SELECT user_id, ${RESULT_COLUMNS}, SUM(mine) AS games_won,
    SUM(theirs) AS games_lost, SUM(draws) AS games_drawn
  FROM sides GROUP BY user_id
)
SELECT s.user_id, u.username, u.display_name, s.drafts,
  COALESCE(r.won, 0) AS won, COALESCE(r.drawn, 0) AS drawn,
  COALESCE(r.lost, 0) AS lost, COALESCE(r.games_won, 0) AS games_won,
  COALESCE(r.games_lost, 0) AS games_lost,
  COALESCE(r.games_drawn, 0) AS games_drawn
FROM seated s
JOIN users u ON u.id = s.user_id
LEFT JOIN results r ON r.user_id = s.user_id`;

// Each marked deck with its match record and its number of non-land main
// cards of each colour (each colour of a card counts once). One row per
// deck and colour; a NULL colour when the deck has no coloured card.
const DECKS_SQL = `WITH ${SIDES}, ${DECK_RESULTS}, ${MARKED},
colors AS (
  SELECT dc.draft_id, dc.user_id, c.value AS color, COUNT(*) AS cards
  FROM ${MAIN_CARDS_JOIN}
  JOIN json_each(cc.colors) c
  WHERE ${MAIN_CARDS_WHERE} AND ${NOT_LAND}
  GROUP BY dc.draft_id, dc.user_id, c.value
)
SELECT k.draft_id, k.user_id, k.finished_at, c.color, c.cards,
  COALESCE(r.won, 0) AS won, COALESCE(r.drawn, 0) AS drawn,
  COALESCE(r.lost, 0) AS lost
FROM marked k
LEFT JOIN colors c ON c.draft_id = k.draft_id AND c.user_id = k.user_id
LEFT JOIN deck_results r ON r.draft_id = k.draft_id AND r.user_id = k.user_id`;

// Pick position = number of the decision in the pack, every round (A-032).
// CROSS JOIN keeps picks as the outer loop in SQLite: the picks of the done
// drafts, then one cube row each, not every cube row of those drafts.
const PICK_ORDER_SQL = `SELECT ${CARD_KEY} AS card_key,
  MIN(cc.name) AS card_name, AVG(p.pick_no) AS avg_pick, COUNT(*) AS picks
FROM picks p
CROSS JOIN cube_cards cc
  ON cc.draft_id = p.draft_id AND cc.card_idx = p.card_idx
WHERE p.draft_id IN ${DONE_IDS}
GROUP BY card_key
ORDER BY avg_pick ASC, picks DESC, card_name, card_key`;

// First pick = first decision of each pack, every round (A-032).
const FIRST_PICKS_SQL = `SELECT ${CARD_KEY} AS card_key,
  MIN(cc.name) AS card_name, COUNT(*) AS picks
FROM picks p
CROSS JOIN cube_cards cc
  ON cc.draft_id = p.draft_id AND cc.card_idx = p.card_idx
WHERE p.draft_id IN ${DONE_IDS} AND p.pick_no = 1
GROUP BY card_key
ORDER BY picks DESC, card_name, card_key`;

// Each card key in the main of a marked deck counts once per deck, with the
// match record of the deck. Lands count here.
const MAIN_CARDS_SQL = `WITH ${SIDES}, ${DECK_RESULTS},
deck_keys AS (
  SELECT dc.draft_id, dc.user_id, ${CARD_KEY} AS card_key,
    MIN(cc.name) AS card_name
  FROM ${MAIN_CARDS_JOIN}
  WHERE ${MAIN_CARDS_WHERE}
  GROUP BY dc.draft_id, dc.user_id, card_key
)
SELECT dk.card_key, MIN(dk.card_name) AS card_name, COUNT(*) AS decks,
  COALESCE(SUM(r.won), 0) AS won, COALESCE(SUM(r.drawn), 0) AS drawn,
  COALESCE(SUM(r.lost), 0) AS lost
FROM deck_keys dk
LEFT JOIN deck_results r ON r.draft_id = dk.draft_id AND r.user_id = dk.user_id
GROUP BY dk.card_key`;

// Every statement of the batch, in order; exported for the query plan test.
export const STATS_STATEMENTS = {
  players: PLAYERS_SQL,
  decks: DECKS_SQL,
  pickOrder: PICK_ORDER_SQL,
  firstPicks: FIRST_PICKS_SQL,
  mainCards: MAIN_CARDS_SQL,
} as const;

// ---- Rows ----------------------------------------------------------------------

type Record3 = { won: number; drawn: number; lost: number };

type PlayerRow = Record3 & {
  user_id: string;
  username: string;
  display_name: string | null;
  drafts: number;
  games_won: number;
  games_lost: number;
  games_drawn: number;
};

type DeckRow = Record3 & {
  draft_id: string;
  user_id: string;
  finished_at: number;
  color: string | null;
  cards: number | null;
};

type PickOrderRow = {
  card_key: string;
  card_name: string;
  avg_pick: number;
  picks: number;
};

type FirstPickRow = { card_key: string; card_name: string; picks: number };

type MainCardRow = Record3 & {
  card_key: string;
  card_name: string;
  decks: number;
};

// D1 results are untyped; each statement's columns are fixed by its SQL
// above, so the cast is safe.
function rows<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[];
}

function isCardColor(value: string): value is keyof ColorCounts {
  return (CARD_COLORS as readonly string[]).includes(value);
}

function zeroCounts(): Record<keyof ColorCounts, number> {
  return { W: 0, U: 0, B: 0, R: 0, G: 0 };
}

type Deck = Record3 & {
  draftId: string;
  userId: string;
  finishedAt: number;
  counts: Record<keyof ColorCounts, number>;
};

// One deck per (draft, user) from the per-colour rows.
function collectDecks(deckRows: readonly DeckRow[]): Deck[] {
  const decks = new Map<string, Deck>();
  for (const row of deckRows) {
    const id = JSON.stringify([row.draft_id, row.user_id]);
    let deck = decks.get(id);
    if (deck === undefined) {
      deck = {
        draftId: row.draft_id,
        userId: row.user_id,
        finishedAt: row.finished_at,
        won: row.won,
        drawn: row.drawn,
        lost: row.lost,
        counts: zeroCounts(),
      };
      decks.set(id, deck);
    }
    if (row.color !== null && isCardColor(row.color)) {
      deck.counts[row.color] += row.cards ?? 0;
    }
  }
  return [...decks.values()];
}

// The statistics of the done drafts of a group; every list is empty when
// the group has none.
export async function groupStats(
  db: D1Database,
  groupId: string,
): Promise<GroupStats> {
  const statement = (sql: string) => db.prepare(sql).bind(groupId);
  const [players, decks, pickOrder, firstPicks, mainCards] = await db.batch([
    statement(STATS_STATEMENTS.players),
    statement(STATS_STATEMENTS.decks),
    statement(STATS_STATEMENTS.pickOrder),
    statement(STATS_STATEMENTS.firstPicks),
    statement(STATS_STATEMENTS.mainCards),
  ]);

  const deckList = collectDecks(rows<DeckRow>(decks));
  const decksOf = new Map<string, DeckEntry[]>();
  const colorTotals = new Map<string, Record3 & { decks: number }>();
  for (const deck of deckList) {
    const colors = deckColors(deck.counts);
    const entries = decksOf.get(deck.userId) ?? [];
    entries.push({
      draftId: deck.draftId,
      finishedAt: deck.finishedAt,
      colors,
    });
    decksOf.set(deck.userId, entries);
    const total = colorTotals.get(colors) ?? {
      decks: 0,
      won: 0,
      drawn: 0,
      lost: 0,
    };
    total.decks += 1;
    total.won += deck.won;
    total.drawn += deck.drawn;
    total.lost += deck.lost;
    colorTotals.set(colors, total);
  }

  return {
    players: rows<PlayerRow>(players).map((row) => {
      const played = row.games_won + row.games_lost + row.games_drawn;
      return {
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name,
        drafts: row.drafts,
        matchesWon: row.won,
        matchesDrawn: row.drawn,
        matchesLost: row.lost,
        gamesWon: row.games_won,
        gamesLost: row.games_lost,
        gamesDrawn: row.games_drawn,
        gameWinRate: played === 0 ? null : row.games_won / played,
        decks: decksOf.get(row.user_id) ?? [],
      };
    }),
    pickOrder: rows<PickOrderRow>(pickOrder).map((row) => ({
      cardKey: row.card_key,
      name: row.card_name,
      avgPick: row.avg_pick,
      picks: row.picks,
    })),
    firstPicks: rows<FirstPickRow>(firstPicks).map((row) => ({
      cardKey: row.card_key,
      name: row.card_name,
      count: row.picks,
    })),
    colors: [...colorTotals].map(([colors, t]) => ({
      colors,
      decks: t.decks,
      matchesWon: t.won,
      matchesDrawn: t.drawn,
      matchesLost: t.lost,
      winRate: winRate(t.won, t.drawn, t.lost),
    })),
    mainCards: rows<MainCardRow>(mainCards).map((row) => ({
      cardKey: row.card_key,
      name: row.card_name,
      decks: row.decks,
      matchesWon: row.won,
      matchesDrawn: row.drawn,
      matchesLost: row.lost,
      winRate: winRate(row.won, row.drawn, row.lost),
    })),
  };
}
