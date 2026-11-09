// Invite page /invite/:token: login first, then «Unisciti al playgroup»
// (M2-T5).
import { useState } from "react";
import { useLocation } from "wouter";
import { HomeBackLink } from "../components/BackLink";
import { isApiError, joinInvite, type User } from "../api";
import { LoginGate } from "../components/LoginGate";
import { useExpireOnUnauthorized } from "../session";

const TITLE = "Invito a un playgroup";

export function InvitePage({
  token,
  user,
}: {
  token: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/invite/${encodeURIComponent(token)}`}
        title={TITLE}
        text="Ti hanno invitato in un playgroup. Entra con Discord per unirti."
      />
    );
  }
  return <JoinPanel token={token} />;
}

type JoinError = "invalid" | "failed" | null;

function JoinPanel({ token }: { token: string }) {
  const [, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<JoinError>(null);
  const expireOn401 = useExpireOnUnauthorized();

  function onJoin(): void {
    setBusy(true);
    setError(null);
    joinInvite(token).then(
      ({ groupId }) => navigate(`/g/${groupId}`, { replace: true }),
      (reason: unknown) => {
        setBusy(false);
        if (!expireOn401(reason)) {
          setError(isApiError(reason, 404) ? "invalid" : "failed");
        }
      },
    );
  }

  return (
    <section className="stack">
      <HomeBackLink />
      <h1>{TITLE}</h1>
      <p>Ti hanno invitato in un playgroup.</p>
      {error !== "invalid" && (
        <button
          className="button button-primary"
          type="button"
          onClick={onJoin}
          disabled={busy}
        >
          Unisciti al playgroup
        </button>
      )}
      {error === "invalid" && (
        <>
          <p role="alert" className="error">
            Invito non valido o scaduto. Chiedi un nuovo link a chi ti ha
            invitato.
          </p>
        </>
      )}
      {error === "failed" && (
        <p role="alert" className="error">
          Non è stato possibile unirsi al playgroup. Riprova.
        </p>
      )}
    </section>
  );
}
