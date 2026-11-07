// Group page /g/:id: members, Discord channel, invites and drafts (M2-T5).
import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  createDraft,
  createInvite,
  getGroup,
  isApiError,
  type DraftSummary,
  type GroupView,
  type Invite,
  type Member,
  type User,
} from "../api";
import { Avatar } from "../components/Avatar";
import { LoginGate } from "../components/LoginGate";
import { DRAFT_STATUS_TEXT } from "../draft-status";
import { displayName } from "../names";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";

const expiryFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});

export function GroupPage({
  groupId,
  user,
}: {
  groupId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/g/${groupId}`}
        title="Gruppo"
        text="Entra con Discord per vedere il gruppo."
      />
    );
  }
  return <GroupLoader groupId={groupId} />;
}

function GroupLoader({ groupId }: { groupId: string }) {
  const group = useLoad(`group:${groupId}`, () => getGroup(groupId));
  useExpireOnLoadError(group.status === "error" ? group.error : undefined);

  // A 401 expires the session: the login gate replaces this page.
  if (
    group.status === "loading" ||
    (group.status === "error" && isApiError(group.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (group.status === "error") {
    if (isApiError(group.error, 404)) {
      return (
        <section className="stack">
          <h1>Gruppo non trovato</h1>
          <p>Il gruppo non esiste o non ne fai parte.</p>
          <Link href="/" className="text-link">
            Torna ai tuoi gruppi
          </Link>
        </section>
      );
    }
    return (
      <p role="alert" className="error">
        Non è stato possibile caricare il gruppo. Riprova più tardi.
      </p>
    );
  }
  return <GroupDetails group={group.data} />;
}

function GroupDetails({ group }: { group: GroupView }) {
  return (
    <>
      <section className="stack">
        <Link href="/" className="text-link">
          ← I tuoi gruppi
        </Link>
        <h1>{group.name}</h1>
      </section>
      <MemberList members={group.members} ownerUserId={group.ownerUserId} />
      <ChannelStatus channel={group.channel} />
      <InvitePanel groupId={group.id} />
      <DraftList groupId={group.id} drafts={group.drafts} />
    </>
  );
}

function MemberList({
  members,
  ownerUserId,
}: {
  members: Member[];
  ownerUserId: string;
}) {
  return (
    <section className="stack">
      <h2>Membri ({members.length})</h2>
      <ul className="list">
        {members.map((member) => {
          const name = displayName(member);
          return (
            <li key={member.userId} className="member">
              <Avatar name={name} />
              <span className="member-names">
                <span className="list-title">{name}</span>
                <span className="muted">@{member.username}</span>
              </span>
              {member.userId === ownerUserId && (
                <span className="badge">proprietario</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ChannelStatus({ channel }: { channel: GroupView["channel"] }) {
  let text = "Da collegare";
  if (channel.linked) {
    text =
      channel.status === "invalid" ? "Collegato, ma non funziona" : "Collegato";
  }
  return (
    <section className="stack">
      <h2>Canale Discord</h2>
      <p
        className="channel-status"
        data-testid="channel-status"
        data-linked={String(channel.linked)}
      >
        <span
          className={channel.linked ? "dot dot-ok" : "dot dot-off"}
          aria-hidden="true"
        />
        {text}
      </p>
      <p className="muted">Le notifiche dei draft arrivano in questo canale.</p>
    </section>
  );
}

type CopyState = "idle" | "copied" | "manual";

function InvitePanel({ groupId }: { groupId: string }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copy, setCopy] = useState<CopyState>("idle");
  const urlInput = useRef<HTMLInputElement>(null);
  const expireOn401 = useExpireOnUnauthorized();

  function onCreate(): void {
    setBusy(true);
    setError(false);
    createInvite(groupId).then(
      (created) => {
        setInvite(created);
        setCopy("idle");
        setBusy(false);
      },
      (reason: unknown) => {
        setBusy(false);
        if (!expireOn401(reason)) {
          setError(true);
        }
      },
    );
  }

  // writeText runs in the click handler, before any await: iOS refuses to
  // copy after an await (D-038).
  function onCopy(url: string): void {
    let copied: Promise<void>;
    try {
      copied = navigator.clipboard.writeText(url);
    } catch (reason) {
      copied = Promise.reject(reason);
    }
    copied.then(
      () => setCopy("copied"),
      () => {
        urlInput.current?.select();
        setCopy("manual");
      },
    );
  }

  return (
    <section className="stack">
      <h2>Invita amici</h2>
      {invite === null ? (
        <>
          <p className="muted">Crea un link e mandalo a chi vuoi nel gruppo.</p>
          <button
            className="button button-primary"
            type="button"
            onClick={onCreate}
            disabled={busy}
          >
            Crea link d&apos;invito
          </button>
        </>
      ) : (
        <>
          <label className="field">
            <span className="field-label">Link d&apos;invito</span>
            <input
              ref={urlInput}
              className="invite-url"
              data-testid="invite-url"
              value={invite.url}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <p className="muted">
            Valido fino al {expiryFormat.format(new Date(invite.expiresAt))}.
          </p>
          <button
            className="button button-primary"
            type="button"
            onClick={() => onCopy(invite.url)}
          >
            Copia link
          </button>
          <p role="status" className="status">
            {copy === "copied" && "Link copiato"}
            {copy === "manual" && "Copia il link a mano: è già selezionato."}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          Non è stato possibile creare il link. Riprova.
        </p>
      )}
    </section>
  );
}

function DraftList({
  groupId,
  drafts,
}: {
  groupId: string;
  drafts: DraftSummary[];
}) {
  const [, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();

  function onCreate(): void {
    setBusy(true);
    setError(false);
    createDraft(groupId).then(
      (draft) => navigate(`/d/${draft.id}`),
      (reason: unknown) => {
        setBusy(false);
        if (!expireOn401(reason)) {
          setError(true);
        }
      },
    );
  }

  return (
    <section className="stack">
      <h2>Draft</h2>
      {drafts.length === 0 ? (
        <p className="muted">Nessun draft per ora.</p>
      ) : (
        <ul className="list">
          {drafts.map((draft) => (
            <li key={draft.id}>
              <Link href={`/d/${draft.id}`} className="list-link">
                <span className="list-title">
                  {draft.cubeName ?? "Cubo da scegliere"}
                </span>
                <span className="badge">{DRAFT_STATUS_TEXT[draft.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <button
        className="button button-primary"
        type="button"
        onClick={onCreate}
        disabled={busy}
      >
        Nuovo draft
      </button>
      {error && (
        <p role="alert" className="error">
          Non è stato possibile creare il draft. Riprova.
        </p>
      )}
    </section>
  );
}
