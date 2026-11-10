import { pickTimerMs, type DraftConfig } from "@mtg-draft/engine";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { TestUser } from "./helpers/auth";
import {
  TRI,
  at,
  call,
  draftPath,
  okJson,
  setupPoolDraft,
  type CardView,
  type PoolFixture,
} from "./helpers/pool-fixture";
import { writeTimer } from "./helpers/timer-seed";

// Acceptance tests for M10-T9 part d, server side of M10-T9-AC28: GET /table
// gives, for every seat with its pack open, the deadline of that pack, never
// its cards (D-059, D-060, D-033).
//
// Contract (field name chosen by the test author, the card only says «la
// scadenza»): every seat of GET /table has `deadline: number | null`.
// - The seat's head pack is open (draft_players.open_pick_no = the seat's
//   next seatPickNo and opened_at NOT NULL): deadline = opened_at +
//   pickTimerMs(cards of that pack) (M10-T26), the same value GET /pack
//   gave to the player.
// - Otherwise (never opened, picked, a timer left over from a pack already
//   picked, no pack): null.
// - The body never holds the cards of the open pack.
// Every member of the playgroup sees the same deadlines (players and the
// member without a seat).
//
// D1 is isolated per file, not per test (D-019): every fixture has its own
// tag in the user names.

const PREFIX = "m10t9d";
const MINUTE = 60_000;

type OpenPackBody = {
  seatPickNo: number;
  pack: {
    round: number;
    pickNo: number;
    picksPerPass: number;
    cards: CardView[];
  };
  openedAt: number;
  deadline: number;
  now: number;
};

type TableSeat = {
  seatNo: number;
  queueLength: number;
  cardsTaken: number;
  lit: boolean;
  headArrivedAt: number | null;
  deadline?: number | null;
};

type TableBody = {
  status: "running" | "done";
  seats: TableSeat[];
  now: number;
};

function setup(tag: string, config: DraftConfig = TRI): Promise<PoolFixture> {
  return setupPoolDraft(PREFIX, tag, config);
}

async function openPack(
  user: TestUser,
  draftId: string,
): Promise<OpenPackBody> {
  const body = await okJson<OpenPackBody | { pack: null }>(
    await call(user, draftPath(draftId, "/pack")),
    "GET /pack",
  );
  if (body.pack === null) {
    throw new Error("GET /pack: expected a pack");
  }
  return body as OpenPackBody;
}

async function getTable(user: TestUser, draftId: string): Promise<TableBody> {
  return okJson<TableBody>(
    await call(user, draftPath(draftId, "/table")),
    "GET /table",
  );
}

function seatAt(table: TableBody, seatNo: number): TableSeat {
  const seat = table.seats.find((item) => item.seatNo === seatNo);
  if (seat === undefined) {
    throw new Error(`GET /table: no seat ${String(seatNo)}`);
  }
  return seat;
}

// The deadline field of a seat: present on every seat, a number or null.
function deadlineOf(table: TableBody, seatNo: number): number | null {
  const seat = seatAt(table, seatNo);
  expect(seat, `seat ${String(seatNo)} has a deadline field`).toHaveProperty(
    "deadline",
  );
  return seat.deadline ?? null;
}

async function setTimer(
  f: PoolFixture,
  seatNo: number,
  openPickNo: number | null,
  openedAt: number | null,
): Promise<void> {
  await writeTimer(env.DB, f.draftId, seatNo, openPickNo, openedAt);
}

function expectNoCardsOf(body: unknown, cards: readonly CardView[]): void {
  const text = JSON.stringify(body);
  for (const card of cards) {
    expect(text, `card «${card.name}» in GET /table`).not.toContain(card.name);
  }
  expect(text).not.toMatch(/"cards"|"cardIdx"|"cardIdxs"|"pack"\s*:/);
}

describe("M10-T9-AC28 deadline of the open pack on GET /table", () => {
  it("M10-T9-AC28: a seat with its pack open has deadline = openedAt + pickTimerMs(cards), the deadline of GET /pack; the seats without an open pack have null", async () => {
    const f = await setup("open");
    const opener = at(f.players, 0);
    const before = await getTable(at(f.players, 1), f.draftId);
    for (const seat of before.seats) {
      expect(
        deadlineOf(before, seat.seatNo),
        `seat ${String(seat.seatNo)} before`,
      ).toBeNull();
    }

    const opened = await openPack(opener, f.draftId);
    expect(opened.deadline).toBe(
      opened.openedAt + pickTimerMs(opened.pack.cards.length),
    );

    // Seen by another player, by the opener and by the member without a
    // seat: the same deadline for seat 0, null for the others.
    for (const viewer of [at(f.players, 1), opener, f.member]) {
      const table = await getTable(viewer, f.draftId);
      expect(deadlineOf(table, 0)).toBe(opened.deadline);
      expect(deadlineOf(table, 1)).toBeNull();
      expect(deadlineOf(table, 2)).toBeNull();
      expect(typeof table.now).toBe("number");
      expect(table.now).toBeLessThan(opened.deadline);
      expectNoCardsOf(table, opened.pack.cards);
    }
  });

  it("M10-T9-AC28: after the pick the deadline goes back to null", async () => {
    const f = await setup("picked");
    const player = at(f.players, 2);
    const opened = await openPack(player, f.draftId);
    expect(deadlineOf(await getTable(player, f.draftId), 2)).toBe(
      opened.deadline,
    );

    await okJson(
      await call(player, draftPath(f.draftId, "/picks"), {
        method: "POST",
        json: {
          seatPickNo: opened.seatPickNo,
          cardIdxs: opened.pack.cards
            .slice(0, f.config.picksPerPass)
            .map((card) => card.cardIdx),
        },
      }),
      "POST /picks",
    );
    const after = await getTable(player, f.draftId);
    expect(deadlineOf(after, 2)).toBeNull();
    expectNoCardsOf(after, opened.pack.cards);
  });

  it("M10-T9-AC28: a timer left over from a pack already picked gives no deadline", async () => {
    const f = await setup("stale");
    const player = at(f.players, 1);
    const opened = await openPack(player, f.draftId);
    await okJson(
      await call(player, draftPath(f.draftId, "/picks"), {
        method: "POST",
        json: {
          seatPickNo: opened.seatPickNo,
          cardIdxs: opened.pack.cards
            .slice(0, f.config.picksPerPass)
            .map((card) => card.cardIdx),
        },
      }),
      "POST /picks",
    );
    // The old timer is written back by hand: open_pick_no of the pack just
    // picked, opened_at a minute ago.
    await setTimer(f, 1, opened.seatPickNo, Date.now() - MINUTE);
    const table = await getTable(at(f.players, 0), f.draftId);
    expect(deadlineOf(table, 1)).toBeNull();
  });

  it("M10-T9-AC28: the deadline follows opened_at of the server, for every seat that opened its pack", async () => {
    const f = await setup("several");
    const openedAt = Date.now() - 3 * MINUTE;
    // Seats 0 and 2 opened their first pack (5 cards: 5 minutes, M10-T26)
    // three minutes ago.
    await setTimer(f, 0, 1, openedAt);
    await setTimer(f, 2, 1, openedAt + 1000);
    const table = await getTable(f.member, f.draftId);
    expect(deadlineOf(table, 0)).toBe(openedAt + pickTimerMs(TRI.packSize));
    expect(deadlineOf(table, 1)).toBeNull();
    expect(deadlineOf(table, 2)).toBe(
      openedAt + 1000 + pickTimerMs(TRI.packSize),
    );
  });
});
