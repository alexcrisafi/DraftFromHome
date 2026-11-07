// Draft page /d/:id (M3-T4). The admin prepares the draft in setup and lobby:
// cube import and configuration. Other members wait; the lobby screen is
// M4-T6 and the draft screens come with M4.
import { useCallback, useState } from "react";
import { Link } from "wouter";
import {
  getDraft,
  isApiError,
  patchDraft,
  type DraftView,
  type User,
} from "../api";
import { ConfigForm, draftPatchErrorText } from "../components/ConfigForm";
import { CubePanel } from "../components/CubePanel";
import { LoginGate } from "../components/LoginGate";
import { DRAFT_STATUS_TEXT } from "../draft-status";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";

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
          <h1>Draft non trovato</h1>
          <p>Il draft non esiste o non fai parte del suo gruppo.</p>
          <Link href="/" className="text-link">
            Torna ai tuoi gruppi
          </Link>
        </section>
      );
    }
    return (
      <p role="alert" className="error">
        Non è stato possibile caricare il draft. Riprova più tardi.
      </p>
    );
  }
  return <DraftScreen initial={draft.data} user={user} />;
}

function DraftScreen({ initial, user }: { initial: DraftView; user: User }) {
  const [draft, setDraft] = useState(initial);
  const expireOn401 = useExpireOnUnauthorized();

  // Loads the draft again after a change on the server (import, start).
  const refresh = useCallback(() => {
    getDraft(initial.id).then(setDraft, (reason: unknown) => {
      expireOn401(reason);
    });
  }, [initial.id, expireOn401]);

  const isAdmin = draft.adminUserId === user.id;
  const beforeStart = draft.status === "setup" || draft.status === "lobby";

  return (
    <>
      <section className="stack">
        <Link href={`/g/${draft.groupId}`} className="text-link">
          ← Gruppo
        </Link>
        <h1>{draft.cube.name ?? "Nuovo draft"}</h1>
        <p>
          <span className="badge">{DRAFT_STATUS_TEXT[draft.status]}</span>
        </p>
      </section>
      {isAdmin && beforeStart && (
        <>
          <CubePanel draft={draft} onChanged={refresh} />
          <ConfigForm draft={draft} onSaved={setDraft} onChanged={refresh} />
          {draft.status === "setup" ? (
            <OpenLobby draft={draft} onSaved={setDraft} onChanged={refresh} />
          ) : (
            <p className="muted">
              Iscrizioni aperte: i membri del gruppo possono iscriversi.
            </p>
          )}
        </>
      )}
      {!isAdmin && draft.status === "setup" && (
        <p className="muted">L&apos;admin sta preparando il draft.</p>
      )}
      {!isAdmin && draft.status === "lobby" && (
        <p className="muted">Iscrizioni aperte.</p>
      )}
      {!beforeStart && <p>Il draft è iniziato.</p>}
    </>
  );
}

// «Apri iscrizioni»: setup → lobby (D-036).
function OpenLobby({
  draft,
  onSaved,
  onChanged,
}: {
  draft: DraftView;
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
        del gruppo.
      </p>
      <button
        className="button button-primary"
        type="button"
        onClick={onOpen}
        disabled={busy}
      >
        Apri iscrizioni
      </button>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
