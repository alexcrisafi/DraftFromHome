// «Nuovo playgroup» page /gruppi/nuovo (D-065, M10-T15-AC5): the name field
// and «Crea». Errors keep the page and the typed name.
import { useRef, useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { createGroup, MAX_GROUP_NAME_LENGTH, type User } from "../api";
import { HomeBackLink } from "../components/BackLink";
import { LoginGate } from "../components/LoginGate";
import { useExpireOnUnauthorized } from "../session";

export function NewGroupPage({ user }: { user: User | null }) {
  if (user === null) {
    return (
      <LoginGate
        path="/gruppi/nuovo"
        title="Nuovo playgroup"
        text="Entra con Discord per creare un playgroup."
      />
    );
  }
  return <NewGroupForm />;
}

function NewGroupForm() {
  const [, navigate] = useLocation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // Guards a second submit before the disabled state renders.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (sending.current) {
      return;
    }
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Scrivi un nome per il playgroup.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    createGroup(trimmed).then(
      (group) => {
        // Replace the form in the history: Back does not reopen it.
        navigate(`/g/${encodeURIComponent(group.id)}`, { replace: true });
      },
      (reason: unknown) => {
        sending.current = false;
        setBusy(false);
        if (!expireOn401(reason)) {
          setError("Non è stato possibile creare il playgroup. Riprova.");
        }
      },
    );
  }

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      <HomeBackLink />
      <h1>Nuovo playgroup</h1>
      <label className="field">
        <span className="field-label">Nome del playgroup</span>
        <input
          className="wrap-input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_GROUP_NAME_LENGTH}
          autoComplete="off"
          autoFocus
        />
      </label>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="submit" className="button button-primary" disabled={busy}>
        Crea
      </button>
    </form>
  );
}
