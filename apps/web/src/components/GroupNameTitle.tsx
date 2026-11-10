// The group title with the owner's pencil to rename it (M10-T16; D-068,
// A-065, D-035). «Salva», or Enter, sends PATCH {name}; «Annulla» or Esc
// close the editor with no request.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_GROUP_NAME_LENGTH, renameGroup, type GroupView } from "../api";
import { useExpireOnUnauthorized } from "../session";
import { NAME_NOT_SAVED_TEXT } from "./DraftNameForm";

const EMPTY_GROUP_NAME_TEXT = "Scrivi un nome per il playgroup.";

type Problem = "empty" | "failed" | null;

export function GroupNameTitle({
  group,
  isOwner,
  onRenamed,
}: {
  group: GroupView;
  isOwner: boolean;
  onRenamed: (view: GroupView) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(group.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  // Set synchronously: two taps, or a tap and Enter, send one PATCH.
  const sending = useRef(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const focusPencil = useRef(false);
  const expireOn401 = useExpireOnUnauthorized();
  const inputId = useId();

  // The pencil is back in the page after the editor closes: focus it.
  useEffect(() => {
    if (!editing && focusPencil.current) {
      focusPencil.current = false;
      pencil.current?.focus();
    }
  }, [editing]);

  function open(): void {
    setText(group.name);
    setProblem(null);
    setEditing(true);
  }

  function close(): void {
    focusPencil.current = true;
    setProblem(null);
    setEditing(false);
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    if (sending.current) {
      return;
    }
    if (text.trim() === "") {
      setProblem("empty");
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    renameGroup(group.id, text).then(
      (view) => {
        sending.current = false;
        setBusy(false);
        onRenamed(view);
        close();
      },
      (reason: unknown) => {
        sending.current = false;
        setBusy(false);
        if (!expireOn401(reason)) {
          setProblem("failed");
        }
      },
    );
  }

  if (!editing) {
    return (
      <div className="title-row">
        <h1>{group.name}</h1>
        {isOwner && (
          <button
            ref={pencil}
            type="button"
            className="icon-button"
            aria-label="Cambia il nome"
            onClick={open}
          >
            <span aria-hidden="true">✎</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <form
      className="stack-tight"
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
      noValidate
    >
      {/* The field takes the title's place: the label is for screen readers. */}
      <label className="visually-hidden" htmlFor={inputId}>
        Nome del playgroup
      </label>
      <input
        id={inputId}
        className="wrap-input"
        value={text}
        onChange={(event) => setText(event.target.value)}
        maxLength={MAX_GROUP_NAME_LENGTH}
        autoComplete="off"
        autoFocus
      />
      <div className="share-row">
        <button type="submit" className="button button-primary" disabled={busy}>
          Salva
        </button>
        <button type="button" className="button" onClick={close}>
          Annulla
        </button>
      </div>
      {problem !== null && (
        <p role="alert" className="error">
          {problem === "empty" ? EMPTY_GROUP_NAME_TEXT : NAME_NOT_SAVED_TEXT}
        </p>
      )}
    </form>
  );
}
