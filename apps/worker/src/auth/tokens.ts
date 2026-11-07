// Random tokens and their hashes: sessions, OAuth2 state and invite links
// (D-031, D-035). D1 stores only the hash of a token.

export function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

// 32 random bytes, base64url without padding (43 characters).
export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

// Shape of a randomToken(). Lets a route reject a malformed token without a
// database query.
export const RANDOM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// SHA-256 of the token, base64url: a leaked database row cannot be used as a
// cookie or as an invite link.
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return base64Url(new Uint8Array(digest));
}
