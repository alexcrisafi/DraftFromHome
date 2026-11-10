// Deck screen /d/:id/deck (M6-T4 T4b; requirements: Fine del draft, Mazzi;
// design: Mazzi; A-004, A-022, D-042, DEV-008). Every pool card has a
// Main/Side tab with one row per name and quantity (M10-T28, D-085); basic
// lands W, U, B, R, G with + and − in the Main tab. «Salva mazzo»
// sends {main, basics}: the side is the rest of the pool. The screen opens
// with the saved deck; without one every card starts in the side (A-004:
// the deck is optional).
import {
  BASIC_COLORS,
  MAX_BASICS_PER_COLOR,
  type BasicColor,
  type Basics,
} from "@mtg-draft/shared";
import { useState } from "react";
import { TableBackLink } from "../components/BackLink";
import {
  ApiError,
  getDeck,
  getPool,
  isApiError,
  putDeck,
  type PoolCard,
  type SavedDeck,
  type User,
} from "../api";
import { CardSummary } from "../components/CardSummary";
import { EndScreenError } from "../components/EndScreenError";
import { LoginGate } from "../components/LoginGate";
import {
  deckCounts,
  deckRows,
  initialDeckTab,
  moveOne,
  type DeckRow,
  type DeckTab,
} from "../deck-rows";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";

// Italian names of the basic lands (A-022).
const BASIC_NAMES: Readonly<Record<BasicColor, string>> = {
  W: "Pianure",
  U: "Isole",
  B: "Paludi",
  R: "Montagne",
  G: "Foreste",
};

function noBasics(): Basics {
  return { W: 0, U: 0, B: 0, R: 0, G: 0 };
}

type DeckData = { cards: PoolCard[]; deck: SavedDeck | null };

async function loadDeckData(draftId: string): Promise<DeckData> {
  const [cards, deck] = await Promise.all([getPool(draftId), getDeck(draftId)]);
  return { cards, deck };
}

function saveErrorText(reason: unknown): string {
  if (reason instanceof ApiError && reason.status === 409) {
    return "Il mazzo si può salvare solo a draft finito.";
  }
  if (reason instanceof ApiError && reason.status === 400) {
    return "Il mazzo non è valido. Ricarica la pagina e riprova.";
  }
  return "Non è stato possibile salvare il mazzo. Riprova.";
}

