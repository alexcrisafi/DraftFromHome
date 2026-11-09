// Pick screen /d/:id/pick (M4-T4; requirements: Schermata del pick; design:
// Import del cubo > Immagini; A-011, A-053, A-056, D-023, D-040, D-041,
// D-053, D-061). The screen opens on the overview of the pack in hand. A tap
// on a card selects it and the overview stays; a tap on a selected card opens
// it alone, full width; from there the cards scroll one at a time with arrows
// and swipes. «Seleziona» / «Deseleziona» go straight back to the overview,
// with the focus on that card. The player selects exactly n = picks_per_pass
// cards and confirms; «Conferma» stays at the bottom of the screen in both
// views. A 409 reloads the pack
// silently. The page reloads the pack every 30 seconds and back in the
// foreground. «Le mie carte (N)» opens the cards picked so far over the pack
// (D-049).
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useLocation } from "wouter";
import {
  ApiError,
  getDraft,
  getPack,
  isApiError,
  postPick,
  type PackResponse,
  type User,
} from "../api";
import { HomeBackLink, TableBackLink } from "../components/BackLink";
import { CardImage } from "../components/CardImage";
import { CloseButton } from "../components/CloseButton";
import { LoginGate } from "../components/LoginGate";
import { MyCardsButton, PickedCardsDialog } from "../components/PickedCards";
import { nextSelection } from "../pick-selection";
import { useExpireOnUnauthorized } from "../session";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";

// A horizontal move longer than this changes card.
export const SWIPE_THRESHOLD_PX = 50;

type PackBody = Extract<PackResponse, { seatPickNo: number }>;

type Screen =
  | { kind: "loading" }
  | { kind: "pack"; body: PackBody }
  | { kind: "waiting" }
  | { kind: "done" }
  | { kind: "not_player" }
  | { kind: "not_found" }
  | { kind: "error" };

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
        setScreen({ kind: "done" });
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
            setScreen({ kind: draft.status === "done" ? "done" : "waiting" });
          }
        },
        (reason: unknown) => {
          if (ticket.current === current && !handleError(reason)) {
            setScreen({ kind: "waiting" });
          }
        },
      );
    },
    [draftId, handleError],
  );

  const apply = useCallback(
    (body: PackResponse) => {
      const current = ++ticket.current;
      if (body.pack === null) {
        showNoPack(current);
        return;
      }
      setScreen({ kind: "pack", body });
    },
    [showNoPack],
  );

  const load = useCallback(() => {
    const current = ++ticket.current;
    getPack(draftId).then(
      (body) => {
        if (ticket.current !== current) {
          return;
        }
        if (body.pack === null) {
          showNoPack(current);
          return;
        }
        setScreen({ kind: "pack", body });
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
  }, [draftId, handleError, showNoPack]);

  useEffect(() => {
    load();
  }, [load]);

  const final =
    screen.kind === "done" ||
    screen.kind === "not_found" ||
    screen.kind === "not_player";
  usePolling(load, POLL_INTERVAL_MS, !final);

  switch (screen.kind) {
    case "loading":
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
    case "done":
      return (
        <section className="stack">
          <TableBackLink draftId={draftId} />
          <h1>Il draft è finito</h1>
        </section>
      );
    case "waiting":
      return (
        <section className="stack">
          <TableBackLink draftId={draftId} />
          <h1>In attesa del prossimo pacchetto</h1>
          <p className="muted">
            Il pacchetto arriva quando chi ti precede ha scelto.
          </p>
        </section>
      );
    case "pack":
      // A new pick starts on the overview, with nothing selected (D-053).
      return (
        <PackView
          key={screen.body.seatPickNo}
          draftId={draftId}
          body={screen.body}
          onPicked={apply}
          onReload={load}
          onError={handleError}
        />
      );
  }
}

function PackView({
  draftId,
  body,
  onPicked,
  onReload,
  onError,
}: {
  draftId: string;
  body: PackBody;
  onPicked: (body: PackResponse) => void;
  onReload: () => void;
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
        if (answer.pack === null) {
          // D-040: an empty answer is read again from /pack.
          onReload();
          return;
        }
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
