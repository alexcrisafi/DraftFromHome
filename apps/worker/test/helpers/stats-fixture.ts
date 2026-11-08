// Fixed dataset for the group statistics tests (M8-T1; design: Statistiche;
// D-046, A-003, A-004, A-028..A-035).
//
// One group with 4 players (ann, bob, cid, dee), a member without a seat
// (eve) and two done drafts:
//
// - Draft A: TRI (3 players, 2 packs of 5, pick 1), seats [ann, bob, cid].
// - Draft B: TRI2 (3 players, 2 packs of 6, pick 2), seats [dee, ann, cid].
//
// The pick logs are played with the engine (playLog). The cube cards are
// then chosen by pool position, so every pool, deck and first pick is known:
// position j of a seat's pool is its j-th card in pick order. In A the
// positions 0 and 5 have pick_no 1; in B the positions 0, 1, 6 and 7 do.
// Some oracle ids are shared between A and B; one card has no oracle id in
// both cubes (key `name:<name>`).
//
// Decks (written with SQL, like saveDeck): A/ann WU (exactly 3 W and 3 U,
// 3 G in the side), A/bob B (2 R splash, a B/G gold card, a land), A/cid
// none (A-004), B/dee C (2 G, artifacts and lands; 5 R in the side), B/ann WU
// (4 B in the side), B/cid UBR.
//
// Matches (all pairings of each draft): A ann 2-1 bob, ann 1-1-1 cid
// (draw), bob-cid not_played; B dee 2-0 ann, dee-cid pending, cid 2-0-1 ann.
//
// Noise that must not count: a running draft C in the same group (bob, cid,
// dee) with picks, a deck and a reported match; a lobby draft with dee and
// eve; a done draft D in another group (ann, bob) with decks and a reported
// match.
//
// D1 is isolated per file, not per test (D-019): each fixture has its own
// tag in the user names.
import {
  roundRobin,
  type DraftConfig,
  type PickRecord,
} from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { loginAs, type TestUser } from "./auth";
import {
  insertGroup,
  seedDraft,
  type DraftStatus,
  type SeedCard,
} from "./draft-seed";
import { DUO2, TRI, playLog, totalDecisions } from "./pool-fixture";

/** 3 players, 2 packs of 6 cards, pick 2: 12 cards per pool. */
export const TRI2: DraftConfig = {
  players: 3,
  packsPerPlayer: 2,
  packSize: 6,
  picksPerPass: 2,
};

// ---- Response of GET /api/groups/:id/stats (D-046) ---------------------------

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
  pickOrder: PickOrderEntry[];
  firstPicks: FirstPickEntry[];
  colors: ColorStats[];
  mainCards: MainCardStats[];
};

