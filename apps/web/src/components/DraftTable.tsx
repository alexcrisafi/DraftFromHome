// The oval table of a started draft (M4-T3; requirements: Vista del tavolo;
// A-012, A-021, D-040, D-041). One seat per player around the oval: the
// own seat at the bottom, named «Crispy (tu)», the others clockwise in seat
// order. A seat is lit while its player has packs in the queue and then
// always shows the wait («ora», «3 h», D-060), computed with the server
// time, and a stack with one pack back per queued pack (D-063, A-063). A
// tap on another seat opens its detail: whose turn it is, since when, when
// the pack arrived in the user's time zone (A-055) and the packs in the
// queue. The own seat is not interactive (D-063). Players also get the pick
// line (D-075; the pack is at the centre) and the way to the pick screen.
// At the end players get their pool and deck, the admin the lists of everyone (M6-T4, D-042),
// every member the matches, the standings (M7-T4) and the replay (M8-T3).
// While the draft runs a player also opens the cards picked so far (D-049).
// The oval is anthracite with the planeswalker symbol at the centre (D-054).
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  getTable,
  type DraftPlayer,
  type TableResponse,
  type TableSeat,
  type User,
} from "../api";
import { displayName } from "../names";
import { minutesLeft } from "../pick-timer";
import { useExpireOnUnauthorized } from "../session";
import {
  arrivalPhrase,
  directionSymbol,
  formatWait,
  isJustArrived,
  MAX_DRAWN_PACKS,
  packStackOffset,
  queuePhrase,
  seatPositions,
  type StackOffset,
} from "../table-layout";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";
import { Avatar } from "./Avatar";
import { InfoLine } from "./InfoLine";
import { MyCardsButton, PickedCardsDialog } from "./PickedCards";
import { PlaneswalkerSymbol } from "./PlaneswalkerSymbol";

const SEAT_DETAIL_ID = "seat-detail";

type SeatNames = Map<number, string>;

function seatNamesOf(players: DraftPlayer[] | null): SeatNames {
  const names: SeatNames = new Map();
  for (const player of players ?? []) {
    if (player.seatNo !== null) {
      names.set(player.seatNo, displayName(player));
    }
  }
  return names;
}

function seatName(names: SeatNames, seatNo: number): string {
  return names.get(seatNo) ?? `Sedia ${seatNo + 1}`;
}

type SeatWait = {
  // When the head pack arrived, server time.
  arrivedAt: number;
  // The text under the seat: «ora», «5 min», «3 h», «2 g» (D-060).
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
    arrivedAt: seat.headArrivedAt,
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

export function DraftTable({
  draftId,
  status,
  players,
  user,
  isAdmin,
}: {
  draftId: string;
  status: "running" | "done";
  // Null while the list is loading.
  players: DraftPlayer[] | null;
  user: User;
  isAdmin: boolean;
}) {
  const [table, setTable] = useState<TableResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [openSeat, setOpenSeat] = useState<number | null>(null);
  const [pickedOpen, setPickedOpen] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins (polling, D-041).
  const ticket = useRef(0);

  const load = useCallback(() => {
    const mine = ++ticket.current;
    getTable(draftId).then(
      (view) => {
        if (ticket.current === mine) {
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
  const detailSeat =
    openSeat === null
      ? undefined
      : table.seats.find((seat) => seat.seatNo === openSeat);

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
              ? "Draft finito"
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
          const expanded = openSeat === seat.seatNo;
          const state = seatState(wait, seat.queueLength);
          const label = `${name}${isMe ? " (tu)" : ""}, ${state}`;
          const style = {
            left: `${position.leftPercent}%`,
            top: `${position.topPercent}%`,
          };
          // The own seat is a group named by its aria-label: its visible
          // name and wait are hidden, so a screen reader reads them once.
          const ownHidden = isMe ? true : undefined;
          const content = (
            <>
              <span className="seat-avatar">
                <Avatar name={name} />
              </span>
              <span className="seat-name" aria-hidden={ownHidden}>
                <span className="seat-name-text">{name}</span>
                {isMe && (
                  <>
                    {" "}
                    <span className="seat-you">(tu)</span>
                  </>
                )}
              </span>
              <span className="seat-wait" aria-hidden={ownHidden}>
                {wait?.text}
              </span>
              <PackStack
                seatNo={seat.seatNo}
                packs={seat.queueLength}
                offset={packStackOffset(position)}
              />
            </>
          );
          // The own seat opens nothing (D-063): the same facts are under
          // the table.
          return isMe ? (
            <div
              key={seat.seatNo}
              role="group"
              className="seat"
              data-seat={seat.seatNo}
              data-lit={seat.lit ? "true" : "false"}
              aria-label={label}
              style={style}
            >
              {content}
            </div>
          ) : (
            <button
              key={seat.seatNo}
              type="button"
              className="seat"
              data-seat={seat.seatNo}
              data-lit={seat.lit ? "true" : "false"}
              aria-expanded={expanded}
              aria-controls={expanded ? SEAT_DETAIL_ID : undefined}
              aria-label={label}
              style={style}
              onClick={() => toggle(seat.seatNo)}
            >
              {content}
            </button>
          );
        })}
      </div>
      {table.me !== null && <InfoLine info={table.me.info} />}
      {detailSeat !== undefined && detailSeat.seatNo !== mySeatNo && (
        <SeatDetail
          seat={detailSeat}
          name={seatName(names, detailSeat.seatNo)}
          now={table.now}
          timeZone={user.timezone}
        />
      )}
      {table.me === null ? (
        <p className="muted">Non giochi in questo draft.</p>
      ) : (
        <>
          {done ? (
            <>
              <p>Il draft è finito.</p>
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
      {table.me === null && done && <p>Il draft è finito.</p>}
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

// The detail of another seat (the own seat has none, D-063).
function SeatDetail({
  seat,
  name,
  now,
  timeZone,
}: {
  seat: TableSeat;
  name: string;
  now: number;
  timeZone: string;
}) {
  const wait = waitOf(seat, now);
  // D-059: the time left of the open pack, only while there is some.
  const minutes = seat.deadline === null ? 0 : minutesLeft(seat.deadline - now);
  return (
    <div id={SEAT_DETAIL_ID} className="seat-detail stack-tight">
      <p className="list-title">{name}</p>
      {wait === null ? (
        <p className="muted">Nessun pacchetto da scegliere.</p>
      ) : (
        // One line per fact of the turn; M10-T9 adds the time left (D-059).
        <p>{turnText(name, wait, now, timeZone)}</p>
      )}
      {minutes > 0 && <p>{`${String(minutes)} min rimasti per scegliere`}</p>}
      <p className="muted">{`Pacchetti in coda: ${seat.queueLength}`}</p>
    </div>
  );
}

// «Tocca a Marco da 3 h (pacchetto arrivato alle 14:32).» or, under a
// minute, «Tocca a Marco: pacchetto appena arrivato.» (D-060, A-055).
function turnText(
  who: string,
  wait: SeatWait,
  now: number,
  timeZone: string,
): string {
  if (wait.justArrived) {
    return `Tocca a ${who}: pacchetto appena arrivato.`;
  }
  const arrival = arrivalPhrase(wait.arrivedAt, now, timeZone);
  return `Tocca a ${who} da ${wait.text} (pacchetto arrivato ${arrival}).`;
}
