import { fakeExternalFetch } from "@mtg-draft/fakes";
import { readRuntimeConfig, type RuntimeEnv } from "./config";

export type ExternalFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

// The fetch for every call to an external service (Discord, CubeCobra,
// Scryfall). Callers always use the real URLs; in fake mode the request is
// served in process by the fakes, without network (D-020).
export function createExternalFetch(env: RuntimeEnv): ExternalFetch {
  if (readRuntimeConfig(env).useFakes) {
    return (input, init) => fakeExternalFetch(new Request(input, init));
  }
  // Global fetch looked up at call time.
  return (input, init) => fetch(input, init);
}
