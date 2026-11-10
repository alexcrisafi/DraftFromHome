// Pool screen /d/:id/pool (M6-T4 T4a; requirements: Fine del draft; A-006,
// A-023, A-024, D-042). The player's cards grouped by colour and sorted by
// cost; «Copia lista» copies them as text in the order of the screen.
import { poolText } from "@mtg-draft/shared";
import { useRef, useState } from "react";
import { TableBackLink } from "../components/BackLink";
import { getPool, isApiError, type PoolCard, type User } from "../api";
import { EndScreenError } from "../components/EndScreenError";
import { LoginGate } from "../components/LoginGate";
import {
  GroupSortControls,
  orderedPool,
  PoolView,
  usePoolControls,
  ViewControl,
} from "../components/PoolBrowser";
import { useExpireOnLoadError } from "../session";
import { useLoad } from "../use-load";

export function PoolPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/pool`}
        title="Le tue carte"
        text="Entra con Discord per vedere le tue carte."
      />
    );
  }
  return <PoolLoader draftId={draftId} />;
}

function PoolLoader({ draftId }: { draftId: string }) {
  const pool = useLoad(`pool:${draftId}`, () => getPool(draftId));
  useExpireOnLoadError(pool.status === "error" ? pool.error : undefined);

  if (
    pool.status === "loading" ||
    (pool.status === "error" && isApiError(pool.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (pool.status === "error") {
    return (
      <EndScreenError
        error={pool.error}
        draftId={draftId}
        forbiddenTitle="Non giochi in questo draft"
        forbiddenText="Solo chi gioca ha un pool di carte."
      />
    );
  }
  return <PoolScreen draftId={draftId} cards={pool.data} />;
}

type CopyState = "idle" | "copied" | "manual";

function PoolScreen({
  draftId,
  cards,
}: {
  draftId: string;
  cards: PoolCard[];
}) {
  const [copy, setCopy] = useState<CopyState>("idle");
  const manualText = useRef<HTMLTextAreaElement>(null);
  const controls = usePoolControls("list");
  const sections = orderedPool(cards, controls.sort, controls.groupBy);
  const text = poolText(
    sections.flatMap((section) => section.cards.map((card) => card.name)),
  );

  // writeText runs in the click handler, before any await: iOS refuses to
  // copy after an await (D-038).
  function onCopy(): void {
    let copied: Promise<void>;
    try {
      copied = navigator.clipboard.writeText(text);
    } catch (reason) {
      copied = Promise.reject(reason);
    }
    copied.then(
      () => setCopy("copied"),
      () => {
        setCopy("manual");
        // After the render that shows the text box.
        setTimeout(() => manualText.current?.select(), 0);
      },
    );
  }

  return (
    <>
      <section className="stack">
        <TableBackLink draftId={draftId} />
        <h1>Le tue carte</h1>
        <p className="muted">
          {cards.length === 1 ? "1 carta" : `${cards.length} carte`}
        </p>
        <button
          className="button button-primary"
          type="button"
          onClick={onCopy}
          disabled={cards.length === 0}
        >
          Copia lista
        </button>
        <p role="status" className="status">
          {copy === "copied" ? "Lista copiata" : ""}
        </p>
        {copy === "manual" && (
          <label className="field">
            <span className="field-label">
              Copia non riuscita: seleziona il testo e copialo.
            </span>
            <textarea
              ref={manualText}
              className="pool-text"
              value={text}
              readOnly
              rows={6}
            />
          </label>
        )}
      </section>
      {cards.length > 0 && (
        <section className="stack">
          <ViewControl view={controls.view} setView={controls.setView} />
          <GroupSortControls
            sort={controls.sort}
            setSort={controls.setSort}
            groupBy={controls.groupBy}
            setGroupBy={controls.setGroupBy}
          />
        </section>
      )}
      <PoolView
        cards={cards}
        view={controls.view}
        sort={controls.sort}
        groupBy={controls.groupBy}
        idPrefix="pool-group"
        headingLevel={2}
        showType
      />
    </>
  );
}
