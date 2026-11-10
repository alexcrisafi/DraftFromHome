// The ☰ menu of every page (D-052, M10-T2, D-066): a modal drawer on the
// right with navigation rows only: Home, the drafts in progress, the
// playgroups with «Crea playgroup», «Impostazioni» and «Esci». Nothing here
// writes to the server (M10-T15-AC2).
// The drawer is a native <dialog> opened with showModal(), mounted only while
// open, like the picked cards dialog (D-049): every open loads the groups
// and the drafts.
import { draftTitle } from "@mtg-draft/shared";
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { Link, useLocation } from "wouter";
import { isApiError, listGroups, listMyDrafts } from "../api";
import { myDraftHref, myDraftStateText } from "../my-drafts";
import { useExpireOnLoadError, useSession } from "../session";
import { useLoad } from "../use-load";
import { CloseButton } from "./CloseButton";

// The ☰ button plus its drawer. Focus goes back to the button when the
// drawer closes.
export function AppMenu() {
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
      {open && <MenuDrawer id={dialogId} onClose={onClose} />}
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
  onClose,
}: {
  id: string;
  onClose: (restoreFocus: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Read by the `close` event, which every way out fires.
  const restoreFocus = useRef(true);
  const titleId = useId();
  const draftsTitleId = useId();
  const groupsTitleId = useId();
  const [location] = useLocation();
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
          <CloseButton
            label="Chiudi il menu"
            autoFocus
            onClick={() => close()}
          />
        </div>
        <nav aria-label="Menu principale" className="menu-nav">
          <Link {...linkProps("/")}>
            <MenuRowText>Home</MenuRowText>
          </Link>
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
                    <span>
                      {draftTitle(draft.name, draft.cubeName) ?? "Draft"}
                    </span>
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
          <section className="menu-section" aria-labelledby={groupsTitleId}>
            <h3 id={groupsTitleId} className="menu-section-title">
              Playgroup
            </h3>
            {groups.status === "error" ? (
              <p role="alert" className="error menu-note">
                Non è stato possibile caricare i playgroup.
              </p>
            ) : (
              groups.status === "ok" &&
              groups.data.map((group) => (
                <Link
                  key={group.id}
                  {...linkProps(`/g/${encodeURIComponent(group.id)}`)}
                >
                  <MenuRowText>{group.name}</MenuRowText>
                </Link>
              ))
            )}
            <Link {...linkProps("/gruppi/nuovo")}>
              <span className="menu-plus" aria-hidden="true">
                +
              </span>
              <MenuRowText>Crea playgroup</MenuRowText>
            </Link>
          </section>
          <Link {...linkProps("/impostazioni")}>
            <MenuRowText>Impostazioni</MenuRowText>
          </Link>
        </nav>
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

// Row label plus the «›» on the right, hidden from screen readers.
function MenuRowText({ children }: { children: string }) {
  return (
    <>
      <span className="menu-row-text">{children}</span>
      <span className="menu-chevron" aria-hidden="true">
        ›
      </span>
    </>
  );
}
