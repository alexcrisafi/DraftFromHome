// Pick screen /d/:id/pick (M4-T4; requirements: Schermata del pick; design:
// Import del cubo > Immagini; A-011, D-023, D-040, D-041, D-053). The screen
// opens on the overview of the pack in hand. A tap on a card opens it alone,
// full width; from there the cards scroll one at a time with arrows and
// swipes. «Seleziona» / «Selezionata» go straight back to the overview. The
// player selects exactly n = picks_per_pass cards and confirms; «Conferma»
// stays at the bottom of the screen in both views. A 409 reloads the pack
// silently. The page reloads the pack every 30 seconds and back in the
// foreground. «Le mie carte (N)» opens the cards picked so far over the pack
// (D-049).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link, useLocation } from "wouter";
import {
  ApiError,
  getDraft,
  getPack,
  isApiError,
  postPick,
  type PackResponse,
  type User,
} from "../api";
import { CardImage } from "../components/CardImage";
import { LoginGate } from "../components/LoginGate";
import { MyCardsButton, PickedCardsDialog } from "../components/PickedCards";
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
          <p role="alert" className="error">
            Non è stato possibile caricare il pacchetto. Riprova più tardi.
          </p>
          <Link href={tableHref} className="text-link">
            Torna al tavolo
          </Link>
        </section>
      );
    case "not_found":
      return (
        <section className="stack">
          <h1>Draft non trovato</h1>
          <p>Il draft non esiste o non fai parte del suo gruppo.</p>
          <Link href="/" className="text-link">
            Torna ai tuoi gruppi
          </Link>
        </section>
      );
    case "not_player":
      return (
        <section className="stack">
          <h1>Non giochi in questo draft</h1>
          <p>Puoi seguire il draft dal tavolo.</p>
          <Link href={tableHref} className="text-link">
            Vai al tavolo
          </Link>
        </section>
      );
    case "done":
      return (
        <section className="stack">
          <h1>Il draft è finito</h1>
          <Link href={tableHref} className="text-link">
            Vai al tavolo
          </Link>
        </section>
      );
    case "waiting":
      return (
        <section className="stack">
          <h1>In attesa del prossimo pacchetto</h1>
          <p className="muted">
            Il pacchetto arriva quando chi ti precede ha scelto.
          </p>
          <Link href={tableHref} className="text-link">
            Torna al tavolo
          </Link>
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
  // The grid buttons by card, and the card to show again in the overview.
  const gridButtons = useRef(new Map<number, HTMLButtonElement>());
  const revealCard = useRef<number | null>(null);

  const at = Math.min(index, total - 1);
  const card = cards[at];

  const previous = useCallback(() => {
    setIndex((value) => Math.max(0, value - 1));
  }, []);
  const next = useCallback(() => {
    setIndex((value) => Math.min(total - 1, value + 1));
  }, [total]);

  // Arrow keys in the single view, not under the picked cards dialog.
  useEffect(() => {
    if (overview || pickedOpen) {
      return;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "ArrowLeft") {
        previous();
      } else if (event.key === "ArrowRight") {
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overview, pickedOpen, previous, next]);

  // Back on the overview after a selection: the card stays in sight.
  useEffect(() => {
    if (!overview || revealCard.current === null) {
      return;
    }
    gridButtons.current
      .get(revealCard.current)
      ?.scrollIntoView({ block: "nearest" });
    revealCard.current = null;
  }, [overview]);

  if (card === undefined) {
    return <p className="muted">Caricamento…</p>;
  }

  const isSelected = selected.includes(card.cardIdx);
  // With n = 1 a new choice replaces the old one; with n ≥ 2 the extra
  // cards stay unselectable until one is released.
  const full = selected.length >= needed;
  const toggleDisabled = busy || (!isSelected && full && needed > 1);

  function openCard(position: number): void {
    setIndex(position);
    setOverview(false);
    window.scrollTo(0, 0);
  }

  // Selects or unselects a card, then back to the overview (D-053).
  function toggle(cardIdx: number): void {
    setMessage(null);
    revealCard.current = cardIdx;
    setOverview(true);
    setSelected((current) => {
      if (current.includes(cardIdx)) {
        return current.filter((value) => value !== cardIdx);
      }
      if (needed === 1) {
        return [cardIdx];
      }
      return current.length >= needed ? current : [...current, cardIdx];
    });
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
          <h1 className="pick-title">{`Pacchetto ${pack.round} · Pick ${pack.pickNo}`}</h1>
          <Link href={`/d/${draftId}`} className="text-link pick-back">
            Torna al tavolo
          </Link>
        </div>
        <div className="pick-head-row">
          <p className="muted">{`Selezionate ${selected.length} di ${needed}`}</p>
          <MyCardsButton
            count={(seatPickNo - 1) * needed}
            onOpen={() => setPickedOpen(true)}
            compact
          />
        </div>
      </section>
      {pickedOpen && (
        <PickedCardsDialog
          draftId={draftId}
          onClose={() => setPickedOpen(false)}
        />
      )}

      {overview ? (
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
                  aria-label={chosen ? `${item.name}, selezionata` : item.name}
                  onClick={() => openCard(position)}
                >
                  <CardImage card={item} />
                </button>
              </li>
            );
          })}
        </ul>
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
              className={isSelected ? "button button-selected" : "button"}
              aria-pressed={isSelected}
              disabled={toggleDisabled}
              onClick={() => toggle(card.cardIdx)}
            >
              {isSelected ? "Selezionata" : "Seleziona"}
            </button>
            <button
              type="button"
              className="button pick-to-overview"
              onClick={() => setOverview(true)}
            >
              Torna alla vista d&apos;insieme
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