export function statsPath(groupId: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}/stats`;
}

// ---- Card identities -----------------------------------------------------------

export type Identity = {
  oracleId: string | null;
  name: string;
  colors: string[];
  typeLine: string;
  manaCost: string | null;
};

export const DAWN_HERALD: Identity = {
  oracleId: "m8t1-oracle-dawn-herald",
  name: "Stats Dawn Herald",
  colors: ["W"],
  typeLine: "Creature — Human Cleric",
  manaCost: "{1}{W}",
};
export const FLAME_JAB: Identity = {
  oracleId: "m8t1-oracle-flame-jab",
  name: "Stats Flame Jab",
  colors: ["R"],
  typeLine: "Sorcery",
  manaCost: "{R}",
};
// No oracle id in either cube: its key is `name:Stats Nameless Idol`.
export const NAMELESS_IDOL: Identity = {
  oracleId: null,
  name: "Stats Nameless Idol",
  colors: [],
  typeLine: "Artifact",
  manaCost: "{3}",
};
export const GRAVE_TYRANT: Identity = {
  oracleId: "m8t1-oracle-grave-tyrant",
  name: "Stats Grave Tyrant",
  colors: ["B"],
  typeLine: "Creature — Vampire",
  manaCost: "{2}{B}{B}",
};
export const ASH_MIRE: Identity = {
  oracleId: "m8t1-oracle-ash-mire",
  name: "Stats Ash Mire",
  colors: [],
  typeLine: "Land",
  manaCost: null,
};
export const ROT_HYBRID: Identity = {
  oracleId: "m8t1-oracle-rot-hybrid",
  name: "Stats Rot Hybrid",
  colors: ["B", "G"],
  typeLine: "Creature — Fungus",
  manaCost: "{B}{G}",
};

export function cardKeyOf(identity: Identity): string {
  return identity.oracleId ?? `name:${identity.name}`;
}

// Fresh single-use identities, numbered per fixture.
function freshFactory(tag: string) {
  let k = 0;
  const make =
    (label: string, colors: string[], typeLine: string, oracle = true) =>
    (): Identity => {
      k += 1;
      const nn = String(k).padStart(2, "0");
      return {
        oracleId: oracle ? `m8t1-${tag}-oracle-${nn}` : null,
        name: `Stats ${label} Card ${nn}`,
        colors,
        typeLine,
        manaCost: null,
      };
    };
  return {
    w: make("White", ["W"], "Creature — Soldier"),
    u: make("Blue", ["U"], "Instant"),
    b: make("Black", ["B"], "Creature — Zombie"),
    r: make("Red", ["R"], "Instant"),
    g: make("Green", ["G"], "Creature — Elf"),
    art: make("Artifact", [], "Artifact"),
    land: make("Land", [], "Land"),
    // No oracle id.
    relic: make("Relic", [], "Artifact", false),
  };
}

type Zone = "main" | "side";
const M: Zone = "main";
const S: Zone = "side";

// The pool of one seat by pick order, with the zone of each card when the
// seat has a deck (ignored otherwise).
type SeatSpec = { deck: boolean; slots: [Identity, Zone][] };

// ---- Seeding -----------------------------------------------------------------------

export type StatsDraft = {
  draftId: string;
  status: DraftStatus;
  config: DraftConfig;
  seats: TestUser[];
  finishedAt: number | null;
  cards: SeedCard[];
  picks: PickRecord[];
};

type DraftPlan = {
  label: string;
  groupId: string;
  admin: TestUser;
  status: DraftStatus;
  config: DraftConfig;
  seats: TestUser[];
  startedAt: number;
  finishedAt: number | null;
  idxBase: number;
  decisions: number;
  identities:
    { kind: "pools"; seats: SeatSpec[] } | { kind: "cycle"; cycle: Identity[] };
  // Extra cube rows not found in the catalog: never in a pack.
  notFound?: Identity[];
  // Seats whose pool so far is saved as a deck with every card in the main.
  fullPoolDecks?: TestUser[];
};

function seedCard(
  label: string,
  cardIdx: number,
  identity: Identity,
  found: boolean,
): SeedCard {
  return {
    cardIdx,
    scryfallId: `m8t1-${label}-scryfall-${String(cardIdx)}`,
    oracleId: identity.oracleId,
    name: identity.name,
    manaCost: identity.manaCost,
    typeLine: identity.typeLine,
    cmc: null,
    colors: identity.colors,
    imageUrl: found
      ? `https://cards.scryfall.io/normal/front/${String(cardIdx)}.jpg`
      : null,
    backImageUrl: null,
  };
}

function poolOf(picks: readonly PickRecord[], seatNo: number): number[] {
  return picks.filter((p) => p.seatNo === seatNo).map((p) => p.cardIdx);
}

async function insertDeck(
  draftId: string,
  userId: string,
  main: readonly number[],
  side: readonly number[],
  updatedAt: number,
): Promise<void> {
  const db = env.DB;
  const insert = db.prepare(
    "INSERT INTO deck_cards (draft_id, user_id, card_idx, zone) VALUES (?, ?, ?, ?)",
  );
  await db.batch([
    ...main.map((cardIdx) => insert.bind(draftId, userId, cardIdx, "main")),
    ...side.map((cardIdx) => insert.bind(draftId, userId, cardIdx, "side")),
    db
      .prepare(
        "INSERT INTO decks (draft_id, user_id, basics, updated_at) VALUES (?, ?, ?, ?)",
      )
      .bind(
        draftId,
        userId,
        JSON.stringify({ W: 2, U: 2, B: 0, R: 0, G: 0 }),
        updatedAt,
      ),
  ]);
}

