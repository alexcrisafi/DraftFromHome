// Pick screen /d/:id/pick (M4-T4; D-082: after a pick, to the table or the
// pool; a finished draft goes to the table; requirements: Schermata del pick; design:
// Import del cubo > Immagini; A-011, A-053, A-056, D-023, D-040, D-041,
// D-053, D-061). The screen opens on the overview of the pack in hand. A tap
// on a card selects it and the overview stays; a tap on a selected card opens
// it alone, full width; from there the cards scroll one at a time with arrows
// and swipes. «Seleziona» / «Deseleziona» go straight back to the overview,
// with the focus on that card. The player selects exactly n = picks_per_pass
// cards and confirms; «Conferma» stays at the bottom of the screen in both
// views. A 409 reloads the pack
// silently. The page checks the pack every 30 seconds and back in the
// foreground with GET /pack?peek=1, which never opens a pack (D-076). «Le mie carte (N)» opens the cards picked so far over the pack
// (D-049). M10-T9 (D-059): the pack in hand has a 15-minute timer, shown by
// a burning bar. At zero the page sends the complete selection (A-061) or
// asks for an autopick. After a pick the next pack opens only with «Apri il
// prossimo pacchetto». Only the page entry and that tap open a pack (D-076,
// M10-T9-AC25); a pack that arrives meanwhile waits behind the same button.
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useLocation } from "wouter";
import {
  ApiError,
  getDraft,
  getPack,
  isApiError,
  peekPack,
  postAutopick,
  postPick,
  type PackResponse,
  type PickedResponse,
  type User,
} from "../api";
import { HomeBackLink, TableBackLink } from "../components/BackLink";
import { CardImage } from "../components/CardImage";
import { CloseButton } from "../components/CloseButton";
import { LoginGate } from "../components/LoginGate";
import { MyCardsButton, PickedCardsDialog } from "../components/PickedCards";
import { PickTimerBar } from "../components/PickTimerBar";
import { nextSelection } from "../pick-selection";
import { remainingMs } from "../pick-timer";
import { useExpireOnUnauthorized } from "../session";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";

// A horizontal move longer than this changes card.
export const SWIPE_THRESHOLD_PX = 50;

type PackBody = Extract<PackResponse, { seatPickNo: number }>;

// The text after an autopick (D-059).
const AUTOPICKED_TEXT = "L'app ha scelto per te.";

type Screen =
  | { kind: "loading" }
  // After the last pick, while the draft status loads: no pack, no poll.
  | { kind: "leaving" }
  // `startedAt`: performance.now() when the answer came (M10-T9-AC23).
  | { kind: "pack"; body: PackBody; startedAt: number }
  // After a pick or an autopick: `queued` packs wait behind a button.
  // `peeked`: found by a peek, not after the user's own pick; the poll
  // goes on then (it was running), and still never opens the pack.
  | { kind: "picked"; queued: number; autopicked: boolean; peeked?: true }
  // Direct entry with no pack (D-082): the only waiting screen.
  | { kind: "waiting" }
  | { kind: "not_player" }
  | { kind: "not_found" }
  | { kind: "error" };

// M10-T9-AC31: a poll without a pack, this close before the local zero, is
// ignored: the zero still has to deliver its call.
const PEEK_ZERO_GRACE_MS = 5000;

type ZeroState = { inFlight: boolean; settled: boolean; fire: () => void };

// 409 codes after which the current pack is out of date (D-040).
const RELOAD_CODES: ReadonlySet<string> = new Set(["stale_pick", "no_pack"]);

