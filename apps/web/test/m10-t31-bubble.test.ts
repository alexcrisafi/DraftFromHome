import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUBBLE_CLOSE_MS,
  bubbleLines,
  bubblePlacement,
  formatWait,
  isJustArrived,
  seatPositions,
  type BubbleSide,
  type SeatPosition,
} from "../src/table-layout.ts";

// Acceptance tests for M10-T31, unit part: the bubble that a tap on a seat
// opens (D-089, A-075, A-076; M10-T31-AC2, AC3, AC4, AC6).
//
// Contract of apps/web/src/table-layout.ts (pure, no clock of its own):
// - bubbleLines({ name, isMe, lit, ageMs, queueLength }): string[], the
//   lines of the bubble, in order.
//   - The first line is the name, «Tu» on the own seat (isMe).
//   - A lit seat has a second line: «di turno da <formatWait(ageMs)> · N in
//     coda», or under a minute (isJustArrived) «pacchetto appena arrivato ·
//     N in coda». «· N in coda» is always there, also with 1 (A-075).
//   - An unlit seat has only the first line.
//   - ageMs: number | null, the age of the head pack from the server time
//     (D-041, D-060), null when the seat has no head pack.
// - type BubbleSide = "left" | "right" | "above" | "below".
// - bubblePlacement(position: SeatPosition): BubbleSide, where the bubble
//   opens from the seat point: a seat on the right half of the table opens
//   to the left, one on the left half to the right, one in the middle
//   towards the table centre (above from the bottom, below from the top).
// - BUBBLE_CLOSE_MS = 4000: the bubble closes by itself 4 s after it opens.
//
// UI contract: apps/web/e2e/m10-t31-seat-bubble.dev.spec.ts.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("M10-T31 bubble lines", () => {
  it("M10-T31-AC2: a lit seat reads its name, then «di turno da 3 h · 2 in coda»", () => {
    expect(
      bubbleLines({
        name: "Marco",
        isMe: false,
        lit: true,
        ageMs: 3 * HOUR,
        queueLength: 2,
      }),
    ).toEqual(["Marco", "di turno da 3 h · 2 in coda"]);
  });

  it("M10-T31-AC2: under a minute the second line is «pacchetto appena arrivato · 1 in coda» («· 1 in coda» too, A-075)", () => {
    for (const ageMs of [0, 10 * SECOND, MINUTE - 1]) {
      expect(
        bubbleLines({
          name: "Marco",
          isMe: false,
          lit: true,
          ageMs,
          queueLength: 1,
        }),
        `age ${ageMs} ms`,
      ).toEqual(["Marco", "pacchetto appena arrivato · 1 in coda"]);
    }
  });

  it("M10-T31-AC2: from one minute the wait reads as on the seat (D-060): «1 min», «59 min», «2 g»", () => {
    const line = (ageMs: number, queueLength: number): string[] =>
      bubbleLines({ name: "Ada", isMe: false, lit: true, ageMs, queueLength });
    expect(line(MINUTE, 1)).toEqual(["Ada", "di turno da 1 min · 1 in coda"]);
    expect(line(59 * MINUTE + 59 * SECOND, 3)).toEqual([
      "Ada",
      "di turno da 59 min · 3 in coda",
    ]);
    expect(line(2 * DAY + 3 * HOUR, 5)).toEqual([
      "Ada",
      "di turno da 2 g · 5 in coda",
    ]);
  });

  it("M10-T31-AC2: an unlit seat shows only the name", () => {
    expect(
      bubbleLines({
        name: "Marco",
        isMe: false,
        lit: false,
        ageMs: null,
        queueLength: 0,
      }),
    ).toEqual(["Marco"]);
  });

  it("M10-T31-AC2: property: a lit seat has two lines, the second built from formatWait and the queue", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 32 }),
        fc.integer({ min: 0, max: 30 * DAY }),
        fc.integer({ min: 1, max: 40 }),
        (name, ageMs, queueLength) => {
          const lines = bubbleLines({
            name,
            isMe: false,
            lit: true,
            ageMs,
            queueLength,
          });
          const turn = isJustArrived(ageMs)
            ? "pacchetto appena arrivato"
            : `di turno da ${formatWait(ageMs)}`;
          expect(lines).toEqual([name, `${turn} · ${queueLength} in coda`]);
        },
      ),
    );
  });

  it("M10-T31-AC3: the own seat reads «Tu» instead of the name, with the same second line", () => {
    expect(
      bubbleLines({
        name: "Crispy",
        isMe: true,
        lit: true,
        ageMs: 3 * HOUR,
        queueLength: 2,
      }),
    ).toEqual(["Tu", "di turno da 3 h · 2 in coda"]);
    expect(
      bubbleLines({
        name: "Crispy",
        isMe: true,
        lit: true,
        ageMs: 5 * SECOND,
        queueLength: 1,
      }),
    ).toEqual(["Tu", "pacchetto appena arrivato · 1 in coda"]);
    expect(
      bubbleLines({
        name: "Crispy",
        isMe: true,
        lit: false,
        ageMs: null,
        queueLength: 0,
      }),
    ).toEqual(["Tu"]);
  });
});

describe("M10-T31 bubble timer", () => {
  it("M10-T31-AC4: the bubble closes by itself after 4 seconds", () => {
    expect(BUBBLE_CLOSE_MS).toBe(4_000);
  });
});

// The side the AC asks for: right half → left, left half → right, middle →
// towards the centre. Seats on the vertical axis sit exactly at 50%.
function expectedSide(position: SeatPosition): BubbleSide {
  if (position.leftPercent > 50.5) {
    return "left";
  }
  if (position.leftPercent < 49.5) {
    return "right";
  }
  return position.topPercent > 50 ? "above" : "below";
}

describe("M10-T31 bubble placement", () => {
  it("M10-T31-AC6: with 8 players the right seats open to the left, the left ones to the right, bottom above, top below", () => {
    // Seat 0 at the bottom, the others clockwise (D-041).
    const sides = seatPositions(8, 0).map((position) =>
      bubblePlacement(position),
    );
    expect(sides).toEqual([
      "above",
      "right",
      "right",
      "right",
      "below",
      "left",
      "left",
      "left",
    ]);
  });

  it("M10-T31-AC6: for 2 to 8 players and any own seat every bubble opens towards the inside of the table", () => {
    for (let count = 2; count <= 8; count += 1) {
      for (let me = 0; me < count; me += 1) {
        for (const position of seatPositions(count, me)) {
          expect(
            bubblePlacement(position),
            `${count} players, me ${me}, seat ${position.seatNo} at ${position.leftPercent.toFixed(1)}%, ${position.topPercent.toFixed(1)}%`,
          ).toBe(expectedSide(position));
        }
      }
    }
    // A member who does not play: seat 0 at the bottom.
    for (const position of seatPositions(5, null)) {
      expect(bubblePlacement(position)).toBe(expectedSide(position));
    }
  });

  it("M10-T31-AC6: points clearly on one side follow the side, whatever their height", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 62, max: 100, noNaN: true }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        (left, top) => {
          expect(
            bubblePlacement({ seatNo: 0, leftPercent: left, topPercent: top }),
          ).toBe("left");
          expect(
            bubblePlacement({
              seatNo: 0,
              leftPercent: 100 - left,
              topPercent: top,
            }),
          ).toBe("right");
        },
      ),
    );
  });
});
