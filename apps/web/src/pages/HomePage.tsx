// Home: login when logged out; when logged in the user's drafts (M10-T1,
// D-052) and the groups (M2-T5). A group is created with «+ Crea playgroup»
// at the end of the list (D-091, M10-T33).
import { draftTitle } from "@mtg-draft/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  isApiError,
  listGroups,
  listMyDrafts,
  type GroupListItem,
  type MyDraft,
  type User,
} from "../api";
import { LoginPanel } from "../components/LoginPanel";
import { myDraftHref, myDraftStateText } from "../my-drafts";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";
import { usePolling } from "../use-polling";

// DEV-011: the home refreshes every 60 s while a draft is active, and on
// every return to the foreground.
export const HOME_POLL_INTERVAL_MS = 60_000;

export function HomePage({ user }: { user: User | null }) {
  if (user === null) {
    return (
      <section className="stack">
        <h1>DraftFromHome</h1>
        <p>Draft asincroni di Magic con gli amici, dal telefono.</p>
        <LoginPanel />
      </section>
    );
  }
  return <SignedInHome user={user} />;
}

function SignedInHome({ user }: { user: User }) {
  return (
    <>
      <h1 className="home-visually-hidden">Home</h1>
      <MyDrafts />
      <GroupList user={user} />
    </>
  );
}

function GroupList({ user }: { user: User }) {
  const groups = useLoad(`groups:${user.id}`, listGroups);
  useExpireOnLoadError(groups.status === "error" ? groups.error : undefined);

  return (
    <section className="stack">
      <h2>I tuoi playgroup</h2>
      {groups.status === "loading" && <p className="muted">Caricamento…</p>}
      {groups.status === "error" && !isApiError(groups.error, 401) && (
        <p role="alert" className="error">
          Non è stato possibile caricare i playgroup. Riprova più tardi.
        </p>
      )}
      {groups.status === "ok" && groups.data.length === 0 && (
        <p className="muted">
          Non sei ancora in un playgroup: creane uno o apri un link
          d&apos;invito.
        </p>
      )}
      {groups.status === "ok" && groups.data.length > 0 && (
        <ul className="list">
          {groups.data.map((group) => (
            <GroupItem key={group.id} group={group} userId={user.id} />
          ))}
        </ul>
      )}
      <Link href="/gruppi/nuovo" className="create-link">
        <span aria-hidden="true">+</span> Crea playgroup
      </Link>
    </section>
  );
}

// The user's drafts above the groups, only when there are some (A-038).
function MyDrafts() {
  const [drafts, setDrafts] = useState<MyDraft[] | null>(null);
  const [failed, setFailed] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins (polling, D-041).
  const ticket = useRef(0);

  const reload = useCallback(() => {
    const mine = ++ticket.current;
    listMyDrafts().then(
      (next) => {
        if (ticket.current === mine) {
          setDrafts(next);
          setFailed(false);
        }
      },
      // A failed refresh keeps the last data; the next tick tries again.
      (reason: unknown) => {
        if (ticket.current === mine) {
          if (!expireOn401(reason)) {
            setFailed(true);
          }
        }
      },
    );
  }, [expireOn401]);

  useEffect(reload, [reload]);
  // Matches last weeks: they do not need the 60 s polling.
  const active =
    drafts?.some(
      (draft) => draft.state.kind !== "deck" && draft.state.kind !== "matches",
    ) ?? false;
  // The 60 s interval only with an active draft; the foreground refresh
  // always (AC8), so a new draft shows up on the return to the app.
  usePolling(reload, HOME_POLL_INTERVAL_MS, active, { foregroundAlways: true });

  if (drafts === null && failed) {
    return (
      <p role="alert" className="error">
        Non è stato possibile caricare i tuoi draft. Riprova più tardi.
      </p>
    );
  }
  if (drafts === null || drafts.length === 0) {
    return null;
  }
  return (
    <section className="stack" aria-labelledby="home-drafts-title">
      <h2 id="home-drafts-title">I tuoi draft</h2>
      <ul className="list">
        {drafts.map((draft) => (
          <DraftItem key={draft.id} draft={draft} />
        ))}
      </ul>
    </section>
  );
}

function DraftAction({ draft }: { draft: MyDraft }) {
  const href = myDraftHref(draft);
  switch (draft.state.kind) {
    case "pick":
      return (
        <Link href={href} className="button button-primary">
          Scegli
        </Link>
      );
    case "waiting":
      return (
        <Link href={href} className="button">
          Vai al tavolo
        </Link>
      );
    case "lobby":
      return (
        <Link href={href} className="button">
          Apri il draft
        </Link>
      );
    case "matches":
      return (
        <Link href={href} className="button">
          Partite
        </Link>
      );
    case "deck":
      return (
        <Link href={href} className="button">
          Costruisci il mazzo
        </Link>
      );
  }
}

function DraftItem({ draft }: { draft: MyDraft }) {
  return (
    <li className="home-draft">
      <div className="home-draft-text">
        <span className="list-title">
          {draftTitle(draft.name, draft.cubeName) ?? "Draft"}
        </span>
        <span className="muted home-draft-group">{draft.groupName}</span>
        <span className="home-draft-state">{myDraftStateText(draft)}</span>
      </div>
      <DraftAction draft={draft} />
    </li>
  );
}

function GroupItem({
  group,
  userId,
}: {
  group: GroupListItem;
  userId: string;
}) {
  return (
    <li>
      <Link href={`/g/${group.id}`} className="list-link">
        <span className="list-title">{group.name}</span>
        {group.ownerUserId === userId && (
          <span className="badge">proprietario</span>
        )}
      </Link>
    </li>
  );
}
