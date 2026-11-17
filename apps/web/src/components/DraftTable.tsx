// The oval table of a started draft (M4-T3; requirements: Vista del tavolo;
// A-012, A-021, D-040, D-041). One seat per player around the oval: the
// own seat at the bottom, the others clockwise in seat
// order. A seat is lit while its player has packs in the queue and has a
// stack with one pack back per queued pack (D-063, A-063); while its pack
// is open, an amber ring around it empties with the pick timer (D-080).
// A seat is only the avatar: a tap opens a small bubble with the name and
// the turn (D-089, A-075), which closes by itself after 4 s (M10-T31-AC4). Players also get the
// pick line (D-075; the pack is at the centre) and the way to the pick
// screen. At the end players get their pool and deck, the admin the lists
// of everyone (M6-T4, D-042), every member the matches, the standings
// (M7-T4) and the replay (M8-T3).
// While the draft runs a player also opens the cards picked so far (D-049).
// The oval is anthracite with the planeswalker symbol at the centre (D-054).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { Link } from "wouter";
import {
  getTable,
  type DraftPlayer,
  type TableResponse,
  type TableSeat,
} from "../api";
import { displayName } from "../names";
import { remainingMs, timerRatio } from "../pick-timer";
import { useExpireOnUnauthorized } from "../session";
import {
  BUBBLE_CLOSE_MS,
  bubbleLines,
  bubblePlacement,
  directionSymbol,
  formatWait,
  isJustArrived,
  MAX_DRAWN_PACKS,
  packStackOffset,
  queuePhrase,
  seatPositions,
  type BubbleSide,
  type StackOffset,
} from "../table-layout";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";
import { Avatar } from "./Avatar";
import { InfoLine } from "./InfoLine";
import { MyCardsButton, PickedCardsDialog } from "./PickedCards";
import { PlaneswalkerSymbol } from "./PlaneswalkerSymbol";

type SeatNames = Map<number, { name: string; avatarUrl: string | null }>;

function seatNamesOf(players: DraftPlayer[] | null): SeatNames {
  const names: SeatNames = new Map();
  for (const player of players ?? []) {
    if (player.seatNo !== null) {
      names.set(player.seatNo, {
        name: displayName(player),
        avatarUrl: player.avatarUrl,
      });
    }
  }
  return names;
}

function seatName(names: SeatNames, seatNo: number): string {
  return names.get(seatNo)?.name ?? `Sedia ${seatNo + 1}`;
}

type SeatWait = {
  // How long the head pack has waited, from the server time.
  ageMs: number;
  // The wait in the accessible name: «ora», «5 min», «3 h», «2 g» (D-060).
  text: string;
  justArrived: boolean;
};

function waitOf(seat: TableSeat, now: number): SeatWait | null {
  if (!seat.lit || seat.headArrivedAt === null) {
    return null;
  }
  // Computed with the server time (D-041).
  const ageMs = Math.max(0, now - seat.headArrivedAt);
  return {
    ageMs,
    text: formatWait(ageMs),
    justArrived: isJustArrived(ageMs),
  };
}

// The state in the accessible name of a seat (D-060) and its queue (D-063):
// «di turno da 3 h, 2 pacchetti in coda», «ha scelto».
function seatState(wait: SeatWait | null, queueLength: number): string {
  if (wait === null) {
    return "ha scelto";
  }
  const turn = wait.justArrived
    ? "di turno: pacchetto appena arrivato"
    : `di turno da ${wait.text}`;
  return queueLength > 0 ? `${turn}, ${queuePhrase(queueLength)}` : turn;
}

// The amber ring around an avatar (M10-T23, D-080): full at the start of
// its pack's time (D-083), empties clockwise from 12 o'clock; nothing at zero or without a timer.
function seatRing(
  seat: TableSeat,
  now: number,
  startedAt: number,
  perfNow: number,
): ReactElement | null {
  if (
    seat.deadline === null ||
    seat.durationMs === null ||
    seat.deadline <= now
  ) {
    return null;
  }
  const ratio = timerRatio(
    remainingMs({ deadline: seat.deadline, now }, startedAt, perfNow),
    seat.durationMs,
  );
  if (ratio <= 0) {
    return null;
  }
  return (
    <svg
      className="seat-ring"
      viewBox="0 0 52 52"
      aria-hidden="true"
      data-testid="seat-timer-ring"
    >
      <circle
        cx={26}
        cy={26}
        r={23.5}
        fill="none"
        stroke="var(--color-timer)"
        strokeWidth={4}
        pathLength={100}
        strokeDasharray={`${ratio * 100} 100`}
        transform="rotate(-90 26 26)"
      />
    </svg>
  );
}

