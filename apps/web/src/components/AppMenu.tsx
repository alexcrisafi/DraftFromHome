// The ☰ menu of every page (D-052, M10-T2, D-056): a modal drawer on the
// right with Home, the drafts in progress, the user's groups with their
// actions, «Crea gruppo» with its form in the menu (D-062, M10-T12), the
// time zone (A-040) and «Esci».
// The drawer is a native <dialog> opened with showModal(), mounted only while
// open, like the picked cards dialog (D-049): every open loads the groups
// and the drafts.
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from "react";
import { Link, useLocation } from "wouter";
import {
  createGroup,
  createInvite,
  isApiError,
  listGroups,
  listMyDrafts,
  MAX_GROUP_NAME_LENGTH,
  putTimeZone,
  type GroupListItem,
  type User,
} from "../api";
import { myDraftHref, myDraftStateText } from "../my-drafts";
import {
  browserTimeZone,
  useExpireOnLoadError,
  useExpireOnUnauthorized,
  useSession,
} from "../session";
import { shareOrCopy } from "../share-link";
import { useCreateDraft } from "../use-create-draft";
import { useLoad } from "../use-load";

// The ☰ button plus its drawer. Focus goes back to the button when the
// drawer closes.
export function AppMenu({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const dialogId = useId();

  function onClose(restoreFocus: boolean): void {
    setOpen(false);
    if (restoreFocus) {
      button.current?.focus();
    }
  }

  return (
    <>
      <MenuButton
        ref={button}
        open={open}
        controls={dialogId}
        onOpen={() => setOpen(true)}
      />
      {open && <MenuDrawer id={dialogId} user={user} onClose={onClose} />}
    </>
  );
}

export function MenuButton({
  ref,
  open,
  controls,
  onOpen,
}: {
  ref: Ref<HTMLButtonElement>;
  open: boolean;
  controls: string;
  onOpen: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="button button-small menu-button"
      aria-label="Menu"
      aria-haspopup="dialog"
      aria-expanded={open}
      // Only while the dialog exists: it is not in the DOM when closed.
      aria-controls={open ? controls : undefined}
      onClick={onOpen}
    >
      <span aria-hidden="true">☰</span>
    </button>
  );
}

export function MenuDrawer({
  id,
  user,
  onClose,
}: {
  id: string;
  user: User;
  onClose: (restoreFocus: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Read by the `close` event, which every way out fires.
  const restoreFocus = useRef(true);
  const titleId = useId();
  const draftsTitleId = useId();
  const [location, navigate] = useLocation();
  const { logout } = useSession();
  const [busy, setBusy] = useState(false);
  const groups = useLoad("menu-groups", listGroups);
  useExpireOnLoadError(groups.status === "error" ? groups.error : undefined);
  const drafts = useLoad("menu-drafts", listMyDrafts);
  useExpireOnLoadError(drafts.status === "error" ? drafts.error : undefined);

  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) {
      element.showModal();
    }
  }, []);

  // Every way out goes through close(): it fires `close`, then onClose.
  function close(restore = true): void {
    restoreFocus.current = restore;
    dialog.current?.close();
  }

  function onDraftCreated(draftId: string): void {
    close();
    navigate(`/d/${draftId}`);
  }

  function onGroupCreated(groupId: string): void {
    close();
    navigate(`/g/${encodeURIComponent(groupId)}`);
  }

  function onLogout(): void {
    setBusy(true);
    logout().catch(() => setBusy(false));
  }

  function linkProps(href: string, className = "menu-link"): MenuLinkProps {
    return {
      href,
      className,
      "aria-current": location === href ? "page" : undefined,
      onClick: () => close(),
    };
  }

  return (
    <dialog
      ref={dialog}
      id={id}
      className="menu-drawer"
      aria-labelledby={titleId}
      // Esc closes the native dialog and fires `close`.
      onClose={() => onClose(restoreFocus.current)}
      onClick={(event) => {
        // A tap outside the panel lands on the dialog itself (its backdrop).
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div className="menu-panel">
        <div className="menu-head">
          <h2 id={titleId}>Menu</h2>
          <button
            type="button"
            className="button button-small"
            autoFocus
            onClick={() => close()}
          >
            Chiudi
          </button>
        </div>
        <nav aria-label="Menu principale" className="menu-nav">
          <Link {...linkProps("/")}>Home</Link>
          {drafts.status === "ok" && drafts.data.length > 0 && (
            <section className="menu-section" aria-labelledby={draftsTitleId}>
              <h3 id={draftsTitleId} className="menu-section-title">
                Draft in corso
              </h3>
              {drafts.data.map((draft) => (
                <Link
                  key={draft.id}
                  {...linkProps(myDraftHref(draft), "menu-link menu-draft")}
                >
                  <span className="menu-draft-text">
                    <span>{draft.cubeName ?? "Draft"}</span>
                    <span className="muted menu-draft-line">
                      {draft.groupName}
                    </span>
                    <span className="menu-draft-line">
                      {myDraftStateText(draft)}
                    </span>
                  </span>
                  <span className="menu-chevron" aria-hidden="true">
                    ›
                  </span>
                </Link>
              ))}
            </section>
          )}
          {drafts.status === "error" && !isApiError(drafts.error, 401) && (
            <p role="alert" className="error menu-note">
              Non è stato possibile caricare i tuoi draft.
            </p>
          )}
          {groups.status === "loading" ? (
            <p className="muted menu-note">Caricamento…</p>
          ) : groups.status === "error" ? (
            <p role="alert" className="error menu-note">
              Non è stato possibile caricare i gruppi.
            </p>
          ) : (
            groups.data.map((group) => (
              <MenuGroup
                key={group.id}
                group={group}
                linkProps={linkProps}
                onDraftCreated={onDraftCreated}
              />
            ))
          )}
          <CreateGroupSection onCreated={onGroupCreated} />
        </nav>
        <TimeZoneSection user={user} />
        <div className="menu-footer">
          <button
            type="button"
            className="button menu-logout"
            onClick={onLogout}
            disabled={busy}
          >
            Esci
          </button>
        </div>
      </div>
    </dialog>
  );
}

type MenuLinkProps = {
  href: string;
  className: string;
  "aria-current": "page" | undefined;
  onClick: () => void;
};

type InviteState =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "copied" }
  | { kind: "manual"; url: string }
  | { kind: "failed" };

// One group: its page, «Nuovo draft», «Invita amici» and its statistics
// (D-056). Messages stay in the block, the menu stays open on errors.
function MenuGroup({
  group,
  linkProps,
  onDraftCreated,
}: {
  group: GroupListItem;
  linkProps: (href: string, className?: string) => MenuLinkProps;
  onDraftCreated: (draftId: string) => void;
}) {
  const nameId = useId();
  const path = `/g/${encodeURIComponent(group.id)}`;
  const newDraft = useCreateDraft(group.id, (draft) =>
    onDraftCreated(draft.id),
  );
  const [invite, setInvite] = useState<InviteState>({ kind: "idle" });
  const urlInput = useRef<HTMLInputElement>(null);
  const expireOn401 = useExpireOnUnauthorized();

  useEffect(() => {
    if (invite.kind === "manual") {
      urlInput.current?.select();
    }
  }, [invite]);

  // A-041: the link first, then the share sheet or the copy.
  function onInvite(): void {
    setInvite({ kind: "busy" });
    createInvite(group.id)
      .then(async (created) => {
        const result = await shareOrCopy({
          title: "DraftFromHome",
          text: `Entra nel gruppo ${group.name}`,
          url: created.url,
        });
        setInvite(
          result === "copied"
            ? { kind: "copied" }
            : result === "copy-failed"
              ? { kind: "manual", url: created.url }
              : { kind: "idle" },
        );
      })
      .catch((reason: unknown) => {
        setInvite(expireOn401(reason) ? { kind: "idle" } : { kind: "failed" });
      });
  }

  return (
    <div role="group" aria-labelledby={nameId} className="menu-group">
      <Link id={nameId} {...linkProps(path)}>
        {group.name}
      </Link>
      <div className="menu-group-actions">
        <button
          type="button"
          className="button button-small"
          onClick={newDraft.create}
          disabled={newDraft.busy}
        >
          Nuovo draft
        </button>
        <button
          type="button"
          className="button button-small"
          onClick={onInvite}
          disabled={invite.kind === "busy"}
        >
          Invita amici
        </button>
        <Link
          {...linkProps(`${path}/stats`, "menu-link menu-link-stats")}
          aria-label={`Statistiche di ${group.name}`}
        >
          Statistiche
        </Link>
      </div>
      {invite.kind === "copied" && (
        <p
          ref={scrollIntoViewOnMount}
          role="status"
          className="status menu-note menu-group-message"
        >
          Link copiato
        </p>
      )}
      {invite.kind === "manual" && (
        <>
          <input
            ref={urlInput}
            className="invite-url menu-invite-url"
            aria-label="Link d'invito"
            value={invite.url}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
          <p
            ref={scrollIntoViewOnMount}
            role="status"
            className="menu-note menu-group-message"
          >
            Copia il link a mano: è già selezionato.
          </p>
        </>
      )}
      {invite.kind === "failed" && (
        <p
          ref={scrollIntoViewOnMount}
          role="alert"
          className="error menu-note menu-group-message"
        >
          Non è stato possibile creare il link. Riprova.
        </p>
      )}
      {newDraft.failed && (
        <p
          ref={scrollIntoViewOnMount}
          role="alert"
          className="error menu-note menu-group-message"
        >
          Non è stato possibile creare il draft. Riprova.
        </p>
      )}
    </div>
  );
}

// «Crea gruppo» (D-062, A-054): a disclosure button that opens, inside the
// menu, the name field and «Crea». The drawer is mounted only while open,
// so every open starts with the form closed. Errors keep the menu open and
// the typed name.
function CreateGroupSection({
  onCreated,
}: {
  onCreated: (groupId: string) => void;
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // Guards a second submit before the disabled state renders.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const expireOn401 = useExpireOnUnauthorized();
  const form = useRef<HTMLFormElement>(null);

  // The form opens at the bottom of a possibly tall drawer: on open, and
  // when a message pushes «Crea» down, the whole form scrolls into view.
  // After the autofocus, so this scroll wins.
  useEffect(() => {
    if (open) {
      form.current?.scrollIntoView({ block: "nearest" });
    }
  }, [open, error]);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (sending.current) {
      return;
    }
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Scrivi un nome per il gruppo.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    createGroup(trimmed).then(
      (group) => onCreated(group.id),
      (reason: unknown) => {
        sending.current = false;
        setBusy(false);
        if (!expireOn401(reason)) {
          setError("Non è stato possibile creare il gruppo. Riprova.");
        }
      },
    );
  }

  return (
    <div className="menu-create">
      <button
        type="button"
        className="menu-link menu-create-group"
        aria-expanded={open}
        // Only while the form exists: it is not in the DOM when closed.
        aria-controls={open ? formId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="menu-plus" aria-hidden="true">
          +
        </span>
        Crea gruppo
      </button>
      {open && (
        <form
          ref={form}
          id={formId}
          className="menu-create-form"
          onSubmit={onSubmit}
          noValidate
        >
          <label className="field">
            <span className="field-label">Nome del gruppo</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={MAX_GROUP_NAME_LENGTH}
              required
              autoComplete="off"
              autoFocus
            />
          </label>
          {error !== null && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button
            type="submit"
            className="button button-primary"
            disabled={busy}
          >
            Crea
          </button>
        </form>
      )}
    </div>
  );
}

// A message of a group block can appear below the bottom of the drawer: it
// scrolls into view when it mounts. Module-level, so React calls it only on
// mount and unmount, not on every render.
function scrollIntoViewOnMount(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: "nearest" });
}

// The saved zone and, when this phone is elsewhere, a button to save the
// phone zone (A-040). No free choice: the automatic send of D-038 would
// overwrite it.
function TimeZoneSection({ user }: { user: User }) {
  const { updateUser } = useSession();
  const expireOn401 = useExpireOnUnauthorized();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const phoneZone = browserTimeZone();

  function onUsePhoneZone(zone: string): void {
    setBusy(true);
    setFailed(false);
    putTimeZone(zone).then(
      (saved) => {
        setBusy(false);
        updateUser(saved);
      },
      (error: unknown) => {
        setBusy(false);
        if (!expireOn401(error)) {
          setFailed(true);
        }
      },
    );
  }

  return (
    <section className="menu-zone" aria-label="Fuso orario">
      <p className="menu-note">{`Fuso orario: ${user.timezone}`}</p>
      {phoneZone !== undefined && phoneZone !== user.timezone && (
        <button
          type="button"
          className="button menu-zone-button"
          onClick={() => onUsePhoneZone(phoneZone)}
          disabled={busy}
        >
          {`Usa il fuso di questo telefono (${phoneZone})`}
        </button>
      )}
      {failed && (
        <p role="alert" className="error menu-note">
          Non è stato possibile salvare il fuso orario.
        </p>
      )}
    </section>
  );
}
