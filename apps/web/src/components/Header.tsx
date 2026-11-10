// Top bar for a logged-in user: app name, who is logged in, the ☰ menu
// (D-052: «Esci» lives in the menu).
import { Link } from "wouter";
import type { User } from "../api";
import { displayName } from "../names";
import { AppMenu } from "./AppMenu";
import { Avatar } from "./Avatar";

export function Header({ user }: { user: User }) {
  const name = displayName(user);

  return (
    <header className="header">
      <Link href="/" className="brand">
        DraftFromHome
      </Link>
      <span className="header-user">
        <Avatar name={name} url={user.avatarUrl} />
        <span className="header-name">{name}</span>
      </span>
      <AppMenu />
    </header>
  );
}
