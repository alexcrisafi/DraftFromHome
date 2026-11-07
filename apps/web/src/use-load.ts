// Loads data for a page. `key` identifies the data: a new key loads again.
import { useEffect, useState } from "react";

export type LoadState<T> =
  | { status: "loading" }
  | { status: "ok"; data: T }
  | { status: "error"; error: unknown };

export function useLoad<T>(
  key: string | null,
  load: () => Promise<T>,
): LoadState<T> {
  const [state, setState] = useState<{ key: string; value: LoadState<T> }>();

  useEffect(() => {
    if (key === null) {
      return;
    }
    let active = true;
    load().then(
      (data) => {
        if (active) {
          setState({ key, value: { status: "ok", data } });
        }
      },
      (error: unknown) => {
        if (active) {
          setState({ key, value: { status: "error", error } });
        }
      },
    );
    return () => {
      active = false;
    };
    // `load` is a new function on every render: only the key decides.
  }, [key]);

  return state !== undefined && state.key === key
    ? state.value
    : { status: "loading" };
}
