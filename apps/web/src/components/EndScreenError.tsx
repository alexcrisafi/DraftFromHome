// The error states shared by the end of the draft screens (M6-T4; D-042):
// 404 not a member, 403 not allowed, 409 draft not started, the rest.
import { Link } from "wouter";
import { ApiError } from "../api";

export function EndScreenError({
  error,
  draftId,
  forbiddenTitle,
  forbiddenText,
}: {
  error: unknown;
  draftId: string;
  forbiddenTitle: string;
  forbiddenText: string;
}) {
  const tableLink = (
    <Link href={`/d/${draftId}`} className="text-link">
      Vai al tavolo
    </Link>
  );
  if (error instanceof ApiError && error.status === 404) {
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
  if (error instanceof ApiError && error.status === 403) {
    return (
      <section className="stack">
        <h1>{forbiddenTitle}</h1>
        <p>{forbiddenText}</p>
        {tableLink}
      </section>
    );
  }
  if (error instanceof ApiError && error.status === 409) {
    return (
      <section className="stack">
        <h1>Draft non ancora iniziato</h1>
        <p>Le carte arrivano quando il draft parte.</p>
        {tableLink}
      </section>
    );
  }
  return (
    <section className="stack">
      <p role="alert" className="error">
        Non è stato possibile caricare le carte. Riprova più tardi.
      </p>
      {tableLink}
    </section>
  );
}
