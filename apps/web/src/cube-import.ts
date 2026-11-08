// Cube import, driven by the admin's browser (design: Import del cubo; D-024,
// D-037, D-039). The browser reads cubeJSON from CubeCobra, sends the compact
// list to the Worker, then calls the Worker again until the import is done.
import { parseCubeJson, parseCubeLink } from "@mtg-draft/shared";
import {
  importCubeNext,
  importCubeStart,
  type ImportResponse,
  type NotFoundCard,
} from "./api";
import { cubeJsonUrl } from "./externals";

// D-037: the browser waits at least this long between two import calls.
export const IMPORT_CALL_GAP_MS = 100;
// Same limits as the Worker (apps/worker/src/api/draft-import.ts, D-037).
export const MAX_CUBE_CARDS = 1000;
export const CUBE_NAME_MAX = 200;

export type CubeImportErrorCode =
  | "invalid_link"
  | "cube_not_found"
  | "rate_limited"
  | "cubecobra_unavailable"
  | "invalid_cube"
  | "empty_cube"
  | "too_many_cards";

// A problem with the cube itself, before any call to the Worker. Errors of
// the Worker API stay ApiError.
export class CubeImportError extends Error {
  readonly code: CubeImportErrorCode;

  constructor(code: CubeImportErrorCode) {
    super(`Cube import failed: ${code}`);
    this.name = "CubeImportError";
    this.code = code;
  }
}

export type ImportProgress =
  | { phase: "cubecobra" }
  // `batch` is the batch in progress, from 1 to `batches`; `foundCards` is
  // the number of cards found so far.
  | {
      phase: "cards";
      batch: number;
      batches: number;
      foundCards: number;
      notFound: NotFoundCard[];
    };

export type ImportResult = { notFound: NotFoundCard[] };

function abortError(): DOMException {
  return new DOMException("The import was stopped.", "AbortError");
}

// Waits `ms`, or rejects at once when the signal aborts.
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchCubeJson(
  cubeId: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  let res: Response;
  try {
    const init: RequestInit = {
      credentials: "omit",
      headers: { accept: "application/json" },
    };
    if (signal !== undefined) {
      init.signal = signal;
    }
    res = await fetch(cubeJsonUrl(cubeId), init);
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    throw new CubeImportError("cubecobra_unavailable");
  }
  if (res.status === 404) {
    // Private or unknown cube.
    throw new CubeImportError("cube_not_found");
  }
  if (res.status === 429) {
    throw new CubeImportError("rate_limited");
  }
  if (!res.ok) {
    throw new CubeImportError("cubecobra_unavailable");
  }
  try {
    return await res.json();
  } catch {
    throw new CubeImportError("invalid_cube");
  }
}

// Imports the cube of `link` into the draft. Throws CubeImportError, ApiError,
// or an AbortError when the signal aborts.
export async function runCubeImport(
  draftId: string,
  link: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: ImportProgress) => void;
  } = {},
): Promise<ImportResult> {
  const { signal, onProgress } = options;
  const cubeId = parseCubeLink(link);
  if (!cubeId.ok) {
    throw new CubeImportError("invalid_link");
  }

  onProgress?.({ phase: "cubecobra" });
  const cube = parseCubeJson(await fetchCubeJson(cubeId.value, signal));
  if (!cube.ok) {
    throw new CubeImportError("invalid_cube");
  }
  const { cards } = cube.value;
  if (cards.length === 0) {
    throw new CubeImportError("empty_cube");
  }
  if (cards.length > MAX_CUBE_CARDS) {
    throw new CubeImportError("too_many_cards");
  }

  let answer: ImportResponse = await importCubeStart(
    draftId,
    {
      cubecobraId: cubeId.value,
      cubeName: cube.value.name.slice(0, CUBE_NAME_MAX),
      cards,
    },
    signal,
  );
  const batches = Math.max(answer.batchesLeft, 1);
  const notFound: NotFoundCard[] = [];
  do {
    onProgress?.({
      phase: "cards",
      batch: Math.min(batches - answer.batchesLeft + 1, batches),
      batches,
      foundCards: answer.foundCards,
      notFound: [...notFound],
    });
    await sleep(IMPORT_CALL_GAP_MS, signal);
    answer = await importCubeNext(draftId, signal);
    notFound.push(...answer.notFound);
  } while (answer.status !== "done");
  return { notFound };
}
