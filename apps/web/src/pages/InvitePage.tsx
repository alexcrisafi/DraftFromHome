// Invite page /invite/:token: login first, then «Unisciti al playgroup»
// (M2-T5).
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { HomeBackLink } from "../components/BackLink";
import { getInvite, isApiError, joinInvite, type User } from "../api";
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
  const [checked, setChecked] = useState(false);
  // The check already found the invite invalid: say so, keep the button.
  const [invalidSeen, setInvalidSeen] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();

  // A member goes straight to the draft of the invite, if it has one. Any
  // failure leaves the button: joining is still safe (M10-T37).
  useEffect(() => {
    let active = true;
    getInvite(token).then(
      (info) => {
        if (active && info.member && info.draftId !== null) {
          navigate(`/d/${info.draftId}`, { replace: true });
        } else if (active) {
          setChecked(true);
        }
      },
      (reason: unknown) => {
        if (active && !expireOn401(reason)) {
          setInvalidSeen(isApiError(reason, 404));
          setChecked(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [token, navigate, expireOn401]);

  function onJoin(): void {
    setBusy(true);
    setError(null);
    joinInvite(token).then(
      ({ groupId, draftId }) =>
        navigate(draftId === null ? `/g/${groupId}` : `/d/${draftId}`, {
          replace: true,
        }),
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
      {checked && error !== "invalid" && (
        <button
          className="button button-primary"
          type="button"
          onClick={onJoin}
          disabled={busy}
        >
          Unisciti al playgroup
        </button>
      )}
      {(error === "invalid" || invalidSeen) && (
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
