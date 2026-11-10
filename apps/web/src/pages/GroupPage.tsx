// Group page /g/:id: members, Discord channel (M2-T4), invites and drafts
// (M2-T5), and the link to the statistics (M8-T3).
import { draftTitle } from "@mtg-draft/shared";
import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  createInvite,
  getGroup,
  isApiError,
  type DraftSummary,
  type GroupView,
  type Invite,
  type Member,
  type User,
} from "../api";
import { HomeBackLink } from "../components/BackLink";
import { Avatar } from "../components/Avatar";
import { ChannelPanel } from "../components/ChannelPanel";
import { GroupNameTitle } from "../components/GroupNameTitle";
import { LoginGate } from "../components/LoginGate";
import { DRAFT_STATUS_TEXT } from "../draft-status";
import { displayName } from "../names";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { copyText, shareOrCopy } from "../share-link";
import { useCreateDraft } from "../use-create-draft";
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
        title="Playgroup"
        text="Entra con Discord per vedere il playgroup."
      />
    );
  }
  return <GroupLoader groupId={groupId} userId={user.id} />;
}

function GroupLoader({ groupId, userId }: { groupId: string; userId: string }) {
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
          <HomeBackLink />
          <h1>Playgroup non trovato</h1>
          <p>Il playgroup non esiste o non ne fai parte.</p>
        </section>
      );
    }
    return (
      <section className="stack">
        <HomeBackLink />
        <p role="alert" className="error">
          Non è stato possibile caricare il playgroup. Riprova più tardi.
        </p>
      </section>
    );
  }
  return <GroupDetails group={group.data} userId={userId} />;
}

function GroupDetails({
  group: loaded,
  userId,
}: {
  group: GroupView;
  userId: string;
}) {
  // The view after a rename; a reload of the page brings the loaded one.
  const [renamed, setRenamed] = useState<GroupView | null>(null);
  const group = renamed ?? loaded;
  return (
    <>
      <section className="stack">
        <HomeBackLink />
        <GroupNameTitle
          group={group}
          isOwner={group.ownerUserId === userId}
          onRenamed={setRenamed}
        />
      </section>
      <DraftList groupId={group.id} drafts={group.drafts} />
      <Link href={`/g/${group.id}/stats`} className="text-link">
        Statistiche
      </Link>
      <MemberList members={group.members} ownerUserId={group.ownerUserId} />
      <InvitePanel groupId={group.id} groupName={group.name} />
      <ChannelPanel
        groupId={group.id}
        channel={group.channel}
        canManage={group.ownerUserId === userId}
      />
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
              <Avatar name={name} url={member.avatarUrl} />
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

type CopyState = "idle" | "copied" | "manual";

function InvitePanel({
  groupId,
  groupName,
}: {
  groupId: string;
  groupName: string;
}) {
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
    copyText(url).then(
      () => setCopy("copied"),
      () => {
        urlInput.current?.select();
        setCopy("manual");
      },
    );
  }

  // No request before the share: the link already exists (A-041).
  function onShare(url: string): void {
    shareOrCopy({
      title: "DraftFromHome",
      text: `Entra nel playgroup ${groupName}`,
      url,
    }).then((result) => {
      if (result === "copied") {
        setCopy("copied");
      } else if (result === "copy-failed") {
        urlInput.current?.select();
        setCopy("manual");
      } else {
        setCopy("idle");
      }
    });
  }

  return (
    <section className="stack">
      <h2>Invita amici</h2>
      {invite === null ? (
        <>
          <p className="muted">
            Crea un link e mandalo a chi vuoi nel playgroup.
          </p>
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
          <div className="share-row">
            <button
              className="button button-primary"
              type="button"
              onClick={() => onCopy(invite.url)}
            >
              Copia link
            </button>
            {"share" in navigator && (
              <button
                className="button"
                type="button"
                onClick={() => onShare(invite.url)}
              >
                Condividi
              </button>
            )}
          </div>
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
  const { create, busy, failed } = useCreateDraft(groupId, (draft) =>
    navigate(`/d/${draft.id}`),
  );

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
                  {draftTitle(draft.name, draft.cubeName) ??
                    "Cubo da scegliere"}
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
        onClick={create}
        disabled={busy}
      >
        Nuovo draft
      </button>
      {failed && (
        <p role="alert" className="error">
          Non è stato possibile creare il draft. Riprova.
        </p>
      )}
    </section>
  );
}
