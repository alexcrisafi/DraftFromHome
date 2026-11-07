// The protected page to open after the login (D-038). Kept in sessionStorage,
// so it survives the redirects of the OAuth flow in the same tab. Only local
// paths: never an absolute URL or a protocol-relative one (open redirect).
const RETURN_TO_KEY = "returnTo";

export function isLocalPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\");
}

export function saveReturnTo(path: string): void {
  if (isLocalPath(path)) {
    sessionStorage.setItem(RETURN_TO_KEY, path);
  }
}

// Reads and removes the saved path.
export function takeReturnTo(): string | null {
  const path = sessionStorage.getItem(RETURN_TO_KEY);
  sessionStorage.removeItem(RETURN_TO_KEY);
  return path !== null && isLocalPath(path) ? path : null;
}
