// Top bar for a logged-in user: the app name (→ home) and the avatar with the
// name (→ «Impostazioni», where «Esci» lives; D-091, no ☰ menu).
import { Link } from "wouter";
import type { User } from "../api";
import { displayName } from "../names";
import { Avatar } from "./Avatar";

export function Header({ user }: { user: User }) {
  const name = displayName(user);

  return (
    <header className="header">
      <Link href="/" className="brand">
        <span>
          Draft<span>From</span>Home
        </span>
      </Link>
      <Link href="/impostazioni" className="header-user">
        <Avatar name={name} url={user.avatarUrl} />
        <span className="header-name">{name}</span>
      </Link>
    </header>
  );
}
