// The inline result form of a match (M7-T4; requirements: Partite e
// risultati; A-003, A-025, D-043). Three steppers: games won by each player
// and drawn games. «Salva» is enabled only for a valid result; «Non giocata»
// marks the match as not played. A 409 already_reported hands the saved
// match to the caller.
import {
  isValidMatchResult,
  MATCH_BEST_OF,
  MATCH_WINS_NEEDED,
  type MatchResult,
} from "@mtg-draft/shared";
import { useState } from "react";
import { ApiError, postNotPlayed, postResult, type MatchView } from "../api";
import { useExpireOnUnauthorized } from "../session";

// The form starts from the saved result, else from 0-0-0.
function initialResult(match: MatchView): MatchResult {
  return match.status === "reported"
    ? {
        gamesHome: match.gamesHome ?? 0,
        gamesAway: match.gamesAway ?? 0,
        gamesDraw: match.gamesDraw ?? 0,
      }
    : { gamesHome: 0, gamesAway: 0, gamesDraw: 0 };
}

function saveErrorText(reason: unknown): string {
  if (reason instanceof ApiError && reason.status === 400) {
    return "Il risultato non è valido.";
  }
  if (reason instanceof ApiError && reason.status === 403) {
    return "Puoi inserire solo i risultati delle tue partite.";
  }
  return "Non è stato possibile salvare il risultato. Riprova.";
}

function Stepper({
  label,
  value,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="stepper">
      <span className="stepper-label" aria-hidden="true">
        {label}
      </span>
      <button
        type="button"
        className="button stepper-button"
        aria-label="Meno"
        disabled={disabled || value <= 0}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output className="stepper-value" aria-live="polite">
        {value}
      </output>
      <button
        type="button"
        className="button stepper-button"
        aria-label="Più"
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

export function MatchResultForm({
  match,
  homeName,
  awayName,
  onSaved,
  onConflict,
  onCancel,
}: {
  match: MatchView;
  homeName: string;
  awayName: string;
  onSaved: (match: MatchView) => void;
  onConflict: (saved: MatchView | undefined) => void;
  onCancel: () => void;
}) {
  const [result, setResult] = useState<MatchResult>(() => initialResult(match));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();
  const valid = isValidMatchResult(result);

  function set(key: keyof MatchResult, value: number): void {
    setResult((current) => ({ ...current, [key]: value }));
    setError(null);
  }

  function submit(write: () => Promise<MatchView>): void {
    setSaving(true);
    setError(null);
    write().then(onSaved, (reason: unknown) => {
      setSaving(false);
      if (expireOn401(reason)) {
        return;
      }
      if (
        reason instanceof ApiError &&
        reason.status === 409 &&
        reason.code === "already_reported"
      ) {
        // The body carries the saved match (D-043).
        onConflict(reason.details.match as MatchView | undefined);
        return;
      }
      setError(saveErrorText(reason));
    });
  }

  return (
    <div className="match-form stack-tight">
      <Stepper
        label={`Game vinte da ${homeName}`}
        value={result.gamesHome}
        max={MATCH_WINS_NEEDED}
        disabled={saving}
        onChange={(value) => set("gamesHome", value)}
      />
      <Stepper
        label={`Game vinte da ${awayName}`}
        value={result.gamesAway}
        max={MATCH_WINS_NEEDED}
        disabled={saving}
        onChange={(value) => set("gamesAway", value)}
      />
      <Stepper
        label="Game patte"
        value={result.gamesDraw}
        max={MATCH_BEST_OF}
        disabled={saving}
        onChange={(value) => set("gamesDraw", value)}
      />
      {!valid && (
        <p className="muted">
          Al meglio di {MATCH_BEST_OF}: da 1 a {MATCH_BEST_OF} game in tutto, al
          massimo {MATCH_WINS_NEEDED} vinte per giocatore.
        </p>
      )}
      <div className="match-form-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={!valid || saving}
          onClick={() => submit(() => postResult(match.id, result))}
        >
          Salva
        </button>
        <button
          type="button"
          className="button"
          disabled={saving}
          onClick={() => submit(() => postNotPlayed(match.id))}
        >
          Non giocata
        </button>
        <button
          type="button"
          className="button"
          disabled={saving}
          onClick={onCancel}
        >
          Annulla
        </button>
      </div>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
