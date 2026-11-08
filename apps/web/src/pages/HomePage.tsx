// Home: login when logged out; the user's groups and «Crea gruppo» when
// logged in (M2-T5, DEV-006).
import { useState, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import {
  createGroup,
  isApiError,
  listGroups,
  MAX_GROUP_NAME_LENGTH,
  type GroupListItem,
  type User,
} from "../api";
import { LoginPanel } from "../components/LoginPanel";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";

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
      <h1>I tuoi gruppi</h1>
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
