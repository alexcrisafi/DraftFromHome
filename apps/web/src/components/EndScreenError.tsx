// The error states shared by the end of the draft screens (M6-T4; D-042):
// 404 not a member, 403 not allowed, 409 draft not started, the rest. Every
// state has the back link of the page: «← Tavolo», «← Home» when the draft
// is not found (D-073, M10-T15-AC14).
import { ApiError } from "../api";
import { HomeBackLink, TableBackLink } from "./BackLink";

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
  if (error instanceof ApiError && error.status === 404) {
    return (
      <section className="stack">
        <HomeBackLink />
        <h1>Draft non trovato</h1>
        <p>Il draft non esiste o non fai parte del suo playgroup.</p>
      </section>
    );
  }
  if (error instanceof ApiError && error.status === 403) {
    return (
      <section className="stack">
        <TableBackLink draftId={draftId} />
        <h1>{forbiddenTitle}</h1>
        <p>{forbiddenText}</p>
      </section>
    );
  }
  if (error instanceof ApiError && error.status === 409) {
    return (
      <section className="stack">
        <TableBackLink draftId={draftId} />
        <h1>Draft non ancora iniziato</h1>
        <p>Le carte arrivano quando il draft parte.</p>
      </section>
    );
  }
  return (
    <section className="stack">
      <TableBackLink draftId={draftId} />
      <p role="alert" className="error">
        Non è stato possibile caricare le carte. Riprova più tardi.
      </p>
    </section>
  );
}
