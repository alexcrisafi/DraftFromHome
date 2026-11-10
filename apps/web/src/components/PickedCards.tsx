// The cards picked so far, during the draft (D-049; M4-T4-AC7..9,
// M4-T3-AC7). A button «Le mie carte (N)» opens a full-screen modal dialog
// over the current page: the caller's pool from GET /pool, ordered by colour
// and cost (A-023), as a grid of images (D-024: the same rules as the pick)
// or as a compact list with name and cost. The X «Chiudi le mie carte»
// (D-073) and Esc close it; the page behind keeps its state. A row of type
// filters and the «A–Z» / «Costo» sort work in both views and reset when
// the dialog closes (D-072, A-068). A «Raggruppa» dropdown switches the
// sections from colour (A-023, the default) to card type (D-079).
import { useEffect, useId, useRef, useState } from "react";
import { getPool, isApiError } from "../api";
import {
  CARD_TYPE_FILTERS,
  cardTypes,
  groupByType,
  typeCounts,
  type CardType,
} from "../card-types";
import { sortByCost, sortByName, sortPool } from "../pool-sort";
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
type PickedSort = "default" | "name" | "cost";
type PickedGroupBy = "color" | "type";

const SORT_OPTIONS: readonly {
  sort: Exclude<PickedSort, "default">;
  label: string;
}[] = [
  { sort: "name", label: "A–Z" },
  { sort: "cost", label: "Costo" },
];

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
  const [filter, setFilter] = useState<CardType | "all">("all");
  const [sort, setSort] = useState<PickedSort>("default");
  const [groupBy, setGroupBy] = useState<PickedGroupBy>("color");
  const groupId = useId();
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
        {pool.status === "ok" && pool.data.length > 0 ? (
          <div className="picked-controls">
            <div role="group" aria-label="Tipo" className="filter-row">
              {typeFilterButtons(pool.data).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className="filter-button"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="group-row">
              <label htmlFor={groupId} className="muted sort-label">
                Raggruppa
              </label>
              <select
                id={groupId}
                value={groupBy}
                onChange={(event) =>
                  setGroupBy(event.target.value === "type" ? "type" : "color")
                }
              >
                <option value="color">Colore</option>
                <option value="type">Tipo</option>
              </select>
            </div>
            <div
              role="group"
              aria-label="Ordine"
              className="filter-row sort-row"
            >
              <span className="muted sort-label" aria-hidden="true">
                Ordina
              </span>
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.sort}
                  type="button"
                  className="filter-button"
                  aria-pressed={sort === option.sort}
                  onClick={() =>
                    setSort(sort === option.sort ? "default" : option.sort)
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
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
          <PoolView
            cards={pool.data}
            view={view}
            filter={filter}
            sort={sort}
            groupBy={groupBy}
            idPrefix={titleId}
          />
        )}
      </div>
    </dialog>
  );
}

function typeFilterButtons(
  cards: readonly { typeLine: string | null }[],
): { key: CardType | "all"; label: string }[] {
  const counts = typeCounts(cards);
  return [
    { key: "all", label: `Tutte (${counts.all})` },
    ...CARD_TYPE_FILTERS.flatMap(({ type, label }) => {
      const n = counts[type];
      return n === undefined ? [] : [{ key: type, label: `${label} (${n})` }];
    }),
  ];
}

type PoolCard = Awaited<ReturnType<typeof getPool>>[number];

function CardList({ cards, view }: { cards: PoolCard[]; view: PickedView }) {
  return view === "grid" ? (
    <ul className="card-grid">
      {cards.map((card) => (
        <li key={card.cardIdx} className="picked-grid-item">
          <CardImage card={card} lazy />
        </li>
      ))}
    </ul>
  ) : (
    <ul className="list">
      {cards.map((card) => (
        <li key={card.cardIdx} className="list-row" data-testid="pool-card">
          <CardSummary card={card} showType={false} />
        </li>
      ))}
    </ul>
  );
}

function Sections({
  sections,
  view,
  idPrefix,
}: {
  sections: { group: string; label: string; cards: PoolCard[] }[];
  view: PickedView;
  idPrefix: string;
}) {
  return (
    <>
      {sections.map((section) => {
        const headingId = `${idPrefix}-${section.group}`;
        return (
          <section
            key={section.group}
            className="stack"
            aria-labelledby={headingId}
          >
            <h3 id={headingId}>{section.label}</h3>
            <CardList cards={section.cards} view={view} />
          </section>
        );
      })}
    </>
  );
}

// Filter first, then the order, then the sections: by colour (A-023) or by
// type (D-079), or one flat list when a sort is chosen and groupBy is colour.
function PoolView({
  cards,
  view,
  filter,
  sort,
  groupBy,
  idPrefix,
}: {
  cards: PoolCard[];
  view: PickedView;
  filter: CardType | "all";
  sort: PickedSort;
  groupBy: PickedGroupBy;
  idPrefix: string;
}) {
  const shown =
    filter === "all"
      ? cards
      : cards.filter((card) => cardTypes(card.typeLine).includes(filter));
  if (groupBy === "type") {
    const ordered =
      sort === "name"
        ? sortByName(shown)
        : sort === "cost"
          ? sortByCost(shown)
          : sortPool(shown).flatMap((section) => section.cards);
    return (
      <Sections
        sections={groupByType(ordered).map((s) => ({
          ...s,
          group: `type-${s.group}`,
        }))}
        view={view}
        idPrefix={idPrefix}
      />
    );
  }
  if (sort === "name" || sort === "cost") {
    const sorted = sort === "name" ? sortByName(shown) : sortByCost(shown);
    return <CardList cards={sorted} view={view} />;
  }
  return (
    <Sections sections={sortPool(shown)} view={view} idPrefix={idPrefix} />
  );
}
