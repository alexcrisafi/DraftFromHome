// Fake Discord users, derived only from a name: the same name always gives
// the same profile, so a user created by dev-login matches the user that the
// Discord fake returns from /users/@me.

export type DiscordProfile = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

export const DEFAULT_FAKE_USER = "fake-user";

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = (1n << 64n) - 1n;

// FNV-1a, 64 bit, over the UTF-8 bytes of the name.
function hash64(text: string): bigint {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & MASK_64;
  }
  return hash;
}

// An 18-digit numeric id, like a Discord snowflake.
function fakeSnowflake(name: string): string {
  const min = 10n ** 17n;
  return String(min + (hash64(name) % (9n * min)));
}

export function fakeDiscordProfile(name: string): DiscordProfile {
  return {
    id: fakeSnowflake(name),
    username: name,
    global_name: name.charAt(0).toUpperCase() + name.slice(1),
    avatar: null,
  };
}