async function seedStatsDraft(plan: DraftPlan): Promise<StatsDraft> {
  const { config } = plan;
  const total = config.players * config.packsPerPlayer * config.packSize;
  const idxs = Array.from(
    { length: total },
    (_, i) => plan.idxBase + 3 * i + (i % 2),
  );
  const seed = `m8t1-${plan.label}-seed`;
  const started = plan.status === "running" || plan.status === "done";
  const picks = started
    ? playLog({ config, idxs, seed, startedAt: plan.startedAt }, plan.decisions)
    : [];

  const identityOf = new Map<number, Identity>();
  const { identities } = plan;
  if (identities.kind === "pools") {
    if (plan.decisions !== totalDecisions(config)) {
      throw new Error("pool identities need a full pick log");
    }
    identities.seats.forEach((spec, seatNo) => {
      const pool = poolOf(picks, seatNo);
      if (pool.length !== spec.slots.length) {
        throw new Error(
          `${plan.label} seat ${String(seatNo)}: pool of ${String(pool.length)}, spec of ${String(spec.slots.length)}`,
        );
      }
      pool.forEach((cardIdx, j) => {
        const slot = spec.slots[j];
        if (slot === undefined) {
          throw new Error("missing slot");
        }
        identityOf.set(cardIdx, slot[0]);
      });
    });
  } else {
    idxs.forEach((cardIdx, i) => {
      const identity = identities.cycle[i % identities.cycle.length];
      if (identity === undefined) {
        throw new Error("empty cycle");
      }
      identityOf.set(cardIdx, identity);
    });
  }

  const lastIdx = idxs[idxs.length - 1] ?? plan.idxBase;
  const cards: SeedCard[] = [
    ...idxs.map((cardIdx) => {
      const identity = identityOf.get(cardIdx);
      if (identity === undefined) {
        throw new Error(`no identity for card ${String(cardIdx)}`);
      }
      return seedCard(plan.label, cardIdx, identity, true);
    }),
    ...(plan.notFound ?? []).map((identity, i) =>
      seedCard(plan.label, lastIdx + 7 * (i + 1), identity, false),
    ),
  ];

  const seeded = await seedDraft(env.DB, {
    groupId: plan.groupId,
    adminId: plan.admin.userId,
    status: plan.status,
    config,
    cards,
    seats: plan.seats.map((u) => u.userId),
    seed,
    startedAt: plan.startedAt,
    finishedAt: plan.finishedAt,
    picks,
  });

  const deckTime = (plan.finishedAt ?? plan.startedAt) + 60_000;
  if (identities.kind === "pools") {
    for (const [seatNo, spec] of identities.seats.entries()) {
      if (!spec.deck) {
        continue;
      }
      const user = plan.seats[seatNo];
      if (user === undefined) {
        throw new Error("no user for seat");
      }
      const pool = poolOf(picks, seatNo);
      const main = pool.filter((_, j) => spec.slots[j]?.[1] === M);
      const side = pool.filter((_, j) => spec.slots[j]?.[1] === S);
      await insertDeck(seeded.draftId, user.userId, main, side, deckTime);
    }
  }
  for (const user of plan.fullPoolDecks ?? []) {
    const seatNo = plan.seats.findIndex((u) => u.userId === user.userId);
    await insertDeck(
      seeded.draftId,
      user.userId,
      poolOf(picks, seatNo),
      [],
      deckTime,
    );
  }

  return {
    draftId: seeded.draftId,
    status: plan.status,
    config,
    seats: plan.seats,
    finishedAt: plan.status === "done" ? plan.finishedAt : null,
    cards,
    picks,
  };
}

type MatchPlan = { a: TestUser; b: TestUser } & (
  | { status: "reported"; gamesA: number; gamesB: number; draws: number }
  | { status: "pending" | "not_played" }
);

