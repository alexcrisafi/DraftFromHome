// Home: login when logged out; when logged in the user's drafts (M10-T1,
// D-052), the groups and «Crea gruppo» (M2-T5, DEV-006).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useLocation } from "wouter";
import {
  createGroup,
  isApiError,
  listGroups,
  listMyDrafts,
  MAX_GROUP_NAME_LENGTH,
  type GroupListItem,
  type MyDraft,
  type User,
} from "../api";
import { LoginPanel } from "../components/LoginPanel";
import { displayName } from "../names";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";
import { usePolling } from "../use-polling";

// DEV-011: the home refreshes every 60 s while a draft is active, and on
// every return to the foreground.
export const HOME_POLL_INTERVAL_MS = 60_000;

export function HomePage({ user }: { user: User | null }) {
  if (user === null) {
    return (
      <section className="stack">
        <h1>DraftFromHome</h1>
        <p>Draft asincroni di Magic con gli amici, dal telefono.</p>
        <LoginPanel />
      </section>
    );
  }
  return (
    <>
      <h1 className="home-visually-hidden">Home</h1>
      <MyDrafts />
      <GroupList user={user} />
      <CreateGroupForm />
    </>
  );
}

function GroupList({ user }: { user: User }) {
  const groups = useLoad(`groups:${user.id}`, listGroups);
  useExpireOnLoadError(groups.status === "error" ? groups.error : undefined);

  return (
    <section className="stack">
      <h2>I tuoi gruppi</h2>
      {groups.status === "loading" && <p className="muted">Caricamento…</p>}
      {groups.status === "error" && !isApiError(groups.error, 401) && (
        <p role="alert" className="error">
          Non è stato possibile caricare i gruppi. Riprova più tardi.
        </p>
      )}
      {groups.status === "ok" && groups.data.length === 0 && (
        <p className="muted">
          Non sei ancora in nessun gruppo. Creane uno qui sotto o chiedi a un
          amico il suo link d&apos;invito.
        </p>
      )}
      {groups.status === "ok" && groups.data.length > 0 && (
        <ul className="list">
          {groups.data.map((group) => (
            <GroupItem key={group.id} group={group} userId={user.id} />
          ))}
        </ul>
      )}
    </section>
  );
}

// The user's drafts above the groups, only when there are some (A-038).
function MyDrafts() {
  const [drafts, setDrafts] = useState<MyDraft[] | null>(null);
  const [failed, setFailed] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins (polling, D-041).
  const ticket = useRef(0);

  const reload = useCallback(() => {
    const mine = ++ticket.current;
    listMyDrafts().then(
      (next) => {
        if (ticket.current === mine) {
          setDrafts(next);
          setFailed(false);
        }
      },
      // A failed refresh keeps the last data; the next tick tries again.
      (reason: unknown) => {
        if (ticket.current === mine && !expireOn401(reason)) {
          setFailed(true);
        }
      },
    );
  }, [expireOn401]);

  useEffect(reload, [reload]);
  const active = drafts?.some((draft) => draft.state.kind !== "deck") ?? false;
  // The 60 s interval only with an active draft; the foreground refresh
  // always (AC8), so a new draft shows up on the return to the app.
  usePolling(reload, HOME_POLL_INTERVAL_MS, active, { foregroundAlways: true });

  if (drafts === null && failed) {
    return (
      <p role="alert" className="error">
        Non è stato possibile caricare i tuoi draft. Riprova più tardi.
      </p>
    );
  }
  if (drafts === null || drafts.length === 0) {
    return null;
  }
  return (
    <section className="stack" aria-labelledby="home-drafts-title">
      <h2 id="home-drafts-title">I tuoi draft</h2>
      <ul className="list">
        {drafts.map((draft) => (
          <DraftItem key={draft.id} draft={draft} />
        ))}
      </ul>
    </section>
  );
}

// «Tocca a te: N pacchetti», «In attesa di …», «Iscritto: …», «Draft finito».
function stateText(draft: MyDraft): string {
  const { state } = draft;
  switch (state.kind) {
    case "pick":
      return `Tocca a te: ${String(state.packs)} ${
        state.packs === 1 ? "pacchetto" : "pacchetti"
      }`;
    case "waiting":
      return state.from === null
        ? "In attesa degli altri"
        : `In attesa di ${displayName(state.from)}`;
    case "lobby":
      return "Iscritto: in attesa dell'avvio";
    case "deck":
      return "Draft finito";
  }
}

function DraftAction({ draft }: { draft: MyDraft }) {
  const base = `/d/${draft.id}`;
  switch (draft.state.kind) {
    case "pick":
      return (
        <Link href={`${base}/pick`} className="button button-primary">
          Scegli
        </Link>
      );
    case "waiting":
      return (
        <Link href={base} className="button">
          Vai al tavolo
        </Link>
      );
    case "lobby":
      return null;
    case "deck":
      return (
        <Link href={`${base}/deck`} className="button">
          Costruisci il mazzo
        </Link>
      );
  }
}

function DraftItem({ draft }: { draft: MyDraft }) {
  return (
    <li className="home-draft">
      <div className="home-draft-text">
        <span className="list-title">{draft.cubeName ?? "Draft"}</span>
        <span className="muted home-draft-group">{draft.groupName}</span>
        <span className="home-draft-state">{stateText(draft)}</span>
      </div>
      <DraftAction draft={draft} />
    </li>
  );
}

function GroupItem({
  group,
  userId,
}: {
  group: GroupListItem;
  userId: string;
}) {
  return (
    <li>
      <Link href={`/g/${group.id}`} className="list-link">
        <span className="list-title">{group.name}</span>
        {group.ownerUserId === userId && (
          <span className="badge">proprietario</span>
        )}
      </Link>
    </li>
  );
}

function CreateGroupForm() {
  const [, navigate] = useLocation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Scrivi un nome per il gruppo.");
      return;
    }
    setBusy(true);
    setError(null);
    createGroup(trimmed).then(
      (group) => navigate(`/g/${group.id}`),
      (reason: unknown) => {
        setBusy(false);
        if (!expireOn401(reason)) {
          setError("Non è stato possibile creare il gruppo. Riprova.");
        }
      },
    );
  }

  return (
    <section className="stack">
      <h2>Nuovo gruppo</h2>
      <form className="stack" onSubmit={onSubmit} noValidate>
        <label className="field">
          <span className="field-label">Nome del gruppo</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={MAX_GROUP_NAME_LENGTH}
            required
            autoComplete="off"
          />
        </label>
        {error !== null && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="button button-primary" type="submit" disabled={busy}>
          Crea gruppo
        </button>
      </form>
    </section>
  );
}
