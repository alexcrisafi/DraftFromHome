// Shared by the dialog «Le mie carte» and the pool page (D-084): the controls
// (Vista, Raggruppa, Ordina), the sections and a pure ordering function, so
// the text copied from the page always has the order of the screen.
import { useId, useState } from "react";
import type { PoolCard } from "../api";
import { groupByType } from "../card-types";
import { sortByCost, sortByName, sortPool } from "../pool-sort";
import { CardImage } from "./CardImage";
import { CardSummary } from "./CardSummary";

export type PoolViewMode = "grid" | "list";
export type PoolSort = "default" | "name" | "cost";
export type PoolGroupBy = "color" | "type";

const SORT_OPTIONS: readonly {
  sort: Exclude<PoolSort, "default">;
  label: string;
}[] = [
  { sort: "name", label: "A–Z" },
  { sort: "cost", label: "Costo" },
];

export function usePoolControls(initialView: PoolViewMode) {
  const [view, setView] = useState<PoolViewMode>(initialView);
  const [sort, setSort] = useState<PoolSort>("default");
  const [groupBy, setGroupBy] = useState<PoolGroupBy>("color");
  return { view, setView, sort, setSort, groupBy, setGroupBy };
}

export type PoolControlsState = ReturnType<typeof usePoolControls>;

export function ViewControl({
  view,
  setView,
}: Pick<PoolControlsState, "view" | "setView">) {
  return (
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
  );
}

export function GroupSortControls({
  sort,
  setSort,
  groupBy,
  setGroupBy,
}: Pick<PoolControlsState, "sort" | "setSort" | "groupBy" | "setGroupBy">) {
  const groupId = useId();
  return (
    <div className="picked-controls">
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
      <div role="group" aria-label="Ordine" className="filter-row sort-row">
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
  );
}

export type PoolSection = { group: string; label: string; cards: PoolCard[] };

// The order first, then the sections: by colour (A-023) or by type (D-079),
// or one flat list (group "all", empty label) when a sort is chosen and
// groupBy is colour.
export function orderedPool(
  cards: PoolCard[],
  sort: PoolSort,
  groupBy: PoolGroupBy,
): PoolSection[] {
  if (groupBy === "type") {
    const ordered =
      sort === "name"
        ? sortByName(cards)
        : sort === "cost"
          ? sortByCost(cards)
          : sortPool(cards).flatMap((section) => section.cards);
    return groupByType(ordered).map((s) => ({
      ...s,
      group: `type-${s.group}`,
    }));
  }
  if (sort === "name" || sort === "cost") {
    return [
      {
        group: "all",
        label: "",
        cards: sort === "name" ? sortByName(cards) : sortByCost(cards),
      },
    ];
  }
  return sortPool(cards);
}

function CardList({
  cards,
  view,
  showType,
}: {
  cards: PoolCard[];
  view: PoolViewMode;
  showType: boolean;
}) {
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
          <CardSummary card={card} showType={showType} />
        </li>
      ))}
    </ul>
  );
}

export function PoolView({
  cards,
  view,
  sort,
  groupBy,
  idPrefix,
  headingLevel = 3,
  showType = false,
}: {
  cards: PoolCard[];
  view: PoolViewMode;
  sort: PoolSort;
  groupBy: PoolGroupBy;
  idPrefix: string;
  headingLevel?: 2 | 3;
  showType?: boolean;
}) {
  const sections = orderedPool(cards, sort, groupBy);
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <>
      {sections.map((section) => {
        if (section.label === "") {
          return (
            <CardList
              key={section.group}
              cards={section.cards}
              view={view}
              showType={showType}
            />
          );
        }
        const headingId = `${idPrefix}-${section.group}`;
        return (
          <section
            key={section.group}
            className="stack"
            aria-labelledby={headingId}
          >
            <Heading id={headingId}>{section.label}</Heading>
            <CardList cards={section.cards} view={view} showType={showType} />
          </section>
        );
      })}
    </>
  );
}