// matches rows as the API leaves them: home/away from the round robin of the
// seats; reported rows have games, pending and not_played rows have none.
async function insertMatches(
  draft: StatsDraft,
  plans: readonly MatchPlan[],
  reportedAt: number,
): Promise<void> {
  const pairings = roundRobin(draft.seats.map((u) => u.userId));
  const insert = env.DB.prepare(
    `INSERT INTO matches (id, draft_id, home_user_id, away_user_id, status,
       games_home, games_away, games_draw, reported_by, reported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await env.DB.batch(
    plans.map((plan) => {
      const pairing = pairings.find(
        (p) =>
          (p.home === plan.a.userId && p.away === plan.b.userId) ||
          (p.home === plan.b.userId && p.away === plan.a.userId),
      );
      if (pairing === undefined) {
        throw new Error(`${plan.a.username} vs ${plan.b.username}: no pairing`);
      }
      const aHome = pairing.home === plan.a.userId;
      const games =
        plan.status === "reported"
          ? {
              home: aHome ? plan.gamesA : plan.gamesB,
              away: aHome ? plan.gamesB : plan.gamesA,
              draw: plan.draws,
            }
          : null;
      return insert.bind(
        crypto.randomUUID(),
        draft.draftId,
        pairing.home,
        pairing.away,
        plan.status,
        games?.home ?? null,
        games?.away ?? null,
        games?.draw ?? null,
        plan.status === "pending" ? null : plan.a.userId,
        plan.status === "pending" ? null : reportedAt,
      );
    }),
  );
}

// ---- The fixture -------------------------------------------------------------------

export type StatsFixture = {
  tag: string;
  groupId: string;
  ann: TestUser;
  bob: TestUser;
  cid: TestUser;
  dee: TestUser;
  // Group member without a seat in any done draft (seat in the lobby draft).
  eve: TestUser;
  // Member of the other group only.
  outsider: TestUser;
  draftA: StatsDraft;
  draftB: StatsDraft;
  draftC: StatsDraft;
  lobbyDraftId: string;
  otherGroupId: string;
  draftD: StatsDraft;
};

// Fixed times, so finishedAt in the response is a known value.
export const FINISHED_A = Date.UTC(2026, 9, 1, 20, 0, 0);
export const FINISHED_B = Date.UTC(2026, 9, 15, 21, 30, 0);

export async function buildStatsFixture(tag: string): Promise<StatsFixture> {
  const name = (who: string) => `m8t1_${tag}_${who}`;
  const ann = await loginAs(name("ann"));
  const bob = await loginAs(name("bob"));
  const cid = await loginAs(name("cid"));
  const dee = await loginAs(name("dee"));
  const eve = await loginAs(name("eve"));
  const outsider = await loginAs(name("outsider"));
  const otherOwner = await loginAs(name("other_owner"));

  const groupId = await insertGroup(env.DB, `M8-T1 ${tag}`, ann.userId, [
    bob.userId,
    cid.userId,
    dee.userId,
    eve.userId,
  ]);
  const otherGroupId = await insertGroup(
    env.DB,
    `M8-T1 ${tag} other`,
    otherOwner.userId,
    [ann.userId, bob.userId, outsider.userId],
  );

  const f = freshFactory(tag);

  // ---- Draft A: TRI, seats [ann, bob, cid] --------------------------------
  const draftA = await seedStatsDraft({
    label: `${tag}-a`,
    groupId,
    admin: ann,
    status: "done",
    config: TRI,
    seats: [ann, bob, cid],
    startedAt: FINISHED_A - 86_400_000,
    finishedAt: FINISHED_A,
    idxBase: 2000,
    decisions: totalDecisions(TRI),
    identities: {
      kind: "pools",
      seats: [
        // ann: WU, exactly 3 W and 3 U in the main; 3 G in the side.
        {
          deck: true,
          slots: [
            [DAWN_HERALD, M],
            [f.w(), M],
            [f.g(), S],
            [f.u(), M],
            [f.u(), M],
            [NAMELESS_IDOL, M],
            [f.w(), M],
            [f.u(), M],
            [f.g(), S],
            [f.g(), S],
          ],
        },
        // bob: B with a 2-card R splash, a B/G gold card and a land.
        {
          deck: true,
          slots: [
            [f.b(), M],
            [f.b(), M],
            [f.r(), M],
            [f.w(), S],
            [GRAVE_TYRANT, M],
            [ROT_HYBRID, M],
            [f.b(), M],
            [f.r(), M],
            [ASH_MIRE, M],
            [f.w(), S],
          ],
        },
        // cid: no deck (A-004).
        {
          deck: false,
          slots: [
            [FLAME_JAB, S],
            [f.u(), S],
            [f.g(), S],
            [f.r(), S],
            [f.relic(), S],
            [f.w(), S],
            [f.b(), S],
            [f.art(), S],
            [f.g(), S],
            [f.r(), S],
          ],
        },
      ],
    },
    // Not found: another printing of Dawn Herald and a card nobody picks.
    notFound: [DAWN_HERALD, f.w()],
  });

  // ---- Draft B: TRI2, seats [dee, ann, cid] -------------------------------
  const draftB = await seedStatsDraft({
    label: `${tag}-b`,
    groupId,
    admin: dee,
    status: "done",
    config: TRI2,
    seats: [dee, ann, cid],
    startedAt: FINISHED_B - 86_400_000,
    finishedAt: FINISHED_B,
    idxBase: 5000,
    decisions: totalDecisions(TRI2),
    identities: {
      kind: "pools",
      seats: [
        // dee: colourless (2 G under the threshold, artifacts, lands); 5 R
        // in the side.
        {
          deck: true,
          slots: [
            [FLAME_JAB, S],
            [NAMELESS_IDOL, M],
            [f.art(), M],
            [f.r(), S],
            [f.g(), M],
            [f.land(), M],
            [f.r(), S],
            [f.art(), M],
            [f.g(), M],
            [f.land(), M],
            [f.r(), S],
            [f.r(), S],
          ],
        },
        // ann: WU (4 W, 3 U, a land); 4 B in the side.
        {
          deck: true,
          slots: [
            [DAWN_HERALD, M],
            [f.u(), M],
            [f.b(), S],
            [f.w(), M],
            [f.b(), S],
            [f.u(), M],
            [f.w(), M],
            [f.b(), S],
            [ASH_MIRE, M],
            [f.u(), M],
            [f.b(), S],
            [f.w(), M],
          ],
        },
        // cid: 3 R, 3 B, 3 U and an artifact: UBR. A second Dawn Herald in
        // the side.
        {
          deck: true,
          slots: [
            [DAWN_HERALD, S],
            [f.r(), M],
            [f.b(), M],
            [f.u(), M],
            [f.r(), M],
            [GRAVE_TYRANT, M],
            [f.u(), M],
            [f.w(), S],
            [f.r(), M],
            [f.b(), M],
            [f.u(), M],
            [f.art(), M],
          ],
        },
      ],
    },
  });

  await insertMatches(
    draftA,
    [
      { a: ann, b: bob, status: "reported", gamesA: 2, gamesB: 1, draws: 0 },
      { a: ann, b: cid, status: "reported", gamesA: 1, gamesB: 1, draws: 1 },
      { a: bob, b: cid, status: "not_played" },
    ],
    FINISHED_A + 3_600_000,
  );
  await insertMatches(
    draftB,
    [
      { a: dee, b: ann, status: "reported", gamesA: 2, gamesB: 0, draws: 0 },
      { a: dee, b: cid, status: "pending" },
      { a: cid, b: ann, status: "reported", gamesA: 2, gamesB: 0, draws: 1 },
    ],
    FINISHED_B + 3_600_000,
  );

  // ---- Noise --------------------------------------------------------------
  // Running draft C in the same group: picks, a deck of bob, a reported
  // match. Every card shares an oracle id with a card of A and B.
  const draftC = await seedStatsDraft({
    label: `${tag}-c`,
    groupId,
    admin: bob,
    status: "running",
    config: TRI,
    seats: [bob, cid, dee],
    startedAt: FINISHED_B + 86_400_000,
    finishedAt: null,
    idxBase: 8000,
    decisions: 9,
    identities: {
      kind: "cycle",
      cycle: [GRAVE_TYRANT, DAWN_HERALD, NAMELESS_IDOL, FLAME_JAB],
    },
    fullPoolDecks: [bob],
  });
  await insertMatches(
    draftC,
    [{ a: bob, b: cid, status: "reported", gamesA: 2, gamesB: 0, draws: 0 }],
    FINISHED_B + 2 * 86_400_000,
  );

  // Lobby draft in the same group, with dee and eve signed up.
  const lobby = await seedStatsDraft({
    label: `${tag}-lobby`,
    groupId,
    admin: dee,
    status: "lobby",
    config: DUO2,
    seats: [dee, eve],
    startedAt: FINISHED_B + 3 * 86_400_000,
    finishedAt: null,
    idxBase: 9000,
    decisions: 0,
    identities: { kind: "cycle", cycle: [DAWN_HERALD, GRAVE_TYRANT] },
  });

  // Done draft D in another group, with ann and bob: decks and a match.
  const draftD = await seedStatsDraft({
    label: `${tag}-d`,
    groupId: otherGroupId,
    admin: ann,
    status: "done",
    config: DUO2,
    seats: [ann, bob],
    startedAt: FINISHED_B - 3_600_000,
    finishedAt: FINISHED_B - 60_000,
    idxBase: 11000,
    decisions: totalDecisions(DUO2),
    identities: {
      kind: "cycle",
      cycle: [DAWN_HERALD, FLAME_JAB, NAMELESS_IDOL, ASH_MIRE, GRAVE_TYRANT],
    },
    fullPoolDecks: [ann, bob],
  });
  await insertMatches(
    draftD,
    [{ a: ann, b: bob, status: "reported", gamesA: 2, gamesB: 0, draws: 0 }],
    FINISHED_B,
  );

  return {
    tag,
    groupId,
    ann,
    bob,
    cid,
    dee,
    eve,
    outsider,
    draftA,
    draftB,
    draftC,
    lobbyDraftId: lobby.draftId,
    otherGroupId,
    draftD,
  };
}

// ---- Reference -------------------------------------------------------------------
//
// A plain JS computation of the expected statistics from the rows in D1:
// done drafts of the group only, reported matches only (AC7); card key =
// oracle_id or `name:<name>`; deck colours from the main cards (each colour
// of a card counts once, a colour needs >= 3 cards, WUBRG order, "C" without
// colours; A-030); match won = more games won, a draw is not won (A-033);
// gameWinRate = games won ÷ games played, draws included (A-003).

const WUBRG = ["W", "U", "B", "R", "G"];
const REF_COLOR_MIN = 3;

function rate(won: number, drawn: number, lost: number): number | null {
  const total = won + drawn + lost;
  return total === 0 ? null : won / total;
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

type CubeRow = {
  card_idx: number;
  oracle_id: string | null;
  name: string;
  colors: string;
};
type MatchRowRef = {
  home_user_id: string;
  away_user_id: string;
  games_home: number;
  games_away: number;
  games_draw: number;
};

type Tally = { won: number; drawn: number; lost: number };

function addResult(t: Tally, mine: number, theirs: number): void {
  if (mine > theirs) {
    t.won += 1;
  } else if (mine < theirs) {
    t.lost += 1;
  } else {
    t.drawn += 1;
  }
}

export async function referenceStats(groupId: string): Promise<GroupStats> {
  const db = env.DB;
  const { results: drafts } = await db
    .prepare(
      "SELECT id, finished_at FROM drafts WHERE group_id = ? AND status = 'done'",
    )
    .bind(groupId)
    .all<{ id: string; finished_at: number }>();

  type PlayerAcc = Tally & {
    drafts: number;
    gamesWon: number;
    gamesLost: number;
    gamesDrawn: number;
    decks: DeckEntry[];
  };
  const players = new Map<string, PlayerAcc>();
  const pickAcc = new Map<string, { name: string; sum: number; n: number }>();
  const firstAcc = new Map<string, { name: string; count: number }>();
  const colorAcc = new Map<string, Tally & { decks: number }>();
  const cardAcc = new Map<string, Tally & { name: string; decks: number }>();

  for (const draft of drafts) {
    const { results: cube } = await db
      .prepare(
        "SELECT card_idx, oracle_id, name, colors FROM cube_cards WHERE draft_id = ?",
      )
      .bind(draft.id)
      .all<CubeRow>();
    const cardOf = new Map(
      cube.map((c) => [
        c.card_idx,
        {
          key: c.oracle_id ?? `name:${c.name}`,
          name: c.name,
          colors: JSON.parse(c.colors) as string[],
        },
      ]),
    );
    const card = (cardIdx: number) => {
      const found = cardOf.get(cardIdx);
      if (found === undefined) {
        throw new Error(`reference: no cube card ${String(cardIdx)}`);
      }
      return found;
    };

    const { results: picks } = await db
      .prepare("SELECT card_idx, pick_no FROM picks WHERE draft_id = ?")
      .bind(draft.id)
      .all<{ card_idx: number; pick_no: number }>();
    for (const pick of picks) {
      const c = card(pick.card_idx);
      const acc = pickAcc.get(c.key) ?? { name: c.name, sum: 0, n: 0 };
      acc.sum += pick.pick_no;
      acc.n += 1;
      pickAcc.set(c.key, acc);
      if (pick.pick_no === 1) {
        const first = firstAcc.get(c.key) ?? { name: c.name, count: 0 };
        first.count += 1;
        firstAcc.set(c.key, first);
      }
    }

    const { results: seated } = await db
      .prepare("SELECT user_id FROM draft_players WHERE draft_id = ?")
      .bind(draft.id)
      .all<{ user_id: string }>();
    for (const { user_id } of seated) {
      const acc = players.get(user_id) ?? {
        drafts: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        gamesWon: 0,
        gamesLost: 0,
        gamesDrawn: 0,
        decks: [],
      };
      acc.drafts += 1;
      players.set(user_id, acc);
    }

    // Decks: colours key and distinct main card keys of each deck.
    const { results: deckOwners } = await db
      .prepare("SELECT user_id FROM decks WHERE draft_id = ?")
      .bind(draft.id)
      .all<{ user_id: string }>();
    const { results: mainRows } = await db
      .prepare(
        "SELECT user_id, card_idx FROM deck_cards WHERE draft_id = ? AND zone = 'main'",
      )
      .bind(draft.id)
      .all<{ user_id: string; card_idx: number }>();
    const deckOf = new Map<
      string,
      { colors: string; cards: Map<string, string> }
    >();
    for (const { user_id } of deckOwners) {
      const counts = new Map<string, number>();
      const cards = new Map<string, string>();
      for (const row of mainRows.filter((r) => r.user_id === user_id)) {
        const c = card(row.card_idx);
        cards.set(c.key, c.name);
        for (const color of c.colors) {
          counts.set(color, (counts.get(color) ?? 0) + 1);
        }
      }
      const colors =
        WUBRG.filter((color) => (counts.get(color) ?? 0) >= REF_COLOR_MIN).join(
          "",
        ) || "C";
      deckOf.set(user_id, { colors, cards });
      players.get(user_id)?.decks.push({
        draftId: draft.id,
        finishedAt: draft.finished_at,
        colors,
      });
      const colorTally = colorAcc.get(colors) ?? {
        decks: 0,
        won: 0,
        drawn: 0,
        lost: 0,
      };
      colorTally.decks += 1;
      colorAcc.set(colors, colorTally);
      for (const [key, cardName] of cards) {
        const cardTally = cardAcc.get(key) ?? {
          name: cardName,
          decks: 0,
          won: 0,
          drawn: 0,
          lost: 0,
        };
        cardTally.decks += 1;
        cardAcc.set(key, cardTally);
      }
    }

    const { results: matches } = await db
      .prepare(
        `SELECT home_user_id, away_user_id, games_home, games_away, games_draw
         FROM matches WHERE draft_id = ? AND status = 'reported'`,
      )
      .bind(draft.id)
      .all<MatchRowRef>();
    for (const m of matches) {
      const sides: [string, number, number][] = [
        [m.home_user_id, m.games_home, m.games_away],
        [m.away_user_id, m.games_away, m.games_home],
      ];
      for (const [userId, mine, theirs] of sides) {
        const acc = players.get(userId);
        if (acc !== undefined) {
          addResult(acc, mine, theirs);
          acc.gamesWon += mine;
          acc.gamesLost += theirs;
          acc.gamesDrawn += m.games_draw;
        }
        const deck = deckOf.get(userId);
        if (deck === undefined) {
          continue;
        }
        const colorTally = colorAcc.get(deck.colors);
        if (colorTally !== undefined) {
          addResult(colorTally, mine, theirs);
        }
        for (const key of deck.cards.keys()) {
          const cardTally = cardAcc.get(key);
          if (cardTally !== undefined) {
            addResult(cardTally, mine, theirs);
          }
        }
      }
    }
  }

  const playerList: PlayerStats[] = [];
  for (const [userId, acc] of players) {
    const user = await db
      .prepare("SELECT username, display_name FROM users WHERE id = ?")
      .bind(userId)
      .first<{ username: string; display_name: string | null }>();
    if (user === null) {
      throw new Error(`reference: no user ${userId}`);
    }
    const played = acc.gamesWon + acc.gamesLost + acc.gamesDrawn;
    playerList.push({
      userId,
      username: user.username,
      displayName: user.display_name,
      drafts: acc.drafts,
      matchesWon: acc.won,
      matchesDrawn: acc.drawn,
      matchesLost: acc.lost,
      gamesWon: acc.gamesWon,
      gamesLost: acc.gamesLost,
      gamesDrawn: acc.gamesDrawn,
      gameWinRate: played === 0 ? null : acc.gamesWon / played,
      decks: acc.decks,
    });
  }

  const pickOrder = [...pickAcc].map(([cardKey, acc]): PickOrderEntry => ({
    cardKey,
    name: acc.name,
    avgPick: acc.sum / acc.n,
    picks: acc.n,
  }));
  pickOrder.sort(
    (a, b) =>
      a.avgPick - b.avgPick ||
      b.picks - a.picks ||
      compareText(a.name, b.name) ||
      compareText(a.cardKey, b.cardKey),
  );
  const firstPicks = [...firstAcc].map(([cardKey, acc]): FirstPickEntry => ({
    cardKey,
    name: acc.name,
    count: acc.count,
  }));
  firstPicks.sort(
    (a, b) =>
      b.count - a.count ||
      compareText(a.name, b.name) ||
      compareText(a.cardKey, b.cardKey),
  );
  const colors = [...colorAcc].map(([key, t]): ColorStats => ({
    colors: key,
    decks: t.decks,
    matchesWon: t.won,
    matchesDrawn: t.drawn,
    matchesLost: t.lost,
    winRate: rate(t.won, t.drawn, t.lost),
  }));
  const mainCards = [...cardAcc].map(([cardKey, t]): MainCardStats => ({
    cardKey,
    name: t.name,
    decks: t.decks,
    matchesWon: t.won,
    matchesDrawn: t.drawn,
    matchesLost: t.lost,
    winRate: rate(t.won, t.drawn, t.lost),
  }));
  return normalizeStats({
    players: playerList,
    pickOrder,
    firstPicks,
    colors,
    mainCards,
  });
}

// The contract fixes the order of pickOrder and firstPicks only. The other
// lists (players, each player's decks, colors, mainCards) are compared in a
// canonical order: players by userId, decks by draftId, colors by key,
// mainCards by cardKey.
export function normalizeStats(stats: GroupStats): GroupStats {
  const by =
    <T>(key: (item: T) => string) =>
    (a: T, b: T) =>
      compareText(key(a), key(b));
  return {
    players: [...stats.players]
      .map((p) => ({
        ...p,
        decks: [...p.decks].sort(by((d: DeckEntry) => d.draftId)),
      }))
      .sort(by((p: PlayerStats) => p.userId)),
    pickOrder: stats.pickOrder,
    firstPicks: stats.firstPicks,
    colors: [...stats.colors].sort(by((c: ColorStats) => c.colors)),
    mainCards: [...stats.mainCards].sort(by((c: MainCardStats) => c.cardKey)),
  };
}

export function sortedByKey<T>(
  items: readonly T[],
  key: (item: T) => string,
): T[] {
  return [...items].sort((a, b) => compareText(key(a), key(b)));
}