// The packs queued at a seat, drawn towards the table centre (D-063,
// A-063): one back per pack up to MAX_DRAWN_PACKS, then «+N». Nothing with
// an empty queue. The seat's accessible name already says the number.
function PackStack({
  seatNo,
  packs,
  offset,
}: {
  seatNo: number;
  packs: number;
  // From the seat centre (table-layout.ts, packStackOffset).
  offset: StackOffset;
}) {
  if (packs <= 0) {
    return null;
  }
  const drawn = Math.min(packs, MAX_DRAWN_PACKS);
  return (
    <span
      className="seat-packs"
      data-packs-of={seatNo}
      aria-hidden="true"
      style={{
        left: `calc(50% + ${offset.xPx}px)`,
        top: `calc(50% + ${offset.yPx}px)`,
      }}
    >
      {Array.from({ length: drawn }, (_, i) => (
        <span key={i} className="pack-back" data-pack-back="" />
      ))}
      {packs > drawn && <span className="pack-more">+{packs - drawn}</span>}
    </span>
  );
}

// The bubble a tap on a seat opens, anchored at the seat point (D-089).
// Not part of the accessibility tree: the seat's own name says the same.
function SeatBubble({
  seatNo,
  side,
  left,
  top,
  lines,
}: {
  seatNo: number;
  side: BubbleSide;
  left: number;
  top: number;
  lines: string[];
}) {
  return (
    <div
      className="seat-bubble"
      data-seat-bubble={seatNo}
      data-side={side}
      aria-hidden="true"
      style={{ left: `${left}%`, top: `${top}%` }}
    >
      {lines.map((line, i) => (
        <span key={i} className="seat-bubble-line">
          {line}
        </span>
      ))}
    </div>
  );
}

