// The oval table of a started draft (M4-T3; requirements: Vista del tavolo;
// A-012, A-021, D-040, D-041). One seat per player around the oval: the
// own seat at the bottom, the others clockwise in seat order. A seat is lit
// while its player has packs in the queue and then always shows the wait
// («ora», «3 h», D-060), computed with the server time. A tap on a seat
// opens its detail: whose turn it is, since when and when the pack arrived
// in the user's time zone (A-055). Players
// also get the info bar and the way to the pick screen. At the end players
// get their pool and deck, the admin the lists of everyone (M6-T4, D-042),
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
import { useExpireOnUnauthorized } from "../session";
import {
  arrivalPhrase,
  directionSymbol,
  formatWait,
  isJustArrived,
  nextSeat,
  seatPositions,
} from "../table-layout";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";
import { Avatar } from "./Avatar";
import { InfoBar } from "./InfoBar";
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

// The state in the accessible name of a seat (D-060).
function seatState(wait: SeatWait | null): string {
  if (wait === null) {
    return "ha scelto";
  }
  return wait.justArrived
    ? "di turno: pacchetto appena arrivato"
    : `di turno da ${wait.text}`;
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
          const state = seatState(wait);
          return (
            <button
              key={seat.seatNo}
              type="button"
              className="seat"
              data-seat={seat.seatNo}
              data-lit={seat.lit ? "true" : "false"}
              aria-expanded={expanded}
              aria-controls={expanded ? SEAT_DETAIL_ID : undefined}
              aria-label={`${name}${isMe ? " (tu)" : ""}, ${state}`}
              style={{
                left: `${position.leftPercent}%`,
                top: `${position.topPercent}%`,
              }}
              onClick={() => toggle(seat.seatNo)}
            >
              <span className="seat-avatar">
                <Avatar name={name} />
                {isMe && <span className="seat-me">tu</span>}
              </span>
              <span className="seat-name">{name}</span>
              <span className="seat-wait">{wait?.text}</span>
            </button>
          );
        })}
      </div>
      {detailSeat !== undefined && (
        <SeatDetail
          seat={detailSeat}
          name={seatName(names, detailSeat.seatNo)}
          isMe={detailSeat.seatNo === mySeatNo}
          now={table.now}
          timeZone={user.timezone}
        />
      )}
      {table.me === null ? (
        <p className="muted">Non giochi in questo draft.</p>
      ) : (
        <>
          <InfoBar
            info={table.me.info}
            towards={seatName(
              names,
              nextSeat(table.me.seatNo, table.me.info.direction, count),
            )}
          />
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
              {table.me.info.packsInQueue > 0 ? (
                <Link
                  href={`/d/${draftId}/pick`}
                  className="button button-primary"
                >
                  Scegli le carte
                </Link>
              ) : (
                <p className="muted">In attesa di un pacchetto</p>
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

function SeatDetail({
  seat,
  name,
  isMe,
  now,
  timeZone,
}: {
  seat: TableSeat;
  name: string;
  isMe: boolean;
  now: number;
  timeZone: string;
}) {
  const wait = waitOf(seat, now);
  // The own seat reads «Tocca a te …» (A-055).
  const who = isMe ? "te" : name;
  return (
    <div id={SEAT_DETAIL_ID} className="seat-detail stack-tight">
      <p className="list-title">
        {name}
        {isMe && " (tu)"}
      </p>
      {wait === null ? (
        <p className="muted">Nessun pacchetto da scegliere.</p>
      ) : (
        // One line per fact of the turn; M10-T9 adds the time left (D-059).
        <p>{turnText(who, wait, now, timeZone)}</p>
      )}
      <p className="muted">
        Pacchetti in coda: {seat.queueLength} · Carte prese: {seat.cardsTaken}
      </p>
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
