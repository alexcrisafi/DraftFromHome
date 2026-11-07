// Lobby of a draft (M4-T6; design: Motore del draft > Avvio; A-005, A-020,
// D-041): who joined, «Partecipa» / «Ritirati» for every member (the admin
// too: the admin plays exactly when they joined) and, for the admin only,
// «Avvia draft». The server decides: after a 409 the page loads again.
import { useState } from "react";
import {
  ApiError,
  joinDraft,
  leaveDraft,
  startDraft,
  type DraftPlayer,
  type DraftView,
  type User,
} from "../api";
import { displayName } from "../names";
import { useExpireOnUnauthorized } from "../session";
import { Avatar } from "./Avatar";

function wrongCountText(players: number, joined: number): string {
  return `Servono esattamente ${players} giocatori: iscritti ${joined}`;
}

// The text of an error of join, leave or start. Null: no message, the page
// only loads the draft again (it changed in the meantime).
export function lobbyErrorText(error: unknown): string | null {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "draft_full":
        return "Il draft è al completo.";
      case "wrong_player_count": {
        const { players, joined } = error.details;
        return typeof players === "number" && typeof joined === "number"
          ? `${wrongCountText(players, joined)}.`
          : "Il numero di iscritti non è quello della configurazione.";
      }
      case "cube_too_small": {
        const { missing } = error.details;
        return typeof missing === "number"
          ? `Mancano ${missing} carte nel cubo.`
          : "Il cubo non ha abbastanza carte.";
      }
      case "cube_not_imported":
        return "Importa il cubo prima di avviare.";
      case "draft_started":
      case "draft_changed":
      case "draft_not_open":
        return null;
    }
  }
  return "Operazione non riuscita. Riprova.";
}

export function LobbyPanel({
  draft,
  players,
  user,
  onPlayers,
  onStarted,
  onChanged,
}: {
  draft: DraftView;
  // Null while the first list is loading.
  players: DraftPlayer[] | null;
  user: User;
  onPlayers: (players: DraftPlayer[]) => void;
  onStarted: (view: DraftView) => void;
  // The draft changed on the server: load draft and players again.
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();

  if (players === null) {
    return (
      <section className="stack">
        <h2>Iscritti</h2>
        <p className="muted">Caricamento…</p>
      </section>
    );
  }

  const isAdmin = draft.adminUserId === user.id;
  const target = draft.config.players;
  const joined = players.some((player) => player.userId === user.id);
  const full = !joined && players.length >= target;
  const countOk = players.length === target;

  function run<T>(call: Promise<T>, onDone: (value: T) => void): void {
    setBusy(true);
    setError(null);
    call.then(
      (value) => {
        setBusy(false);
        onDone(value);
      },
      (reason: unknown) => {
        setBusy(false);
        if (expireOn401(reason)) {
          return;
        }
        setError(lobbyErrorText(reason));
        if (reason instanceof ApiError && reason.status === 409) {
          onChanged();
        }
      },
    );
  }

  return (
    <section className="stack">
      <h2>
        Iscritti {players.length} di {target}
      </h2>
      {players.length === 0 ? (
        <p className="muted">Ancora nessun iscritto.</p>
      ) : (
        <ul className="list">
          {players.map((player) => {
            const name = displayName(player);
            return (
              <li key={player.userId} className="member">
                <Avatar name={name} />
                <span className="member-names">
                  <span className="list-title">{name}</span>
                </span>
                {player.userId === user.id && <span className="badge">tu</span>}
                {player.userId === draft.adminUserId && (
                  <span className="badge">admin</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {joined ? (
        <button
          className="button"
          type="button"
          disabled={busy}
          onClick={() => run(leaveDraft(draft.id), onPlayers)}
        >
          Ritirati
        </button>
      ) : (
        <>
          <button
            className="button button-primary"
            type="button"
            disabled={busy || full}
            onClick={() => run(joinDraft(draft.id), onPlayers)}
          >
            Partecipa
          </button>
          {full && <p className="muted">Il draft è al completo.</p>}
        </>
      )}
      {isAdmin && (
        <div className="stack lobby-start">
          <button
            className="button button-primary"
            type="button"
            disabled={busy || !countOk}
            onClick={() => run(startDraft(draft.id), onStarted)}
          >
            Avvia draft
          </button>
          {!countOk && error === null && (
            <p className="muted">{wrongCountText(target, players.length)}</p>
          )}
        </div>
      )}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
