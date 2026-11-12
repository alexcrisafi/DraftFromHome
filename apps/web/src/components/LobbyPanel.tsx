// Lobby of a draft (M4-T6, M10-T6, M10-T38; design: Motore del draft > Avvio; A-020,
// A-046, D-041, D-050): who joined, «Partecipa» / «Ritirati» for every
// member (the admin too: the admin plays exactly when they joined) and, for
// the admin only, «Avvia draft», «+» / «×» to add and remove players (D-096). The players are the joined members, 2 to 8.
// The server decides: after a 409 the page loads again.
import { PLAYER_LIMITS, cubeCheckFor, draftTitle } from "@mtg-draft/shared";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  addDraftPlayer,
  createDraftInvite,
  getGroup,
  joinDraft,
  leaveDraft,
  removeDraftPlayer,
  startDraft,
  type DraftPlayer,
  type DraftView,
  type User,
} from "../api";
import { displayName } from "../names";
import { useExpireOnUnauthorized } from "../session";
import { shareOrCopy } from "../share-link";
import { useLoad } from "../use-load";
import { Avatar } from "./Avatar";

const PLAYERS_ERROR_TEXT =
  "Non è stato possibile aggiornare i giocatori. Riprova.";

const LIMITS_TEXT = `(min ${PLAYER_LIMITS.min}, max ${PLAYER_LIMITS.max})`;

// «N iscritti (min 2, max 8)», «1 iscritto (min 2, max 8)».
function joinedText(joined: number): string {
  const noun = joined === 1 ? "iscritto" : "iscritti";
  return `${joined} ${noun} ${LIMITS_TEXT}`;
}

function shortCubeText(joined: number, missing: number): string {
  return `Con ${joined} iscritti mancano ${missing} carte nel cubo.`;
}

// Why «Avvia draft» is off, or null when the draft can start (D-050).
function startBlockedText(draft: DraftView, joined: number): string | null {
  if (joined < PLAYER_LIMITS.min) {
    return `Servono almeno ${PLAYER_LIMITS.min} iscritti.`;
  }
  if (joined > PLAYER_LIMITS.max) {
    return `Possono partecipare al massimo ${PLAYER_LIMITS.max} iscritti.`;
  }
  const check = cubeCheckFor(draft.config, joined, draft.cube.cardCount);
  return check.enough ? null : shortCubeText(joined, check.missing);
}

