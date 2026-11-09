// «Canale Discord» of the group page (M2-T4, M10-T5; design: Collegare il
// canale del gruppo, Chi vede cosa; D-044, D-055). Only the group owner
// links or changes the channel: with OAuth2 (webhook.incoming, a full-page
// navigation) or, as plan B, by pasting the URL of a webhook made in the
// channel settings. The other members see the status and a link to the
// channel on Discord. The webhook URL is a secret: it is only sent to the
// Worker, never shown back.
import { useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  putGroupWebhook,
  webhookLinkUrl,
  type GroupView,
} from "../api";
import { useExpireOnUnauthorized } from "../session";

type Channel = GroupView["channel"];

const DISCORD_ID = /^\d+$/;

// https://discord.com/channels/<guild_id>/<channel_id> when the channel is
// linked and both ids are Discord ids; null otherwise (M10-T5-AC8).
export function discordChannelUrl(channel: Channel): string | null {
  // A missing id reads as null, and "" is not a Discord id.
  const guildId = channel.guildId ?? "";
  const channelId = channel.channelId ?? "";
  if (
    !channel.linked ||
    !DISCORD_ID.test(guildId) ||
    !DISCORD_ID.test(channelId)
  ) {
    return null;
  }
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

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
      return "Il playgroup non esiste o non ne fai parte.";
    }
  }
  return "Non è stato possibile salvare il webhook. Riprova.";
}

export function ChannelPanel({
  groupId,
  channel: initialChannel,
  canManage,
}: {
  groupId: string;
  channel: Channel;
  // True for the group owner only (D-055).
  canManage: boolean;
}) {
  const [channel, setChannel] = useState(initialChannel);
  const state = channelState(channel);
  const channelUrl = discordChannelUrl(channel);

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
      {canManage ? (
        <OwnerStatusText state={state} />
      ) : (
        <MemberStatusText state={state} />
      )}
      {channelUrl !== null && (
        <a
          className="button"
          href={channelUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Apri il canale su Discord
        </a>
      )}
      {canManage ? (
        <>
          <a
            className={state === "ok" ? "button" : "button button-primary"}
            href={webhookLinkUrl(groupId)}
          >
            {state === "ok" ? "Cambia canale" : "Collega canale"}
          </a>
          <p className="muted">
            Discord ti chiede server e canale. Serve il permesso «Gestisci
            webhook» su quel canale.
          </p>
          <WebhookUrlForm groupId={groupId} onLinked={setChannel} />
        </>
      ) : (
        state === "ok" && (
          <p className="muted">
            Solo il proprietario del playgroup può cambiare il canale.
          </p>
        )
      )}
    </section>
  );
}

function OwnerStatusText({ state }: { state: ChannelState }) {
  switch (state) {
    case "none":
      return (
        <p className="muted">Nessun canale collegato: niente notifiche.</p>
      );
    case "ok":
      return (
        <p className="muted">
          Canale collegato. Le notifiche dei draft arrivano lì.
        </p>
      );
    case "invalid":
      return (
        <p className="warning" role="alert">
          Canale da ricollegare: Discord non accetta più il webhook e le
          notifiche non arrivano.
        </p>
      );
  }
}

// A member who is not the owner cannot fix the channel: they ask the owner
// (M10-T5-AC9).
function MemberStatusText({ state }: { state: ChannelState }) {
  switch (state) {
    case "none":
      return (
        <p className="muted">
          Nessun canale collegato: chiedi al proprietario del playgroup di
          collegarlo.
        </p>
      );
    case "ok":
      return (
        <p className="muted">
          Canale collegato. Le notifiche dei draft arrivano lì.
        </p>
      );
    case "invalid":
      return (
        <p className="warning" role="alert">
          Canale da ricollegare: Discord non lo accetta più e le notifiche non
          arrivano. Chiedi al proprietario di ricollegarlo.
        </p>
      );
  }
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
