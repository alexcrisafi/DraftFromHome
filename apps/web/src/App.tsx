import { useEffect, useState } from "react";

type HealthStatus = "loading" | "ok" | "error";

const STATUS_TEXT: Record<HealthStatus, string> = {
  loading: "Controllo dello stato…",
  ok: "Stato API: ok",
  error: "Stato API: non raggiungibile",
};

const STATUS_COLOR: Record<HealthStatus, string> = {
  loading: "#555",
  ok: "#1b7f3b",
  error: "#b00020",
};

async function fetchHealth(signal: AbortSignal): Promise<HealthStatus> {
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

export function App() {
  const [status, setStatus] = useState<HealthStatus>("loading");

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
    <main
      style={{
        fontFamily: "system-ui, sans-serif",
        maxWidth: 480,
        margin: "0 auto",
        padding: "48px 16px",
        textAlign: "center",
      }}
    >
      <h1 style={{ fontSize: 28, margin: "0 0 16px" }}>MTG Draft</h1>
      <p
        data-testid="api-health"
        data-status={status}
        style={{ fontSize: 18, margin: 0, color: STATUS_COLOR[status] }}
      >
        {STATUS_TEXT[status]}
      </p>
    </main>
  );
}
