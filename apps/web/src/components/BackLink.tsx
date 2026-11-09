// The one back link of a page under another (D-073, A-069, M10-T15-AC14):
// «← <arrival page>» at the top left, before the title. The arrow is hidden
// from screen readers; the accessible name says where it goes.
import { Link } from "wouter";

export function HomeBackLink() {
  return <BackLink href="/" label="Home" name="Torna alla home" />;
}

export function TableBackLink({ draftId }: { draftId: string }) {
  return (
    <BackLink
      href={`/d/${encodeURIComponent(draftId)}`}
      label="Tavolo"
      name="Torna al tavolo"
    />
  );
}

export function GroupBackLink({
  groupId,
  groupName,
}: {
  groupId: string;
  groupName: string;
}) {
  return (
    <BackLink
      href={`/g/${encodeURIComponent(groupId)}`}
      label={groupName}
      name={`Torna al playgroup ${groupName}`}
    />
  );
}

export function BackLink({
  href,
  label,
  name,
}: {
  href: string;
  label: string;
  name: string;
}) {
  return (
    <Link className="back-link" href={href} aria-label={name}>
      <span aria-hidden="true">←</span>
      {label}
    </Link>
  );
}
