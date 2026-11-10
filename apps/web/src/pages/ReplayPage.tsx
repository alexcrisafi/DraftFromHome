// Replay screen /d/:id/replay (M8-T3; requirements: Statistiche, Permessi;
// design: Statistiche, API dell'app; A-034, D-041, D-046). A finished draft
// pick by pick: for the chosen seat, the pack it saw before each decision,
// with the cards it took marked by the label «Presa» and the selection
// outline. Every member sees every seat (A-034); the page opens on the own
// seat, on seat 0 for a member who did not play. The replay is static: no
// polling.
import { useState } from "react";
import { TableBackLink } from "../components/BackLink";
import {
  ApiError,
  getReplay,
  isApiError,
  type PackCard,
  type ReplayResponse,
  type ReplayStep,
  type User,
} from "../api";
import { CardImage } from "../components/CardImage";
import { EndScreenError } from "../components/EndScreenError";
import { LoginGate } from "../components/LoginGate";
import { displayName } from "../names";
import { useExpireOnLoadError } from "../session";
import { useLoad } from "../use-load";

const PAGE_TITLE = "Replay";
const SEAT_SELECT_ID = "replay-seat";

// The steps of one seat, in decision order.
function stepsOfSeat(
  steps: readonly ReplayStep[],
  seatNo: number,
): ReplayStep[] {
  return steps
    .filter((step) => step.seatNo === seatNo)
    .sort((a, b) => a.seatPickNo - b.seatPickNo);
}

// The viewer's own seat, else the first seat (A-034).
function defaultSeat(replay: ReplayResponse, userId: string): number {
  const own = replay.players.find((player) => player.userId === userId);
  if (own !== undefined) {
    return own.seatNo;
  }
  const seats = replay.players.map((player) => player.seatNo);
  return seats.length === 0 ? 0 : Math.min(...seats);
}

export function ReplayPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/replay`}
        title={PAGE_TITLE}
        text="Entra con Discord per rivedere il draft pick per pick."
      />
    );
  }
  return <ReplayLoader draftId={draftId} user={user} />;
}

function ReplayLoader({ draftId, user }: { draftId: string; user: User }) {
  const data = useLoad(`replay:${draftId}`, () => getReplay(draftId));
  useExpireOnLoadError(data.status === "error" ? data.error : undefined);

  if (
    data.status === "loading" ||
    (data.status === "error" && isApiError(data.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (data.status === "error") {
    return <ReplayError error={data.error} draftId={draftId} />;
  }
  return (
    <ReplayScreen
      draftId={draftId}
      replay={data.data}
      initialSeat={defaultSeat(data.data, user.id)}
    />
  );
}

function ReplayError({ error, draftId }: { error: unknown; draftId: string }) {
  if (error instanceof ApiError && error.status !== 409) {
    return (
      <EndScreenError
        error={error}
        draftId={draftId}
        forbiddenTitle={PAGE_TITLE}
        forbiddenText="Non puoi vedere il replay di questo draft."
      />
    );
  }
  return (
    <section className="stack">
      <TableBackLink draftId={draftId} />
      <h1>{PAGE_TITLE}</h1>
      {error instanceof ApiError ? (
        <p>
          {error.code === "tournament_not_done"
            ? "Il replay arriva a torneo finito."
            : "Il replay arriva quando il draft è finito."}
        </p>
      ) : (
        <p role="alert" className="error">
          Non è stato possibile caricare il replay. Riprova più tardi.
        </p>
      )}
    </section>
  );
}

function ReplayScreen({
  draftId,
  replay,
  initialSeat,
}: {
  draftId: string;
  replay: ReplayResponse;
  initialSeat: number;
}) {
  // The seat and the 0-based position among its steps, changed together:
  // a new seat starts from its first pick.
  const [view, setView] = useState({ seatNo: initialSeat, index: 0 });
  const cards = new Map<number, PackCard>(
    replay.cards.map((card) => [card.cardIdx, card]),
  );
  const steps = stepsOfSeat(replay.steps, view.seatNo);
  const total = steps.length;
  const index = Math.min(view.index, Math.max(0, total - 1));
  const step = steps[index];
  const position = total === 0 ? "" : `Pick ${index + 1} di ${total}`;

  function go(next: number): void {
    setView((current) => ({
      ...current,
      index: Math.max(0, Math.min(total - 1, next)),
    }));
  }

  return (
    <div className="replay">
      <section className="stack">
        <TableBackLink draftId={draftId} />
        <h1>{PAGE_TITLE}</h1>
        {replay.scope === "mine" ? (
          <p className="muted">I pick degli altri si vedono a torneo finito.</p>
        ) : (
          <div className="field">
            <label htmlFor={SEAT_SELECT_ID} className="field-label">
              Sedia
            </label>
            <select
              id={SEAT_SELECT_ID}
              value={view.seatNo}
              onChange={(event) =>
                setView({ seatNo: Number(event.target.value), index: 0 })
              }
            >
              {replay.players.map((player) => (
                <option key={player.seatNo} value={player.seatNo}>
                  {displayName(player)}
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {step === undefined ? (
        <p className="muted">Nessun pick per questa sedia.</p>
      ) : (
        <section className="stack" aria-label="Pacchetto">
          <p className="replay-step">
            {`Pacchetto ${step.round} di ${replay.config.packsPerPlayer} · ${position}`}
          </p>
          <ReplayPack step={step} cards={cards} />
        </section>
      )}

      <div className="replay-bar">
        <button
          type="button"
          className="button"
          disabled={index <= 0}
          onClick={() => go(index - 1)}
        >
          Indietro
        </button>
        <span className="replay-position" aria-live="polite">
          {position}
        </span>
        <button
          type="button"
          className="button"
          disabled={index >= total - 1}
          onClick={() => go(index + 1)}
        >
          Avanti
        </button>
      </div>
    </div>
  );
}

// The pack before the decision, in the order of the step. The taken cards
// get the outline around the card box and the label «Presa» under it:
// nothing is drawn over the image (D-041).
function ReplayPack({
  step,
  cards,
}: {
  step: ReplayStep;
  cards: ReadonlyMap<number, PackCard>;
}) {
  const taken = new Set(step.taken);
  return (
    <ul className="card-grid replay-grid">
      {step.pack.map((cardIdx) => {
        const card = cards.get(cardIdx);
        const isTaken = taken.has(cardIdx);
        return (
          <li
            key={cardIdx}
            className="replay-card"
            data-testid="replay-card"
            data-taken={isTaken ? "true" : "false"}
          >
            <div
              className={
                isTaken ? "replay-card-box is-selected" : "replay-card-box"
              }
            >
              {card === undefined ? (
                <div className="card-text">
                  <span className="muted">Carta sconosciuta</span>
                </div>
              ) : (
                <CardImage card={card} />
              )}
            </div>
            {isTaken && <span className="replay-taken">Presa</span>}
          </li>
        );
      })}
    </ul>
  );
}
