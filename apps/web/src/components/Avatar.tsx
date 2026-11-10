// The Discord avatar over the initials (D-078, DEV-020). The initials are
// always there and hidden once the photo loads, so a faded or transparent
// photo does not show them; an error just takes the photo away (as in
// CardImage). Only images of the Discord CDN load.
import { DISCORD_CDN_ORIGIN } from "@mtg-draft/shared";
import { useState } from "react";

// The only host the app loads avatars from.
const AVATAR_IMAGE_HOST = new URL(DISCORD_CDN_ORIGIN).hostname;

export function isAvatarImageUrl(url: string | null): url is string {
  if (url === null) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" && parsed.hostname === AVATAR_IMAGE_HOST
    );
  } catch {
    return false;
  }
}

function initials(name: string): string {
  const words = name
    .split(/[\s_.-]+/)
    .filter((word) => word !== "")
    .slice(0, 2);
  const letters = words.map((word) => Array.from(word)[0] ?? "").join("");
  return (letters || "?").toUpperCase();
}

export function Avatar({ name, url }: { name: string; url: string | null }) {
  // The URL that failed to load, so a new URL gets its own try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const showImage = isAvatarImageUrl(url) && url !== failedUrl;
  return (
    <span
      className="avatar"
      aria-hidden="true"
      data-photo={showImage && url === loadedUrl ? "loaded" : undefined}
    >
      <span className="avatar-initials">{initials(name)}</span>
      {showImage && (
        <img
          className="avatar-img"
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          draggable={false}
          onLoad={() => setLoadedUrl(url)}
          onError={() => setFailedUrl(url)}
        />
      )}
    </span>
  );
}
