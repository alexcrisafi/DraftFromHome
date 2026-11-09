// «Crea gruppo» in the ☰ menu (M10-T3) asks the home to focus the name
// field of «Nuovo gruppo». Module-level counters, because the home may not
// be mounted yet when the menu asks, and every tap must work again on the
// home already open.
import { useSyncExternalStore } from "react";

let requested = 0;
let handled = 0;
const listeners = new Set<() => void>();

export function requestCreateGroupFocus(): void {
  requested += 1;
  for (const listener of listeners) {
    listener();
  }
}

// True once per request: the caller focuses the field.
export function consumeCreateGroupFocus(): boolean {
  if (handled === requested) {
    return false;
  }
  handled = requested;
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): number {
  return requested;
}

// The request counter: a new value re-renders the caller.
export function useCreateGroupFocusRequest(): number {
  return useSyncExternalStore(subscribe, snapshot);
}
