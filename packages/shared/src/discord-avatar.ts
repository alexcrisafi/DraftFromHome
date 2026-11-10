// The URL of a Discord avatar (D-078, DEV-020, A-074). Pure: the server
// builds it at read time from users.discord_id and users.avatar.

export const DISCORD_CDN_ORIGIN = "https://cdn.discordapp.com";
// A small image: the circles of the app are far smaller than 128 px.
export const DISCORD_AVATAR_SIZE = 128;

const DISCORD_ID = /^\d+$/;
const AVATAR_HASH = /^(a_)?[0-9a-f]{32}$/;

// Static png also for animated (a_) hashes. Null for a missing avatar or any
// id or hash that is not plain digits / hex (nothing odd reaches a URL).
export function discordAvatarUrl(
  discordId: string,
  avatar: string | null,
): string | null {
  if (
    avatar === null ||
    !DISCORD_ID.test(discordId) ||
    !AVATAR_HASH.test(avatar)
  ) {
    return null;
  }
  return `${DISCORD_CDN_ORIGIN}/avatars/${discordId}/${avatar}.png?size=${DISCORD_AVATAR_SIZE}`;
}