// The text of an error of join, leave or start. Null: no message, the page
// only loads the draft again (it changed in the meantime).
export function lobbyErrorText(error: unknown): string | null {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "draft_full":
        return "Il draft è al completo.";
      case "wrong_player_count": {
        const { joined, min, max } = error.details;
        return typeof joined === "number" &&
          typeof min === "number" &&
          typeof max === "number"
          ? `Servono da ${min} a ${max} iscritti: ora sono ${joined}.`
          : `Servono da ${PLAYER_LIMITS.min} a ${PLAYER_LIMITS.max} iscritti.`;
      }
      case "cube_too_small": {
        const { missing, players } = error.details;
        if (typeof missing !== "number") {
          return "Il cubo non ha abbastanza carte.";
        }
        return typeof players === "number"
          ? shortCubeText(players, missing)
          : `Mancano ${missing} carte nel cubo.`;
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
  const [invite, setInvite] = useState<"idle" | "busy" | "failed">("idle");
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const manualUrl = useRef<HTMLInputElement>(null);
  const [manualLink, setManualLink] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [playersError, setPlayersError] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  const isAdmin = draft.adminUserId === user.id;
  // The playgroup members, for the admin's «Non iscritti» list (D-096).
  const group = useLoad(isAdmin ? `group:${draft.groupId}` : null, () =>
    getGroup(draft.groupId),
  );

  useEffect(() => {
    if (manualLink !== null) {
      manualUrl.current?.select();
    }
  }, [manualLink]);

  // «Invita al draft»: one tap creates the invite, then share or copy.
  function onInvite(): void {
    setInvite("busy");
    setCopy("idle");
    setManualLink(null);
    createDraftInvite(draft.id).then(
      ({ url }) => {
        setInvite("idle");
        const title = draftTitle(draft.name, draft.cube.name) ?? "Nuovo draft";
        void shareOrCopy({
          title: "DraftFromHome",
          text: `Entra nel draft ${title}`,
          url,
        }).then((result) => {
          if (result === "copied") {
            setCopy("copied");
          } else if (result === "copy-failed") {
            setManualLink(url);
            setCopy("manual");
          }
        });
      },
      (reason: unknown) => {
        if (expireOn401(reason)) {
          return;
        }
        setInvite("failed");
      },
    );
  }

  if (players === null) {
    return (
      <section className="stack">
        <h2>Iscritti</h2>
        <p className="muted">Caricamento…</p>
      </section>
    );
  }

  const count = players.length;
  const joined = players.some((player) => player.userId === user.id);
  // A-046: at most 8 joined.
  const full = !joined && count >= PLAYER_LIMITS.max;
  const blocked = startBlockedText(draft, count);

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

  // «+» and «×»: the tapped button is off while its request runs.
  function change(
    userId: string,
    call: (draftId: string, userId: string) => Promise<DraftPlayer[]>,
  ): void {
    setPending(userId);
    setPlayersError(false);
    call(draft.id, userId).then(
      (next) => {
        setPending(null);
        onPlayers(next);
      },
      (reason: unknown) => {
        setPending(null);
        if (expireOn401(reason)) {
          return;
        }
        setPlayersError(true);
        if (reason instanceof ApiError && reason.status === 409) {
          onChanged();
        }
      },
    );
  }

  const notJoined =
    group.status === "ok"
      ? group.data.members.filter(
          (member) =>
            member.userId !== user.id &&
            !players.some((player) => player.userId === member.userId),
        )
      : [];

  return (
    <section className="stack">
      <h2>Iscritti</h2>
      <p>{joinedText(count)}</p>
      {count === 0 ? (
        <p className="muted">Ancora nessun iscritto.</p>
      ) : (
        <ul className="list" aria-label="Iscritti">
          {players.map((player) => {
            const name = displayName(player);
            return (
              <li key={player.userId} className="member">
                <Avatar name={name} url={player.avatarUrl} />
                <span className="member-names">
                  <span className="list-title">{name}</span>
                </span>
                {player.userId === user.id && <span className="badge">tu</span>}
                {player.userId === draft.adminUserId && (
                  <span className="badge">admin</span>
                )}
                {isAdmin && player.userId !== user.id && (
                  <button
                    className="button button-small"
                    type="button"
                    aria-label={`Togli ${name}`}
                    disabled={pending === player.userId}
                    onClick={() => change(player.userId, removeDraftPlayer)}
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {isAdmin && notJoined.length > 0 && (
        <ul className="list" aria-label="Non iscritti">
          {notJoined.map((member) => {
            const name = displayName(member);
            return (
              <li key={member.userId} className="member">
                <Avatar name={name} url={member.avatarUrl} />
                <span className="member-names">
                  <span className="list-title">{name}</span>
                </span>
                <button
                  className="button button-small"
                  type="button"
                  aria-label={`Aggiungi ${name}`}
                  disabled={
                    pending === member.userId || count >= PLAYER_LIMITS.max
                  }
                  onClick={() => change(member.userId, addDraftPlayer)}
                >
                  +
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {playersError && (
        <p role="alert" className="error">
          {PLAYERS_ERROR_TEXT}
        </p>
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
      <button
        className="button"
        type="button"
        disabled={invite === "busy"}
        onClick={onInvite}
      >
        Invita al draft
      </button>
      {manualLink !== null && (
        <input
          ref={manualUrl}
          className="invite-url"
          value={manualLink}
          readOnly
          aria-label="Link d'invito"
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
      <p role="status" className="status">
        {copy === "copied" && "Link copiato"}
        {copy === "manual" && "Copia il link a mano: è già selezionato."}
      </p>
      {invite === "failed" && (
        <p role="alert" className="error">
          Non è stato possibile creare il link. Riprova.
        </p>
      )}
      {isAdmin && (
        <div className="stack lobby-start">
          <button
            className="button button-primary"
            type="button"
            disabled={busy || blocked !== null}
            onClick={() => run(startDraft(draft.id), onStarted)}
          >
            Avvia draft
          </button>
          {blocked !== null && error === null && (
            <p className="muted">{blocked}</p>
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
