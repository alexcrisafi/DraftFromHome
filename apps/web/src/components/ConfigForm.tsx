// Configuration of a draft before the start (M3-T4, M10-T6; requirements:
// Configurazione del draft; A-009, A-019, D-023, D-036, D-048, D-050). The
// fields come in this order: format, cards per pack; the packs per player
// are not chosen, they follow from the pack size and are shown as text. The
// players are not chosen either: they are the joined members (D-050). Every
// change is saved at once with one PATCH.
import {
  DRAFT_CONFIG_LIMITS,
  PLAYER_LIMITS,
  cubeCheckFor,
  formatDefaults,
  maxPlayersForCube,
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
      const { missing, players } = error.details;
      if (typeof missing !== "number") {
        return "Carte insufficienti per questa configurazione.";
      }
      return typeof players === "number"
        ? `Carte insufficienti per ${players} giocatori: mancano ${missing} carte.`
        : `Carte insufficienti: mancano ${missing} carte.`;
    }
    if (error.code === "draft_started") {
      return "Il draft è già iniziato: la configurazione non si può più cambiare.";
    }
  }
  return "Modifica non salvata. Riprova.";
}

export function ConfigForm({
  draft,
  joined,
  importing,
  onSaved,
  onChanged,
}: {
  draft: DraftView;
  // The joined members now (D-050): the cube check is for at least 2.
  joined: number;
  // A cube import is in progress: the Worker refuses changes until its end.
  importing: boolean;
  // The new view of the draft (also before the answer, then the answer).
  onSaved: (view: DraftView) => void;
  // The draft changed on the server: load it again.
  onChanged: () => void;
}) {
  const ids = {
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
      {!importing && <CubeCheck draft={draft} joined={joined} />}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

// Whether the found cards are enough for the joined members, at least 2
// (D-036, D-050), and, when the cube is not enough for 8, up to how many
// players it is. Computed here from the shown config and the joined list, so
// it follows a change before the answer of the Worker.
function CubeCheck({ draft, joined }: { draft: DraftView; joined: number }) {
  const available = draft.cube.cardCount;
  const players = Math.max(joined, PLAYER_LIMITS.min);
  const { required, missing, enough } = cubeCheckFor(
    draft.config,
    players,
    available,
  );
  if (draft.cube.syncedAt === null) {
    return (
      <p className="muted">
        Con {players} giocatori servono {required} carte. Importa il cubo per
        controllare se bastano.
      </p>
    );
  }
  return (
    <>
      {enough ? (
        <p className="muted">
          Con {players} giocatori servono {required} carte, ne hai {available}.
        </p>
      ) : (
        <p className="error">
          Carte insufficienti: con {players} giocatori mancano {missing} carte
          (servono {required}, ne hai {available}).
        </p>
      )}
      <EightWarning draft={draft} />
    </>
  );
}

// «Il cubo basta fino a K giocatori: con 8 mancano M carte.» (D-050). Not
// shown when the cube is not enough even for 2: the shortfall above says it.
function EightWarning({ draft }: { draft: DraftView }) {
  const available = draft.cube.cardCount;
  const upTo = maxPlayersForCube(draft.config, available);
  if (upTo >= PLAYER_LIMITS.max || upTo < PLAYER_LIMITS.min) {
    return null;
  }
  const { missing } = cubeCheckFor(draft.config, PLAYER_LIMITS.max, available);
  return (
    <p className="muted">
      Il cubo basta fino a {upTo} giocatori: con {PLAYER_LIMITS.max} mancano{" "}
      {missing} carte.
    </p>
  );
}
