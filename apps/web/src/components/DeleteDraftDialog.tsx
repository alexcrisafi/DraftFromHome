// «Elimina draft» (D-077, A-072): the admin deletes the draft in every
// status. A native modal dialog asks to type `delete`; «Elimina» sends
// DELETE /api/drafts/:id. On 204 or 404 the app goes to the playgroup page.
import { draftTitle } from "@mtg-draft/shared";
import { useEffect, useId, useRef, useState } from "react";
import { navigate } from "wouter/use-browser-location";
import { deleteDraft, isApiError, type DraftView } from "../api";
import { DELETE_CONFIRM_WORD, isDeleteConfirmed } from "../delete-draft";
import { saveNotFound } from "../not-found-store";
import { useExpireOnUnauthorized } from "../session";

const DELETE_ERROR_TEXT = "Draft non eliminato. Riprova.";

export function DeleteDraftDialog({ draft }: { draft: DraftView }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  const title = draftTitle(draft.name, draft.cube.name);

  useEffect(() => {
    const element = dialog.current;
    if (open && element !== null && !element.open) {
      element.showModal();
      field.current?.focus();
    }
  }, [open]);

  function onOpen(): void {
    setText("");
    setFailed(false);
    setOpen(true);
  }

  function onDelete(): void {
    if (busy || !isDeleteConfirmed(text)) {
      return;
    }
    setBusy(true);
    setFailed(false);
    deleteDraft(draft.id).then(
      () => leave(),
      (reason: unknown) => {
        if (isApiError(reason, 404)) {
          leave();
          return;
        }
        setBusy(false);
        if (expireOn401(reason)) {
          return;
        }
        setFailed(true);
      },
    );
  }

  function leave(): void {
    saveNotFound(draft.id, []);
    navigate(`/g/${encodeURIComponent(draft.groupId)}`, { replace: true });
  }

  return (
    <section className="stack">
      <button
        type="button"
        className="button button-danger-outline"
        onClick={onOpen}
      >
        Elimina draft
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="delete-dialog"
          aria-labelledby={titleId}
          // Esc closes the native dialog and fires `close`; not while sending.
          onCancel={(event) => {
            if (busy) {
              event.preventDefault();
            }
          }}
          onClose={() => setOpen(false)}
        >
          <div className="stack">
            <h2 id={titleId}>
              {title === null
                ? "Eliminare il draft?"
                : `Eliminare il draft ${title}?`}
            </h2>
            <p>
              Spariscono per tutti i pick e le carte prese. Non si può
              annullare.
            </p>
            <div className="field">
              <label className="field-label" htmlFor={fieldId}>
                {`Scrivi ${DELETE_CONFIRM_WORD} per confermare`}
              </label>
              <input
                ref={field}
                id={fieldId}
                value={text}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            {failed && (
              <p role="alert" className="error">
                {DELETE_ERROR_TEXT}
              </p>
            )}
            <div className="delete-dialog-actions">
              <button
                type="button"
                className="button button-danger"
                disabled={busy || !isDeleteConfirmed(text)}
                onClick={onDelete}
              >
                Elimina
              </button>
              <button
                type="button"
                className="button"
                onClick={() => dialog.current?.close()}
              >
                Annulla
              </button>
            </div>
          </div>
        </dialog>
      )}
    </section>
  );
}
