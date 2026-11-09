// The cards picked so far, during the draft (D-049; M4-T4-AC7..9,
// M4-T3-AC7). A button «Le mie carte (N)» opens a full-screen modal dialog
// over the current page: the caller's pool from GET /pool, ordered by colour
// and cost (A-023), as a grid of images (D-024: the same rules as the pick)
// or as a compact list with name and cost. The X «Chiudi le mie carte»
// (D-073) and Esc close it; the page behind keeps its state.
import { useEffect, useId, useRef, useState } from "react";
import { getPool, isApiError } from "../api";
import { sortPool } from "../pool-sort";
import { useExpireOnLoadError } from "../session";
import { useLoad } from "../use-load";
import { CardImage } from "./CardImage";
import { CardSummary } from "./CardSummary";
import { CloseButton } from "./CloseButton";

// `compact`: the small variant, for a row next to other text.
export function MyCardsButton({
  count,
  onOpen,
  compact = false,
}: {
  count: number;
  onOpen: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      className={compact ? "button button-small" : "button"}
      onClick={onOpen}
    >
      {`Le mie carte (${count})`}
    </button>
  );
}

type PickedView = "grid" | "list";

// Rendered only while open: every open loads the pool again.
export function PickedCardsDialog({
  draftId,
  onClose,
}: {
  draftId: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [view, setView] = useState<PickedView>("grid");
  const pool = useLoad(`picked:${draftId}`, () => getPool(draftId));
  useExpireOnLoadError(pool.status === "error" ? pool.error : undefined);

  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) {
      element.showModal();
    }
  }, []);

  return (
    <dialog
      ref={dialog}
      className="picked-dialog"
      aria-labelledby={titleId}
      // Esc closes the native dialog and fires `close`.
      onClose={onClose}
    >
      <div className="picked-head">
        <div className="picked-head-row">
          <h2 id={titleId}>Le mie carte</h2>
          <CloseButton
            label="Chiudi le mie carte"
            onClick={() => {
              // Same path as Esc: close() fires the close event, then onClose.
              dialog.current?.close();
            }}
          />
        </div>
        <div role="group" aria-label="Vista" className="segmented">
          <button
            type="button"
            className="segmented-option"
            aria-pressed={view === "grid"}
            onClick={() => setView("grid")}
          >
            Immagini
          </button>
          <button
            type="button"
            className="segmented-option"
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            Lista
          </button>
        </div>
      </div>
      <div className="picked-body">
        {pool.status === "loading" ||
        (pool.status === "error" && isApiError(pool.error, 401)) ? (
          <p className="muted">Caricamento…</p>
        ) : pool.status === "error" ? (
          <p role="alert" className="error">
            Non è stato possibile caricare le tue carte. Riprova più tardi.
          </p>
        ) : pool.data.length === 0 ? (
          <p className="muted">Nessuna carta scelta finora.</p>
        ) : (
          sortPool(pool.data).map((section) => {
            const headingId = `${titleId}-${section.group}`;
            return (
              <section
                key={section.group}
                className="stack"
                aria-labelledby={headingId}
              >
                <h3 id={headingId}>{section.label}</h3>
                {view === "grid" ? (
                  <ul className="card-grid">
                    {section.cards.map((card) => (
                      <li key={card.cardIdx} className="picked-grid-item">
                        <CardImage card={card} lazy />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="list">
                    {section.cards.map((card) => (
                      <li
                        key={card.cardIdx}
                        className="list-row"
                        data-testid="pool-card"
                      >
                        <CardSummary card={card} showType={false} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })
        )}
      </div>
    </dialog>
  );
}
