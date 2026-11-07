// API status in the footer of every page (M0-T2): data-testid="api-health"
// with data-status loading | ok | error.
import { useEffect, useState } from "react";

type Status = "loading" | "ok" | "error";

const STATUS_TEXT: Record<Status, string> = {
  loading: "Controllo dello stato…",
  ok: "Stato API: ok",
  error: "Stato API: non raggiungibile",
};

async function fetchHealth(signal: AbortSignal): Promise<Status> {
  const res = await fetch("/api/health", { signal });
  if (!res.ok) {
    return "error";
  }
  const body: unknown = await res.json();
  const isOk =
    typeof body === "object" &&
    body !== null &&
    "ok" in body &&
    body.ok === true;
  return isOk ? "ok" : "error";
}

export function HealthStatus() {
  const [status, setStatus] = useState<Status>("loading");

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal).then(setStatus, () => {
      if (!controller.signal.aborted) {
        setStatus("error");
      }
    });
    return () => controller.abort();
  }, []);

  return (
    <footer className="footer">
      <p className="health" data-testid="api-health" data-status={status}>
        {STATUS_TEXT[status]}
      </p>
    </footer>
  );
}
