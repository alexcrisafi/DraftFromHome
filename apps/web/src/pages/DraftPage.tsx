// Draft page /d/:id (M3-T4, M4-T6; D-041). The admin prepares the draft in
// setup and lobby: cube import and configuration. In the lobby every member
// sees the lobby panel: who joined, join and leave, and the admin starts.
// The page loads the draft again every 30 seconds and when it returns to
// the foreground. A started or finished draft shows the table (M4-T3).
import { draftTitle } from "@mtg-draft/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { GroupBackLink, HomeBackLink } from "../components/BackLink";
import {
  getDraft,
  getPlayers,
  isApiError,
  patchDraft,
  type DraftPlayer,
  type DraftView,
  type User,
} from "../api";
import { ConfigForm, draftPatchErrorText } from "../components/ConfigForm";
import {
  CubePanel,
  isCubeImportPending,
  WAIT_FOR_IMPORT_TEXT,
} from "../components/CubePanel";
import { DeleteDraftDialog } from "../components/DeleteDraftDialog";
import { DraftNameForm } from "../components/DraftNameForm";
import { DraftTable } from "../components/DraftTable";
import { LobbyPanel } from "../components/LobbyPanel";
import { LoginGate } from "../components/LoginGate";
import { DRAFT_STATUS_TEXT } from "../draft-status";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";

export function DraftPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}`}
        title="Draft"
        text="Entra con Discord per vedere il draft."
      />
    );
  }
  return <DraftLoader draftId={draftId} user={user} />;
}

function DraftLoader({ draftId, user }: { draftId: string; user: User }) {
  const draft = useLoad(`draft:${draftId}`, () => getDraft(draftId));
  useExpireOnLoadError(draft.status === "error" ? draft.error : undefined);

  // A 401 expires the session: the login gate replaces this page.
  if (
    draft.status === "loading" ||
    (draft.status === "error" && isApiError(draft.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (draft.status === "error") {
    if (isApiError(draft.error, 404)) {
      return (
        <section className="stack">
          <HomeBackLink />
          <h1>Draft non trovato</h1>
          <p>Il draft non esiste o non fai parte del suo playgroup.</p>
        </section>
      );
    }
    return (
      <section className="stack">
        <HomeBackLink />
        <p role="alert" className="error">
          Non è stato possibile caricare il draft. Riprova più tardi.
        </p>
      </section>
    );
  }
  return <DraftScreen initial={draft.data} user={user} />;
}

function DraftScreen({ initial, user }: { initial: DraftView; user: User }) {
  const draftId = initial.id;
  const [draft, setDraft] = useState(initial);
  const [players, setPlayers] = useState<DraftPlayer[] | null>(null);
  // The import loop of CubePanel is running.
  const [importLoop, setImportLoop] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins: an answer is used only when no newer request or
  // local change of the same data came after it (polling, D-041).
  const draftTicket = useRef(0);
  const playersTicket = useRef(0);

  const applyDraft = useCallback((view: DraftView) => {
    draftTicket.current += 1;
    setDraft(view);
  }, []);

  const applyPlayers = useCallback((list: DraftPlayer[]) => {
    playersTicket.current += 1;
    setPlayers(list);
  }, []);

  const loadPlayers = useCallback(() => {
    const ticket = ++playersTicket.current;
    getPlayers(draftId).then(
      (list) => {
        if (playersTicket.current === ticket) {
          setPlayers(list);
        }
      },
      (reason: unknown) => {
        expireOn401(reason);
      },
    );
  }, [draftId, expireOn401]);

  // Loads the draft and its players again: after a change on the server
  // (import, 409), on every poll and on the return to the foreground.
  const refresh = useCallback(() => {
    const ticket = ++draftTicket.current;
    getDraft(draftId).then(
      (view) => {
        if (draftTicket.current === ticket) {
          setDraft(view);
        }
      },
      (reason: unknown) => {
        expireOn401(reason);
      },
    );
    loadPlayers();
  }, [draftId, expireOn401, loadPlayers]);

  useEffect(() => {
    loadPlayers();
  }, [loadPlayers]);

  usePolling(refresh, POLL_INTERVAL_MS, draft.status !== "done");

  const isAdmin = draft.adminUserId === user.id;
  const beforeStart = draft.status === "setup" || draft.status === "lobby";
  // Until the import ends the Worker answers 409 cube_not_imported to every
  // change of the configuration and to «Apri iscrizioni».
  const importing = importLoop || isCubeImportPending(draft);

  return (
    <>
      <section className="stack">
        <GroupBackLink groupId={draft.groupId} groupName={draft.groupName} />
        <h1>{draftTitle(draft.name, draft.cube.name) ?? "Nuovo draft"}</h1>
        {beforeStart && (
          <p>
            <span className="badge">{DRAFT_STATUS_TEXT[draft.status]}</span>
          </p>
        )}
      </section>
      {isAdmin && beforeStart && (
        <DraftNameForm draft={draft} onSaved={applyDraft} />
      )}
      {draft.status === "lobby" && (
        <LobbyPanel
          draft={draft}
          players={players}
          user={user}
          onPlayers={applyPlayers}
          onStarted={applyDraft}
          onChanged={refresh}
        />
      )}
      {isAdmin && beforeStart && (
        <>
          <CubePanel
            draft={draft}
            onChanged={refresh}
            onImporting={setImportLoop}
          />
          <ConfigForm
            draft={draft}
            joined={players?.length ?? 0}
            importing={importing}
            onSaved={applyDraft}
            onChanged={refresh}
          />
          {draft.status === "setup" && (
            <OpenLobby
              draft={draft}
              importing={importing}
              onSaved={applyDraft}
              onChanged={refresh}
            />
          )}
        </>
      )}
      {!isAdmin && draft.status === "setup" && (
        <p className="muted">L&apos;admin sta preparando il draft.</p>
      )}
      {(draft.status === "running" || draft.status === "done") && (
        <DraftTable
          draftId={draftId}
          status={draft.status}
          players={players}
          isAdmin={isAdmin}
        />
      )}
      {isAdmin && <DeleteDraftDialog draft={draft} />}
    </>
  );
}

// «Apri iscrizioni»: setup → lobby (D-036).
function OpenLobby({
  draft,
  importing,
  onSaved,
  onChanged,
}: {
  draft: DraftView;
  importing: boolean;
  onSaved: (view: DraftView) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();

  function onOpen(): void {
    setBusy(true);
    setError(null);
    patchDraft(draft.id, { status: "lobby" }).then(
      (view) => {
        setBusy(false);
        onSaved(view);
      },
      (reason: unknown) => {
        setBusy(false);
        if (expireOn401(reason)) {
          return;
        }
        setError(draftPatchErrorText(reason));
        if (isApiError(reason, 409)) {
          onChanged();
        }
      },
    );
  }

  return (
    <section className="stack">
      <h2>Iscrizioni</h2>
      <p className="muted">
        Quando cubo e configurazione sono pronti, apri le iscrizioni ai membri
        del playgroup.
      </p>
      <button
        className="button button-primary"
        type="button"
        onClick={onOpen}
        disabled={busy || importing}
      >
        Apri iscrizioni
      </button>
      {importing && <p className="muted">{WAIT_FOR_IMPORT_TEXT}</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
