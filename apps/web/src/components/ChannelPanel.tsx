// «Canale Discord» of the group page (M2-T4; design: Collegare il canale del
// gruppo; D-044). Any member links the channel: with OAuth2
// (webhook.incoming, a full-page navigation) or, as plan B, by pasting the
// URL of a webhook made in the channel settings. The webhook URL is a
// secret: it is only sent to the Worker, never shown back.
import { useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  putGroupWebhook,
  webhookLinkUrl,
  type GroupView,
} from "../api";
import { useExpireOnUnauthorized } from "../session";

type Channel = GroupView["channel"];

type ChannelState = "none" | "ok" | "invalid";

function channelState(channel: Channel): ChannelState {
  if (!channel.linked) {
    return "none";
  }
  return channel.status === "invalid" ? "invalid" : "ok";
}

// Short label of the status line (M2-T5 contract: «Collegato» /
// «Da collegare»).
const STATUS_LABEL: Record<ChannelState, string> = {
  none: "Da collegare",
  ok: "Collegato",
  invalid: "Da ricollegare",
};

const DOT_CLASS: Record<ChannelState, string> = {
  none: "dot dot-off",
  ok: "dot dot-ok",
  invalid: "dot dot-warn",
};

const DISCORD_DOWN_TEXT = "Discord non risponde, riprova.";

// Answers of PUT /api/groups/:id/webhook, by `error` code.
const WEBHOOK_ERROR_TEXT: Readonly<Record<string, string>> = {
  invalid_request: "Non è un URL di webhook Discord.",
  invalid_webhook: "Discord non riconosce questo webhook.",
  discord_error: DISCORD_DOWN_TEXT,
  webhook_not_configured: "Collegamento non configurato sul server.",
};

const WEBHOOK_URL_EXAMPLE = "https://discord.com/api/webhooks/…";

function webhookErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const text = WEBHOOK_ERROR_TEXT[error.code];
    if (text !== undefined) {
      return text;
    }
    if (error.status === 502) {
      return DISCORD_DOWN_TEXT;
    }
    if (error.status === 404) {
      return "Il gruppo non esiste o non ne fai parte.";
    }
  }
  return "Non è stato possibile salvare il webhook. Riprova.";
}

export function ChannelPanel({
  groupId,
  channel: initialChannel,
}: {
  groupId: string;
  channel: Channel;
}) {
  const [channel, setChannel] = useState(initialChannel);
  const state = channelState(channel);

  return (
    <section className="stack">
      <h2>Canale Discord</h2>
      <p
        className="channel-status"
        data-testid="channel-status"
        data-linked={String(channel.linked)}
        data-status={state}
      >
        <span className={DOT_CLASS[state]} aria-hidden="true" />
        {STATUS_LABEL[state]}
      </p>
      {state === "none" && (
        <p className="muted">Nessun canale collegato: niente notifiche.</p>
      )}
      {state === "ok" && (
        <p className="muted">
          Canale collegato. Le notifiche dei draft arrivano lì.
        </p>
      )}
      {state === "invalid" && (
        <p className="warning" role="alert">
          Canale da ricollegare: Discord non accetta più il webhook e le
          notifiche non arrivano.
        </p>
      )}
      <a
        className={state === "ok" ? "button" : "button button-primary"}
        href={webhookLinkUrl(groupId)}
      >
        {state === "ok" ? "Cambia canale" : "Collega canale"}
      </a>
      <p className="muted">
        Discord ti chiede server e canale. Serve il permesso «Gestisci webhook»
        su quel canale.
      </p>
      <WebhookUrlForm groupId={groupId} onLinked={setChannel} />
    </section>
  );
}

// Plan B: paste the URL of a webhook (D-044). Collapsed by default.
function WebhookUrlForm({
  groupId,
  onLinked,
}: {
  groupId: string;
  onLinked: (channel: Channel) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const helpId = useId();
  const expireOn401 = useExpireOnUnauthorized();
  const trimmed = url.trim();

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (trimmed === "" || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    putGroupWebhook(groupId, trimmed).then(
      (view) => {
        setBusy(false);
        setUrl("");
        setSaved(true);
        onLinked(view.channel);
        if (details.current !== null) {
          details.current.open = false;
        }
      },
      (reason: unknown) => {
        setBusy(false);
        if (!expireOn401(reason)) {
          setError(webhookErrorText(reason));
        }
      },
    );
  }

  return (
    <>
      <details ref={details} className="disclosure">
        <summary>Oppure incolla l&apos;URL di un webhook</summary>
        <form className="stack disclosure-body" onSubmit={onSubmit} noValidate>
          <p className="muted" id={helpId}>
            Su Discord: impostazioni del canale → Integrazioni → Webhook → Nuovo
            webhook → Copia URL webhook.
          </p>
          <label className="field">
            <span className="field-label">URL del webhook</span>
            <input
              name="webhook-url"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={WEBHOOK_URL_EXAMPLE}
              aria-describedby={helpId}
              value={url}
              onChange={(event) => {
                setUrl(event.currentTarget.value);
                setError(null);
              }}
            />
          </label>
          <button
            className="button button-primary"
            type="submit"
            disabled={busy || trimmed === ""}
          >
            Salva
          </button>
          {error !== null && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </form>
      </details>
      <p role="status" className="status">
        {saved && "Webhook salvato."}
      </p>
    </>
  );
}
