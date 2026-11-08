// Refreshes the data of a draft screen (D-041): every POLL_INTERVAL_MS while
// the page is visible, and at once when it returns to the foreground.
import { useEffect, useRef } from "react";

export const POLL_INTERVAL_MS = 30_000;

function isVisible(): boolean {
  return document.visibilityState === "visible";
}

export type PollingOptions = {
  // Refresh on the return to the foreground even when `enabled` is false:
  // `enabled` then gates the interval only (M10-T1 home). Default false.
  foregroundAlways?: boolean;
};

// `refresh` may change on every render: the latest one is called. The
// caller drops answers that are older than its latest request.
export function usePolling(
  refresh: () => void,
  intervalMs: number = POLL_INTERVAL_MS,
  enabled = true,
  { foregroundAlways = false }: PollingOptions = {},
): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    if (!enabled && !foregroundAlways) {
      return;
    }
    const tick = (): void => {
      // Skip the ticks while the tab is in the background.
      if (isVisible()) {
        latest.current();
      }
    };
    const timer = enabled ? setInterval(tick, intervalMs) : undefined;
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [intervalMs, enabled, foregroundAlways]);
}