export function DraftTable({
  draftId,
  status,
  players,
  isAdmin,
}: {
  draftId: string;
  status: "running" | "done";
  // Null while the list is loading.
  players: DraftPlayer[] | null;
  isAdmin: boolean;
}) {
  const [table, setTable] = useState<TableResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [openSeat, setOpenSeat] = useState<number | null>(null);
  const [pickedOpen, setPickedOpen] = useState(false);
  // The monotonic reading when the latest /table answer came, and the
  // local one-second clock (M10-T23): never the phone's Date (D-041).
  const [startedAt, setStartedAt] = useState(() => performance.now());
  const [perfNow, setPerfNow] = useState(() => performance.now());
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins (polling, D-041).
  const ticket = useRef(0);

  const load = useCallback(() => {
    const mine = ++ticket.current;
    getTable(draftId).then(
      (view) => {
        if (ticket.current === mine) {
          const at = performance.now();
          setStartedAt(at);
          setPerfNow(at);
          setTable(view);
          setFailed(false);
        }
      },
      (reason: unknown) => {
        if (expireOn401(reason)) {
          return;
        }
        if (ticket.current === mine) {
          setFailed(true);
        }
      },
    );
  }, [draftId, expireOn401]);

  // Again when the draft ends: the last state of the table.
  useEffect(() => {
    load();
  }, [load, status]);

  // D-041: every 30 seconds and back in the foreground, also after the end.
  usePolling(load, POLL_INTERVAL_MS);

  // Ticks only while some seat has a running timer.
  const ticking =
    table !== null &&
    table.seats.some(
      (seat) => seat.deadline !== null && seat.deadline > table.now,
    );
  useEffect(() => {
    if (!ticking) {
      return;
    }
    const id = setInterval(() => setPerfNow(performance.now()), 1000);
    return () => clearInterval(id);
  }, [ticking, startedAt]);

  // While a bubble is open: it closes after BUBBLE_CLOSE_MS (restarted on
  // every opening), on a tap outside the seats and on Esc (A-076). A new
  // table answer does not touch it.
  useEffect(() => {
    if (openSeat === null) {
      return;
    }
    const close = (): void => setOpenSeat(null);
    const timer = setTimeout(close, BUBBLE_CLOSE_MS);
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-seat]") !== null) {
        return;
      }
      close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        close();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openSeat]);

  if (table === null) {
    return failed ? (
      <p role="alert" className="error">
        Non è stato possibile caricare il tavolo. Riprova più tardi.
      </p>
    ) : (
      <p className="muted">Caricamento del tavolo…</p>
    );
  }

  const names = seatNamesOf(players);
  const mySeatNo = table.me?.seatNo ?? null;
  const count = table.seats.length;
  const positions = seatPositions(count, mySeatNo);
  const done = table.status === "done";

  // The bubble of the open seat, next to its avatar (D-089).
  let bubble: ReactElement | null = null;
  const bubblePosition =
    openSeat === null
      ? undefined
      : positions.find((position) => position.seatNo === openSeat);
  const bubbleSeat = openSeat === null ? undefined : table.seats[openSeat];
  if (openSeat !== null && bubblePosition !== undefined && bubbleSeat) {
    const wait = waitOf(bubbleSeat, table.now);
    const lines = bubbleLines({
      name: seatName(names, openSeat),
      isMe: openSeat === mySeatNo,
      lit: wait !== null,
      ageMs: wait?.ageMs ?? null,
      queueLength: bubbleSeat.queueLength,
    });
    bubble = (
      <SeatBubble
        seatNo={openSeat}
        side={bubblePlacement(bubblePosition)}
        left={bubblePosition.leftPercent}
        top={bubblePosition.topPercent}
        lines={lines}
      />
    );
  }

  function toggle(seatNo: number): void {
    setOpenSeat((current) => (current === seatNo ? null : seatNo));
  }

  return (
    <section className="stack">
      <div role="group" aria-label="Tavolo" className="table">
        <div className="table-oval" data-testid="table-oval" />
        <div className="table-centre" aria-hidden="true">
          {!done && (
            <span className="table-direction">
              {directionSymbol(table.direction)}
            </span>
          )}
          <PlaneswalkerSymbol className="table-symbol" />
          <span>
            {done
              ? "Il draft è finito!"
              : `Pacchetto ${table.round} di ${table.totalRounds}`}
          </span>
        </div>
        {positions.map((position) => {
          const seat = table.seats[position.seatNo];
          if (seat === undefined) {
            return null;
          }
          const name = seatName(names, seat.seatNo);
          const wait = waitOf(seat, table.now);
          const isMe = seat.seatNo === mySeatNo;
          const state = seatState(wait, seat.queueLength);
          const label = `${name}${isMe ? " (tu)" : ""}, ${state}`;
          const style = {
            left: `${position.leftPercent}%`,
            top: `${position.topPercent}%`,
          };
          const ring = seatRing(seat, table.now, startedAt, perfNow);
          return (
            <button
              key={seat.seatNo}
              type="button"
              className="seat"
              data-seat={seat.seatNo}
              data-lit={seat.lit ? "true" : "false"}
              data-timer={ring === null ? "false" : "true"}
              aria-label={label}
              style={style}
              onClick={() => toggle(seat.seatNo)}
            >
              <span className="seat-avatar">
                <Avatar
                  name={name}
                  url={names.get(seat.seatNo)?.avatarUrl ?? null}
                />
                {ring}
              </span>
              <PackStack
                seatNo={seat.seatNo}
                packs={seat.queueLength}
                offset={packStackOffset(position)}
              />
            </button>
          );
        })}
        {bubble}
      </div>
      {table.me !== null && !done && <InfoLine info={table.me.info} />}
      {table.me === null ? (
        <p className="muted">Non giochi in questo draft.</p>
      ) : (
        <>
          {done ? (
            <>
              <Link href={`/d/${draftId}/pool`} className="button">
                Le tue carte
              </Link>
              <Link href={`/d/${draftId}/deck`} className="button">
                Costruisci il mazzo
              </Link>
            </>
          ) : (
            <>
              {/* Without a pack nothing more: the own seat is unlit (D-063). */}
              {table.me.info.packsInQueue > 0 && (
                <Link
                  href={`/d/${draftId}/pick`}
                  className="button button-primary"
                >
                  Scegli le carte
                </Link>
              )}
              <MyCardsButton
                count={table.me.info.cardsTaken}
                onOpen={() => setPickedOpen(true)}
              />
            </>
          )}
          {pickedOpen && (
            <PickedCardsDialog
              draftId={draftId}
              onClose={() => setPickedOpen(false)}
            />
          )}
        </>
      )}
      {/* M7-T4, M8-T3: every member reaches the matches, the standings
          and the replay (A-034). */}
      {done && (
        <>
          <Link href={`/d/${draftId}/matches`} className="button">
            Partite e classifica
          </Link>
          <Link href={`/d/${draftId}/replay`} className="button">
            Replay
          </Link>
        </>
      )}
      {/* D-042: an admin who plays sees the lists only at the end. */}
      {isAdmin && (done || table.me === null) && (
        <Link href={`/d/${draftId}/pools`} className="button">
          Liste di tutti
        </Link>
      )}
    </section>
  );
}
