// Cube of a draft in setup or lobby (M3-T4): the CubeCobra link, «Importa»
// or «Sincronizza», the import progress, the found cards and the cards the
// catalog did not find (design: Import del cubo; D-024, D-037, D-039).
import { parseCubeLink } from "@mtg-draft/shared";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, type DraftView, type NotFoundCard } from "../api";
import {
  CubeImportError,
  MAX_CUBE_CARDS,
  runCubeImport,
  type CubeImportErrorCode,
  type ImportProgress,
} from "../cube-import";
import { loadNotFound, saveNotFound } from "../not-found-store";
import { useExpireOnUnauthorized } from "../session";

const CUBE_LINK_EXAMPLE = "https://cubecobra.com/cube/list/<id>";

const CUBE_ERROR_TEXT: Record<CubeImportErrorCode, string> = {
  invalid_link: `Il link non è di un cubo CubeCobra. Esempio: ${CUBE_LINK_EXAMPLE}`,
  cube_not_found:
    "Cubo non trovato o privato. Su CubeCobra apri le impostazioni del cubo e metti la visibilità su «non in elenco» (Unlisted) o «pubblico», poi riprova.",
  rate_limited:
    "CubeCobra ha ricevuto troppe richieste. Aspetta un minuto e riprova.",
  cubecobra_unavailable: "CubeCobra non risponde. Riprova tra poco.",
  invalid_cube: "Non riesco a leggere il cubo da CubeCobra.",
  empty_cube: "Il cubo non ha carte nella lista principale.",
  too_many_cards: `Il cubo ha più di ${MAX_CUBE_CARDS} carte: non si può importare.`,
};

const syncedFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});

function cubeLinkOf(cubecobraId: string | null): string {
  return cubecobraId === null
    ? ""
    : `https://cubecobra.com/cube/list/${cubecobraId}`;
}

// The Worker has a cube whose import did not finish yet: the configuration
// cannot be saved until it does (409 cube_not_imported).
export function isCubeImportPending(draft: DraftView): boolean {
  return draft.cube.cubecobraId !== null && draft.cube.syncedAt === null;
}

// The hint next to the controls that wait for the end of the import.
export const WAIT_FOR_IMPORT_TEXT = "Aspetta la fine dell'import";

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function errorText(error: unknown): string {
  if (error instanceof CubeImportError) {
    return CUBE_ERROR_TEXT[error.code];
  }
  if (error instanceof ApiError) {
    if (error.code === "draft_started") {
      return "Il draft è già iniziato: il cubo non si può più cambiare.";
    }
    if (error.code === "catalog_unavailable") {
      return "Il catalogo delle carte non risponde. Riprova tra poco.";
    }
  }
  return "Import non riuscito. Riprova.";
}

export function CubePanel({
  draft,
  onChanged,
  onImporting,
}: {
  draft: DraftView;
  // The draft changed on the server: load it again.
  onChanged: () => void;
  // The import loop of this page started (true) or stopped (false).
  onImporting: (running: boolean) => void;
}) {
  const inputId = useId();
  const [link, setLink] = useState(() => cubeLinkOf(draft.cube.cubecobraId));
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<NotFoundCard[]>(() =>
    loadNotFound(draft.id),
  );
  const controller = useRef<AbortController | null>(null);
  const expireOn401 = useExpireOnUnauthorized();

  // Stop the import when the page goes away.
  useEffect(() => () => controller.current?.abort(), []);

  const linkedId = parseCubeLink(link);
  const isSync =
    draft.cube.syncedAt !== null &&
    linkedId.ok &&
    linkedId.value === draft.cube.cubecobraId;
  const running = progress !== null;

  useEffect(() => {
    onImporting(running);
    return () => onImporting(false);
  }, [running, onImporting]);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (running) {
      return;
    }
    const current = new AbortController();
    controller.current = current;
    setError(null);
    setProgress({ phase: "cubecobra" });
    runCubeImport(draft.id, link, {
      signal: current.signal,
      onProgress: (next) => {
        setProgress(next);
        if (next.phase === "cards") {
          // The start call replaced the cube: the old list is gone (D-039).
          setNotFound(next.notFound);
          saveNotFound(draft.id, next.notFound);
        }
      },
    }).then(
      (result) => {
        setNotFound(result.notFound);
        saveNotFound(draft.id, result.notFound);
        setProgress(null);
        onChanged();
      },
      (reason: unknown) => {
        if (isAbort(reason)) {
          return;
        }
        setProgress(null);
        if (expireOn401(reason)) {
          return;
        }
        setError(errorText(reason));
        if (reason instanceof ApiError) {
          onChanged();
        }
      },
    );
  }

  return (
    <section className="stack">
      <h2>Cubo</h2>
      {progress?.phase === "cards" && (
        <p className="cube-summary">
          Import in corso: {progress.foundCards} carte trovate finora
        </p>
      )}
      {!running && isCubeImportPending(draft) && (
        <p className="cube-summary">
          Import in corso: {draft.cube.cardCount} carte trovate finora
        </p>
      )}
      {draft.cube.syncedAt !== null && !running && (
        <div className="stack-tight">
          <p className="cube-summary">
            {draft.cube.name !== null && draft.cube.name !== "" && (
              <>
                <span className="list-title">{draft.cube.name}</span>
                {" · "}
              </>
            )}
            {draft.cube.cardCount} carte trovate
          </p>
          <p className="muted">
            Ultima sincronizzazione:{" "}
            {syncedFormat.format(new Date(draft.cube.syncedAt))}
          </p>
        </div>
      )}
      <form className="stack" onSubmit={onSubmit} noValidate>
        <div className="field">
          <label className="field-label" htmlFor={inputId}>
            Link del cubo CubeCobra
          </label>
          <input
            id={inputId}
            value={link}
            onChange={(event) => setLink(event.target.value)}
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            placeholder={CUBE_LINK_EXAMPLE}
            disabled={running}
          />
        </div>
        <p className="muted">
          Il cubo deve essere pubblico o «non in elenco» su CubeCobra.
        </p>
        <button
          className="button button-primary"
          type="submit"
          disabled={running || link.trim() === ""}
        >
          {isSync ? "Sincronizza" : "Importa"}
        </button>
      </form>
      {progress !== null && <ImportProgressView progress={progress} />}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notFound.length > 0 && <NotFoundList cards={notFound} />}
    </section>
  );
}

function ImportProgressView({ progress }: { progress: ImportProgress }) {
  if (progress.phase === "cubecobra") {
    return (
      <div className="stack-tight">
        <progress className="progress" aria-label="Import del cubo" />
        <p role="status" className="muted">
          Lettura del cubo da CubeCobra…
        </p>
      </div>
    );
  }
  return (
    <div className="stack-tight">
      <progress
        className="progress"
        aria-label="Import del cubo"
        max={progress.batches}
        value={progress.batch - 1}
      />
      <p role="status" className="muted">
        Lotto {progress.batch} di {progress.batches}
      </p>
    </div>
  );
}

function NotFoundList({ cards }: { cards: NotFoundCard[] }) {
  return (
    <div className="notice stack-tight" data-testid="not-found-cards">
      <p className="field-label">Carte non trovate ({cards.length})</p>
      <p className="muted">
        Queste carte non sono nel catalogo e non entrano nel draft.
      </p>
      <ul className="plain-list">
        {cards.map((card) => (
          <li key={card.cardIdx}>{card.name}</li>
        ))}
      </ul>
    </div>
  );
}
