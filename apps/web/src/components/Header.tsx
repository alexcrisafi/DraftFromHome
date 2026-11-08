// Top bar for a logged-in user: app name, who is logged in, «Esci».
import { useState } from "react";
import { Link } from "wouter";
import type { User } from "../api";
import { displayName } from "../names";
import { useSession } from "../session";
import { Avatar } from "./Avatar";

export function Header({ user }: { user: User }) {
  const { logout } = useSession();
  const [busy, setBusy] = useState(false);
  const name = displayName(user);

  function onLogout(): void {
    setBusy(true);
    logout().catch(() => setBusy(false));
  }

  return (
    <header className="header">
      <Link href="/" className="brand">
        DraftFromHome
      </Link>
      <span className="header-user">
        <Avatar name={name} />
        <span className="header-name">{name}</span>
      </span>
      <button
        className="button button-small"
        type="button"
        onClick={onLogout}
        disabled={busy}
      >
        Esci
      </button>
    </header>
  );
}
