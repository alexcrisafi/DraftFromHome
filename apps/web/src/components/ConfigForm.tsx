// Configuration of a draft before the start (M3-T4; requirements:
// Configurazione del draft; A-009, A-019, D-023, D-036, D-048). The fields
// come in this order: players, format, cards per pack; the packs per player
// are not chosen, they follow from the pack size and are shown as text. Every
// change is saved at once with one PATCH.
import {
  DRAFT_CONFIG_LIMITS,
  formatDefaults,
  packSizeOptions,
  packsPerPlayerFor,
} from "@mtg-draft/shared";
import { useId, useState } from "react";
import { ApiError, patchDraft, type DraftPatch, type DraftView } from "../api";
import { WAIT_FOR_IMPORT_TEXT } from "./CubePanel";
import { useExpireOnUnauthorized } from "../session";

function range({ min, max }: { min: number; max: number }): number[] {
  const values: number[] = [];
  for (let value = min; value <= max; value += 1) {
    values.push(value);
  }
  return values;
}

const PLAYER_OPTIONS = range(DRAFT_CONFIG_LIMITS.players);
const PICK_OPTIONS = range(DRAFT_CONFIG_LIMITS.picksPerPass);

// D-048: the pack sizes of the select. A draft configured outside D-048
// through the API keeps its true size in the list, with no correction.
function packSizeChoices(picksPerPass: number, packSize: number): number[] {
  const options = packSizeOptions(picksPerPass);
  if (options.includes(packSize)) {
    return options;
  }
  return [...options, packSize].sort((a, b) => a - b);
}

// «3 pacchetti · 45 carte a testa» (D-048).
function packsText(packsPerPlayer: number, packSize: number): string {
  const packs =
    packsPerPlayer === 1 ? "1 pacchetto" : `${packsPerPlayer} pacchetti`;
  return `${packs} · ${packsPerPlayer * packSize} carte a testa`;
}

// The text of the 409 answers of PATCH /api/drafts/:id.
export function draftPatchErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "cube_not_imported") {
      return "Importa prima il cubo.";
    }
    if (error.code === "cube_too_small") {
      const missing = error.details.missing;
      return typeof missing === "number"
        ? `Carte insufficienti: mancano ${missing} carte.`
        : "Carte insufficienti per questa configurazione.";
    }
    if (error.code === "draft_started") {
      return "Il draft è già iniziato: la configurazione non si può più cambiare.";
    }
  }
  return "Modifica non salvata. Riprova.";
}

export function ConfigForm({
  draft,
  importing,
  onSaved,
  onChanged,
}: {
  draft: DraftView;
  // A cube import is in progress: the Worker refuses changes until its end.
  importing: boolean;
  // The new view of the draft (also before the answer, then the answer).
  onSaved: (view: DraftView) => void;
  // The draft changed on the server: load it again.
  onChanged: () => void;
}) {
  const ids = {
    players: useId(),
    format: useId(),
    packSize: useId(),
    packs: useId(),
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();
  const { config } = draft;

  function save(patch: DraftPatch): void {
    const before = draft;
    onSaved({ ...draft, config: { ...draft.config, ...patch } });
    setSaving(true);
    setError(null);
    patchDraft(draft.id, patch).then(
      (view) => {
        setSaving(false);
        onSaved(view);
      },
      (reason: unknown) => {
        setSaving(false);
        onSaved(before);
        if (expireOn401(reason)) {
          return;
        }
        setError(draftPatchErrorText(reason));
        if (reason instanceof ApiError && reason.status === 409) {
          onChanged();
        }
      },
    );
  }

  function onFormat(picksPerPass: number): void {
    // D-048: a format change goes to the format default.
    save({ picksPerPass, ...formatDefaults(picksPerPass) });
  }

  function onPackSize(packSize: number): void {
    // D-048: the packs per player follow from the pack size.
    const packsPerPlayer = packsPerPlayerFor(packSize);
    save(
      packsPerPlayer === undefined
        ? { packSize }
        : { packSize, packsPerPlayer },
    );
  }

  return (
    <section className="stack">
      <h2>Configurazione</h2>
      {importing && <p className="muted">{WAIT_FOR_IMPORT_TEXT}</p>}
      <fieldset className="config" disabled={saving || importing}>
        <div className="field">
          <label className="field-label" htmlFor={ids.players}>
            Giocatori
          </label>
          <select
            id={ids.players}
            value={config.players}
            onChange={(event) => save({ players: Number(event.target.value) })}
          >
            {PLAYER_OPTIONS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={ids.format}>
            Formato
          </label>
          <select
            id={ids.format}
            value={config.picksPerPass}
            onChange={(event) => onFormat(Number(event.target.value))}
          >
            {PICK_OPTIONS.map((value) => (
              <option key={value} value={value}>
                Pick {value}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={ids.packSize}>
            Carte per pacchetto
          </label>
          <select
            id={ids.packSize}
            value={config.packSize}
            onChange={(event) => onPackSize(Number(event.target.value))}
          >
            {packSizeChoices(config.picksPerPass, config.packSize).map(
              (value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ),
            )}
          </select>
        </div>
        <div className="field">
          <span className="field-label" id={ids.packs}>
            Pacchetti per giocatore
          </span>
          <output aria-labelledby={ids.packs}>
            {packsText(config.packsPerPlayer, config.packSize)}
          </output>
        </div>
      </fieldset>
      {!importing && <CubeCheck draft={draft} />}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

// Whether the found cards are enough for the configuration (D-036).
function CubeCheck({ draft }: { draft: DraftView }) {
  const { required, available, missing, enough } = draft.cubeCheck;
  if (draft.cube.syncedAt === null) {
    return (
      <p className="muted">
        Servono {required} carte. Importa il cubo per controllare se bastano.
      </p>
    );
  }
  if (enough) {
    return (
      <p className="muted">
        Servono {required} carte, ne hai {available}.
      </p>
    );
  }
  return (
    <p className="error">
      Carte insufficienti: mancano {missing} carte (servono {required}, ne hai{" "}
      {available}).
    </p>
  );
}
