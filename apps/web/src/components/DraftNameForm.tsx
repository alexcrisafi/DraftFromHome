// «Nome del draft»: the optional name the admin gives in setup and lobby
// (M10-T14; D-064, A-064). «Salva», or Enter, sends PATCH {name}; a blank
// field removes the name. The refresh never overwrites text being typed.
import { MAX_DRAFT_NAME_LENGTH } from "@mtg-draft/shared";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { patchDraft, type DraftView } from "../api";
import { useExpireOnUnauthorized } from "../session";

export const NAME_NOT_SAVED_TEXT = "Nome non salvato. Riprova.";

export function DraftNameForm({
  draft,
  onSaved,
}: {
  draft: DraftView;
  onSaved: (view: DraftView) => void;
}) {
  const [text, setText] = useState(draft.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  // The user changed the text since the last save: refreshes keep it.
  const dirty = useRef(false);
  // The text on screen, read when a save comes back.
  const latest = useRef(text);
  latest.current = text;
  const expireOn401 = useExpireOnUnauthorized();
  const inputId = useId();

  useEffect(() => {
    if (!dirty.current) {
      setText(draft.name ?? "");
    }
  }, [draft.name]);

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    if (busy) {
      return;
    }
    setBusy(true);
    setError(false);
    const sent = text;
    patchDraft(draft.id, { name: sent }).then(
      (view) => {
        setBusy(false);
        // Text typed while the save was on its way stays on screen.
        if (latest.current === sent) {
          dirty.current = false;
          setText(view.name ?? "");
        }
        onSaved(view);
      },
      (reason: unknown) => {
        setBusy(false);
        if (expireOn401(reason)) {
          return;
        }
        setError(true);
      },
    );
  }

  return (
    <form className="stack-tight" onSubmit={onSubmit} noValidate>
      <label className="field-label" htmlFor={inputId}>
        Nome del draft
      </label>
      {/* Field and «Salva» on one row: a small setting, not a section. */}
      <div className="inline-field">
        <input
          id={inputId}
          className="wrap-input"
          value={text}
          onChange={(event) => {
            dirty.current = true;
            setText(event.target.value);
          }}
          maxLength={MAX_DRAFT_NAME_LENGTH}
          placeholder={draft.cube.name ?? ""}
          autoComplete="off"
        />
        <button type="submit" className="button" disabled={busy}>
          Salva
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {NAME_NOT_SAVED_TEXT}
        </p>
      )}
    </form>
  );
}