export function PickPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/pick`}
        title="Draft"
        text="Entra con Discord per scegliere le tue carte."
      />
    );
  }
  return <PickScreen draftId={draftId} />;
}

function PickScreen({ draftId }: { draftId: string }) {
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const screenRef = useRef(screen);
  useEffect(() => {
    screenRef.current = screen;
  });
  // The call made at the zero (M10-T9-AC31): in flight, settled (answered
  // or failed) for this pick, and the way to fire it now.
  const zero = useRef<ZeroState>({
    inFlight: false,
    settled: false,
    fire: () => undefined,
  });
  const [, setLocation] = useLocation();
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins: an answer is used only when nothing newer came.
  const ticket = useRef(0);
  const tableHref = `/d/${draftId}`;

  // Errors that change the whole screen. Returns false for the others.
  const handleError = useCallback(
    (reason: unknown): boolean => {
      if (expireOn401(reason)) {
        return true;
      }
      if (!(reason instanceof ApiError)) {
        return false;
      }
      if (reason.status === 404) {
        setScreen({ kind: "not_found" });
        return true;
      }
      if (reason.status === 403) {
        setScreen({ kind: "not_player" });
        return true;
      }
      if (reason.status === 409 && reason.code === "draft_not_started") {
        setLocation(tableHref, { replace: true });
        return true;
      }
      if (reason.status === 409 && reason.code === "draft_done") {
        setLocation(tableHref, { replace: true });
        return true;
      }
      return false;
    },
    [expireOn401, setLocation, tableHref],
  );

  // Without a pack: the draft is over, or the next pack is on its way.
  const showNoPack = useCallback(
    (current: number) => {
      getDraft(draftId).then(
        (draft) => {
          if (ticket.current === current) {
            if (draft.status === "done") {
              setLocation(tableHref, { replace: true });
            } else {
              setScreen({ kind: "waiting" });
            }
          }
        },
        (reason: unknown) => {
          if (ticket.current === current && !handleError(reason)) {
            setScreen({ kind: "waiting" });
          }
        },
      );
    },
    [draftId, handleError, setLocation, tableHref],
  );

  // After «Conferma» or an autopick (D-059): with packs in the queue the
  // next one waits behind a button; without, the table, or the pool when the
  // draft is over (D-082).
  const showPicked = useCallback(
    (body: PickedResponse) => {
      ticket.current += 1;
      if (body.queued === 0) {
        const current = ticket.current;
        setScreen({ kind: "leaving" });
        getDraft(draftId).then(
          (draft) => {
            if (ticket.current === current) {
              setLocation(
                draft.status === "done" ? `${tableHref}/pool` : tableHref,
                { replace: true },
              );
            }
          },
          (reason: unknown) => {
            if (ticket.current === current && !handleError(reason)) {
              setLocation(tableHref, { replace: true });
            }
          },
        );
        return;
      }
      setScreen({
        kind: "picked",
        queued: body.queued,
        autopicked: body.picked.autopicked,
      });
    },
    [draftId, handleError, setLocation, tableHref],
  );

  const realign = useCallback((deadline: number, now: number) => {
    setScreen((previous) =>
      previous.kind === "pack"
        ? {
            kind: "pack",
            body: { ...previous.body, deadline, now },
            startedAt: performance.now(),
          }
        : previous,
    );
  }, []);

  // `peek`: read only (poll, foreground, reload); without it the answer may
  // open the head pack (page entry, «Apri il prossimo pacchetto»).
  const load = useCallback(
    (peek: boolean, keepNearZero = false) => {
      // A poll takes no ticket until its answer is used: an ignored poll must
      // not make a newer or in-flight load stale.
      let current = keepNearZero ? ticket.current : ++ticket.current;
      (peek ? peekPack : getPack)(draftId).then(
        (body) => {
          if (ticket.current !== current) {
            return;
          }
          if (body.pack === null) {
            // M10-T9-AC31: before the zero fires, or while its call is in
            // flight, the pack stays: the zero sends the selection or the
            // autopick. Once the call has settled, the answer applies.
            const shown = screenRef.current;
            if (
              keepNearZero &&
              body.picked === undefined &&
              shown.kind === "pack"
            ) {
              const left = remainingMs(
                { deadline: shown.body.deadline, now: shown.body.now },
                shown.startedAt,
                Math.max(performance.now(), shown.startedAt),
              );
              if (
                zero.current.inFlight ||
                (left <= PEEK_ZERO_GRACE_MS && !zero.current.settled)
              ) {
                if (left <= 0) {
                  // Do not wait for the next tick of the clock.
                  zero.current.fire();
                }
                return;
              }
            }
            if (keepNearZero) {
              current = ++ticket.current;
            }
            if (body.picked !== undefined) {
              // The pack was expired: the server picked for the player.
              showPicked(body);
              return;
            }
            if (body.queued !== undefined && body.queued > 0) {
              // A pack waits: it opens only with a tap (D-076).
              setScreen({
                kind: "picked",
                queued: body.queued,
                autopicked: false,
                peeked: true,
              });
              return;
            }
            showNoPack(current);
            return;
          }
          if (keepNearZero) {
            current = ++ticket.current;
          }
          setScreen({ kind: "pack", body, startedAt: performance.now() });
        },
        (reason: unknown) => {
          if (ticket.current !== current || handleError(reason)) {
            return;
          }
          // A failed poll keeps what is on screen.
          setScreen((previous) =>
            previous.kind === "loading" ? { kind: "error" } : previous,
          );
        },
      );
    },
    [draftId, handleError, showNoPack, showPicked],
  );

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(
    () => () => {
      // A late answer must not navigate after the user left.
      ticket.current += 1;
    },
    [],
  );

  const final =
    screen.kind === "not_found" ||
    screen.kind === "not_player" ||
    screen.kind === "leaving";
  // After a pick the poll stops behind the button (D-059); no poll ever
  // opens a pack (D-076).
  const nextPackWaits = screen.kind === "picked" && !screen.peeked;
  usePolling(
    () => load(true, true),
    POLL_INTERVAL_MS,
    !final && !nextPackWaits,
  );

  switch (screen.kind) {
    case "loading":
    case "leaving":
      return <p className="muted">Caricamento…</p>;
    case "error":
      return (
        <section className="stack">
          <TableBackLink draftId={draftId} />
          <p role="alert" className="error">
            Non è stato possibile caricare il pacchetto. Riprova più tardi.
          </p>
        </section>
      );
    case "not_found":
      return (
        <section className="stack">
          <HomeBackLink />
          <h1>Draft non trovato</h1>
          <p>Il draft non esiste o non fai parte del suo playgroup.</p>
        </section>
      );
    case "not_player":
      return (
        <section className="stack">
          <TableBackLink draftId={draftId} />
          <h1>Non giochi in questo draft</h1>
          <p>Puoi seguire il draft dal tavolo.</p>
        </section>
      );
    case "picked":
      return (
        <section className="stack">
          <TableBackLink draftId={draftId} />
          {screen.autopicked && <p>{AUTOPICKED_TEXT}</p>}
          <p>{`Hai un altro pacchetto (${String(screen.queued)} in coda).`}</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => load(false)}
          >
            Apri il prossimo pacchetto
          </button>
        </section>
      );
    case "waiting":
      return <WaitingView draftId={draftId} />;
    case "pack":
      // A new pick starts on the overview, with nothing selected (D-053).
      return (
        <PackView
          key={screen.body.seatPickNo}
          draftId={draftId}
          body={screen.body}
          startedAt={screen.startedAt}
          onPicked={showPicked}
          onRealign={realign}
          onReload={() => load(true)}
          zero={zero}
          onError={handleError}
        />
      );
  }
}

function WaitingView({ draftId }: { draftId: string }) {
  return (
    <section className="stack">
      <TableBackLink draftId={draftId} />
      <h1>In attesa del prossimo pacchetto</h1>
      <p className="muted">
        Il pacchetto arriva quando chi ti precede ha scelto.
      </p>
    </section>
  );
}

function PackView({
  draftId,
  body,
  startedAt,
  onPicked,
  onRealign,
  onReload,
  zero,
  onError,
}: {
  draftId: string;
  body: PackBody;
  startedAt: number;
  onPicked: (body: PickedResponse) => void;
  onRealign: (deadline: number, now: number) => void;
  onReload: () => void;
  zero: MutableRefObject<ZeroState>;
  onError: (reason: unknown) => boolean;
}) {
  const { seatPickNo, pack } = body;
  const cards = pack.cards;
  const total = cards.length;
  const needed = pack.picksPerPass;
  const [index, setIndex] = useState(0);
  // D-053: the overview first; polling keeps the view (same key).
  const [overview, setOverview] = useState(true);
  const [selected, setSelected] = useState<readonly number[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // The picked cards dialog: local, so index and selection survive it.
  const [pickedOpen, setPickedOpen] = useState(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  // The grid buttons by card, and the card to show and focus again in the
  // overview.
  const gridButtons = useRef(new Map<number, HTMLButtonElement>());
  const revealCard = useRef<number | null>(null);
  const hintId = useId();

  // The time left, from the server clock and the monotonic time since the
  // answer; ticks once a second (M10-T9-AC22, AC23).
  const [perfNow, setPerfNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setPerfNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const leftMs = remainingMs(
    { deadline: body.deadline, now: body.now },
    startedAt,
    Math.max(perfNow, startedAt),
  );

  // Sends the complete selection (A-061) or asks for the autopick.
  function expireNow(): void {
    if (busy) {
      return;
    }
    setBusy(true);
    setMessage(null);
    zero.current.inFlight = true;
    const done = (answer: PickedResponse): void => {
      zero.current.inFlight = false;
      zero.current.settled = true;
      setBusy(false);
      onPicked(answer);
    };
    const failed = (reason: unknown): void => {
      zero.current.inFlight = false;
      zero.current.settled = true;
      setBusy(false);
      if (onError(reason)) {
        return;
      }
      if (reason instanceof ApiError && reason.code === "timer_not_expired") {
        const { deadline, now } = reason.details;
        if (typeof deadline === "number" && typeof now === "number") {
          onRealign(deadline, now);
          return;
        }
      }
      if (reason instanceof ApiError && RELOAD_CODES.has(reason.code)) {
        onReload();
      }
      // Other errors: the next poll asks the server, which autopicks.
    };
    if (selected.length === needed) {
      postPick(draftId, { seatPickNo, cardIdxs: [...selected] }).then(
        done,
        failed,
      );
    } else {
      postAutopick(draftId, { seatPickNo }).then(done, failed);
    }
  }

  // The zero is handled once per alignment with the server.
  const zeroHandled = useRef(false);
  const expireRef = useRef(expireNow);
  useEffect(() => {
    expireRef.current = expireNow;
  });
  useEffect(() => {
    zeroHandled.current = false;
    zero.current.settled = false;
  }, [startedAt, zero]);
  const fireZero = useCallback(() => {
    if (zeroHandled.current) {
      return;
    }
    zeroHandled.current = true;
    expireRef.current();
  }, []);
  useEffect(() => {
    zero.current.fire = fireZero;
  }, [zero, fireZero]);
  useEffect(() => {
    if (leftMs <= 0) {
      fireZero();
    }
  }, [leftMs, fireZero]);

  const at = Math.min(index, total - 1);
  const card = cards[at];
  const shownIdx = card?.cardIdx;

  // Back to the overview, with the focus on `cardIdx` in the grid.
  const backToGrid = useCallback((cardIdx: number): void => {
    revealCard.current = cardIdx;
    setOverview(true);
  }, []);

  const previous = useCallback(() => {
    setIndex((value) => Math.max(0, value - 1));
  }, []);
  const next = useCallback(() => {
    setIndex((value) => Math.min(total - 1, value + 1));
  }, [total]);

  // Arrow keys and Esc in the single view, not under a dialog (the picked
  // cards, the menu): Esc closes the dialog first.
  useEffect(() => {
    if (overview || pickedOpen || shownIdx === undefined) {
      return;
    }
    const shown = shownIdx;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        if (document.querySelector("dialog[open]") === null) {
          backToGrid(shown);
        }
      } else if (event.key === "ArrowLeft") {
        previous();
      } else if (event.key === "ArrowRight") {
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overview, pickedOpen, shownIdx, backToGrid, previous, next]);

  // Back on the overview from the single view: the card that was on screen
  // stays in sight and takes the focus (M10-T11-AC7).
  useEffect(() => {
    if (!overview || revealCard.current === null) {
      return;
    }
    const target = gridButtons.current.get(revealCard.current);
    revealCard.current = null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [overview]);

  if (card === undefined) {
    return <p className="muted">Caricamento…</p>;
  }

  const isSelected = selected.includes(card.cardIdx);

  function openCard(position: number): void {
    setIndex(position);
    setOverview(false);
    window.scrollTo(0, 0);
  }

  // Selects a card (A-053, A-056); nothing goes to the server until
  // «Conferma».
  function select(cardIdx: number): void {
    if (busy) {
      return;
    }
    setMessage(null);
    setSelected((current) => nextSelection(current, cardIdx, needed));
  }

  function unselect(cardIdx: number): void {
    if (busy) {
      return;
    }
    setMessage(null);
    setSelected((current) => current.filter((value) => value !== cardIdx));
  }

  function confirm(): void {
    if (selected.length !== needed || busy) {
      return;
    }
    setBusy(true);
    setMessage(null);
    postPick(draftId, { seatPickNo, cardIdxs: [...selected] }).then(
      (answer) => {
        setBusy(false);
        // D-059: the answer has no cards, the next pack waits for its button.
        onPicked(answer);
      },
      (reason: unknown) => {
        setBusy(false);
        if (onError(reason)) {
          return;
        }
        if (reason instanceof ApiError && RELOAD_CODES.has(reason.code)) {
          // Picked elsewhere (another tab): show the current pack.
          onReload();
          return;
        }
        if (isApiError(reason, 400)) {
          setMessage("La scelta non è più valida: ricarico il pacchetto.");
          onReload();
          return;
        }
        setMessage(
          reason instanceof ApiError
            ? "Non è stato possibile confermare. Riprova."
            : "Connessione assente, riprova.",
        );
      },
    );
  }

  function onPointerDown(event: ReactPointerEvent): void {
    if (event.isPrimary) {
      swipeStart.current = { x: event.clientX, y: event.clientY };
    }
  }

  function onPointerUp(event: ReactPointerEvent): void {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (start === null || !event.isPrimary) {
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) {
        next();
      } else {
        previous();
      }
    }
  }

  return (
    <div className="pick">
      <section className="pick-head">
        <div className="pick-head-row">
          <TableBackLink draftId={draftId} />
          <MyCardsButton
            count={(seatPickNo - 1) * needed}
            onOpen={() => setPickedOpen(true)}
            compact
          />
        </div>
        {/* Below the back link, which stays at the top (M10-T15-AC15). */}
        <PickTimerBar leftMs={leftMs} totalMs={body.durationMs} />
        <div className="pick-head-row">
          <h1 className="pick-title">{`Pacchetto ${pack.round} · Pick ${pack.pickNo}`}</h1>
          {!overview && (
            <CloseButton
              label="Chiudi la carta"
              onClick={() => backToGrid(card.cardIdx)}
            />
          )}
        </div>
        <p className="muted">{`Selezionate ${selected.length} di ${needed}`}</p>
      </section>
      {pickedOpen && (
        <PickedCardsDialog
          draftId={draftId}
          onClose={() => setPickedOpen(false)}
        />
      )}

      {overview ? (
        <>
          <span id={hintId} className="visually-hidden">
            Tocca di nuovo per vederla a schermo intero
          </span>
          <ul className="card-grid">
            {cards.map((item, position) => {
              const chosen = selected.includes(item.cardIdx);
              return (
                <li key={item.cardIdx}>
                  <button
                    type="button"
                    ref={(element) => {
                      if (element === null) {
                        gridButtons.current.delete(item.cardIdx);
                      } else {
                        gridButtons.current.set(item.cardIdx, element);
                      }
                    }}
                    className={
                      chosen ? "card-grid-item is-selected" : "card-grid-item"
                    }
                    data-selected={chosen ? "true" : "false"}
                    aria-label={
                      chosen ? `${item.name}, selezionata` : item.name
                    }
                    aria-describedby={chosen ? hintId : undefined}
                    onClick={() => {
                      // D-061: the first tap selects, a tap on a selected
                      // card opens it full screen.
                      if (chosen) {
                        openCard(position);
                      } else {
                        select(item.cardIdx);
                      }
                    }}
                  >
                    <CardImage card={item} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <>
          <div
            data-testid="card-frame"
            className={isSelected ? "card-frame is-selected" : "card-frame"}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              swipeStart.current = null;
            }}
          >
            <CardImage key={card.cardIdx} card={card} />
          </div>
          <div className="pick-nav">
            <button
              type="button"
              className="button"
              aria-label="Carta precedente"
              disabled={at === 0}
              onClick={previous}
            >
              ‹
            </button>
            <span className="pick-counter">{`${at + 1} / ${total}`}</span>
            <button
              type="button"
              className="button"
              aria-label="Carta successiva"
              disabled={at === total - 1}
              onClick={next}
            >
              ›
            </button>
          </div>
          <div className="pick-actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                if (isSelected) {
                  unselect(card.cardIdx);
                } else {
                  select(card.cardIdx);
                }
                backToGrid(card.cardIdx);
              }}
            >
              {isSelected ? "Deseleziona" : "Seleziona"}
            </button>
          </div>
        </>
      )}

      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
      <div className="confirm-bar" data-testid="confirm-bar">
        <button
          type="button"
          className="button button-primary"
          disabled={busy || selected.length !== needed}
          onClick={confirm}
        >
          Conferma
        </button>
      </div>
    </div>
  );
}