export function DeckPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/deck`}
        title="Il tuo mazzo"
        text="Entra con Discord per costruire il mazzo."
      />
    );
  }
  return <DeckLoader draftId={draftId} />;
}

function DeckLoader({ draftId }: { draftId: string }) {
  const data = useLoad(`deck:${draftId}`, () => loadDeckData(draftId));
  useExpireOnLoadError(data.status === "error" ? data.error : undefined);

  if (
    data.status === "loading" ||
    (data.status === "error" && isApiError(data.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (data.status === "error") {
    return (
      <EndScreenError
        error={data.error}
        draftId={draftId}
        forbiddenTitle="Non giochi in questo draft"
        forbiddenText="Solo chi gioca costruisce un mazzo."
      />
    );
  }
  return (
    <DeckScreen
      draftId={draftId}
      cards={data.data.cards}
      saved={data.data.deck}
    />
  );
}

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; text: string };

function DeckScreen({
  draftId,
  cards,
  saved,
}: {
  draftId: string;
  cards: PoolCard[];
  saved: SavedDeck | null;
}) {
  const [main, setMain] = useState<ReadonlySet<number>>(
    () => new Set(saved?.main ?? []),
  );
  const [basics, setBasics] = useState<Basics>(
    () => saved?.basics ?? noBasics(),
  );
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const expireOn401 = useExpireOnUnauthorized();
  const [tab, setTab] = useState<DeckTab>(() => initialDeckTab(saved));

  function changed(): void {
    setSave((current) =>
      current.kind === "saving" ? current : { kind: "idle" },
    );
  }

  function addBasic(color: BasicColor, delta: 1 | -1): void {
    setBasics((current) => ({
      ...current,
      [color]: Math.min(
        MAX_BASICS_PER_COLOR,
        Math.max(0, current[color] + delta),
      ),
    }));
    changed();
  }

  function onSave(): void {
    setSave({ kind: "saving" });
    const mainIdxs = cards
      .map((card) => card.cardIdx)
      .filter((cardIdx) => main.has(cardIdx));
    putDeck(draftId, { main: mainIdxs, basics }).then(
      () => setSave({ kind: "saved" }),
      (reason: unknown) => {
        if (expireOn401(reason)) {
          return;
        }
        setSave({ kind: "error", text: saveErrorText(reason) });
      },
    );
  }

  const counts = deckCounts(cards, main, basics);
  const rows = deckRows(cards, main, basics, tab);

  function onTap(row: DeckRow<PoolCard>): void {
    setMain((current) => moveOne(current, row, tab));
    changed();
  }

  return (
    <>
      <section className="stack">
        <TableBackLink draftId={draftId} />
        <h1>Il tuo mazzo</h1>
      </section>
      <section className="stack">
        <div role="tablist" aria-label="Mazzo" className="deck-tabs">
          {(["main", "side"] as const).map((which) => (
            <button
              key={which}
              type="button"
              role="tab"
              id={`deck-tab-${which}`}
              aria-selected={tab === which}
              aria-controls="deck-panel"
              className={`button deck-tab${tab === which ? " button-selected" : ""}`}
              onClick={() => setTab(which)}
            >
              {which === "main" ? "Main" : "Side"} ({counts[which]})
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id="deck-panel"
          aria-labelledby={`deck-tab-${tab}`}
          className="stack"
        >
          <ul className="list">
            {rows.map((row) => {
              const content = (
                <>
                  <span
                    className="deck-card-count"
                    data-testid="deck-card-count"
                  >
                    {row.count}x
                  </span>
                  {row.card !== null ? (
                    <CardSummary card={row.card} />
                  ) : (
                    // Same structure as CardSummary: the name sits in the
                    // head row (its flex-basis is a width, not a height).
                    <span className="card-summary">
                      <span className="card-summary-head">
                        <span
                          className="card-summary-name"
                          data-testid="card-name"
                        >
                          {row.name}
                        </span>
                      </span>
                    </span>
                  )}
                </>
              );
              return (
                <li
                  key={row.name}
                  className="deck-card"
                  data-testid="deck-card"
                  data-card-idx={row.ids[0]}
                >
                  {row.ids.length > 0 ? (
                    <button
                      type="button"
                      className="deck-card-button"
                      onClick={() => onTap(row)}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="deck-card-button">{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {tab === "main" && (
            <section className="stack" aria-labelledby="deck-basics-title">
              <h2 id="deck-basics-title">Terre base</h2>
              {BASIC_COLORS.map((color) => {
                const name = BASIC_NAMES[color];
                const count = basics[color];
                return (
                  <fieldset key={color} className="basic">
                    <legend className="basic-name">{name}</legend>
                    <button
                      type="button"
                      className="button button-small"
                      aria-label={`Togli ${name}`}
                      onClick={() => addBasic(color, -1)}
                      disabled={count <= 0}
                    >
                      −
                    </button>
                    <span className="basic-count" data-testid="basic-count">
                      {count}
                    </span>
                    <button
                      type="button"
                      className="button button-small"
                      aria-label={`Aggiungi ${name}`}
                      onClick={() => addBasic(color, 1)}
                      disabled={count >= MAX_BASICS_PER_COLOR}
                    >
                      +
                    </button>
                  </fieldset>
                );
              })}
            </section>
          )}
        </div>
      </section>
      <section className="stack deck-save">
        <button
          type="button"
          className="button button-primary"
          onClick={onSave}
          disabled={save.kind === "saving"}
        >
          Salva mazzo
        </button>
        <p role="status" className="status">
          {save.kind === "saved" ? "Mazzo salvato" : ""}
        </p>
        {save.kind === "error" && (
          <p role="alert" className="error">
            {save.text}
          </p>
        )}
      </section>
    </>
  );
}
