// Deck screen /d/:id/deck (M6-T4 T4b; requirements: Fine del draft, Mazzi;
// design: Mazzi; A-004, A-022, D-042, DEV-008). Every pool card has a
// Main/Side toggle; basic lands W, U, B, R, G with + and −. «Salva mazzo»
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
import { Link } from "wouter";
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
import { sortPool } from "../pool-sort";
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
  const rows = sortPool(cards).flatMap((section) => section.cards);
  const mainCards = cards.filter((card) => main.has(card.cardIdx)).length;
  const basicTotal = BASIC_COLORS.reduce(
    (sum, color) => sum + basics[color],
    0,
  );
  const total = mainCards + basicTotal;

  function changed(): void {
    setSave((current) =>
      current.kind === "saving" ? current : { kind: "idle" },
    );
  }

  function toggle(cardIdx: number): void {
    setMain((current) => {
      const next = new Set(current);
      if (!next.delete(cardIdx)) {
        next.add(cardIdx);
      }
      return next;
    });
    changed();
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

  return (
    <>
      <section className="stack">
        <Link href={`/d/${draftId}`} className="text-link">
          ← Tavolo
        </Link>
        <h1>Il tuo mazzo</h1>
        <p className="muted">
          Tocca «Side» per mettere una carta nel main, «Main» per toglierla.
        </p>
      </section>
      <section className="stack" aria-labelledby="deck-cards-title">
        <h2 id="deck-cards-title">Carte</h2>
        <ul className="list">
          {rows.map((card) => {
            const inMain = main.has(card.cardIdx);
            return (
              <li
                key={card.cardIdx}
                className="list-row"
                data-testid="deck-card"
                data-card-idx={card.cardIdx}
              >
                <CardSummary card={card} />
                <button
                  type="button"
                  className={`button button-small deck-toggle${inMain ? " button-selected" : ""}`}
                  aria-pressed={inMain}
                  onClick={() => toggle(card.cardIdx)}
                >
                  {inMain ? "Main" : "Side"}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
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
      <section className="stack deck-save">
        <p className="deck-total">
          {total === 1 ? "Main: 1 carta" : `Main: ${total} carte`}
        </p>
        <p className="muted">
          Side: {cards.length - mainCards}{" "}
          {cards.length - mainCards === 1 ? "carta" : "carte"}
        </p>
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
