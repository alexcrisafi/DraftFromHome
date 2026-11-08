// The ☰ menu of every page (D-052, M10-T2): a modal drawer on the right with
// Home, the user's groups, their statistics, the time zone (A-040) and «Esci».
// The drawer is a native <dialog> opened with showModal(), mounted only while
// open, like the picked cards dialog (D-049): every open loads the groups.
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { Link, useLocation } from "wouter";
import { listGroups, putTimeZone, type User } from "../api";
import {
  browserTimeZone,
  useExpireOnLoadError,
  useExpireOnUnauthorized,
  useSession,
} from "../session";
import { useLoad } from "../use-load";

// The ☰ button plus its drawer. Focus goes back to the button when the
// drawer closes.
export function AppMenu({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const dialogId = useId();

  function onClose(): void {
    setOpen(false);
    button.current?.focus();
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
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [location] = useLocation();
  const { logout } = useSession();
  const [busy, setBusy] = useState(false);
  const groups = useLoad("menu-groups", listGroups);
  useExpireOnLoadError(groups.status === "error" ? groups.error : undefined);

  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) {
      element.showModal();
    }
  }, []);

  // Every way out goes through close(): it fires `close`, then onClose.
  function close(): void {
    dialog.current?.close();
  }

  function onLogout(): void {
    setBusy(true);
    logout().catch(() => setBusy(false));
  }

  function linkProps(href: string, className = "menu-link") {
    return {
      href,
      className,
      "aria-current": location === href ? ("page" as const) : undefined,
      onClick: close,
    };
  }

  return (
    <dialog
      ref={dialog}
      id={id}
      className="menu-drawer"
      aria-labelledby={titleId}
      // Esc closes the native dialog and fires `close`.
      onClose={onClose}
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
            onClick={close}
          >
            Chiudi
          </button>
        </div>
        <nav aria-label="Menu principale" className="menu-nav">
          <Link {...linkProps("/")}>Home</Link>
          {groups.status === "loading" ? (
            <p className="muted menu-note">Caricamento…</p>
          ) : groups.status === "error" ? (
            <p role="alert" className="error menu-note">
              Non è stato possibile caricare i gruppi.
            </p>
          ) : (
            groups.data.map((group) => {
              const path = `/g/${encodeURIComponent(group.id)}`;
              return (
                <div key={group.id} className="menu-group">
                  <Link {...linkProps(path)}>{group.name}</Link>
                  <Link
                    {...linkProps(`${path}/stats`, "menu-link menu-link-stats")}
                  >
                    {`Statistiche di ${group.name}`}
                  </Link>
                </div>
              );
            })
          )}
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
