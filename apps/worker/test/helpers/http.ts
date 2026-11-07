// HTTP helpers for the integration tests: Set-Cookie parsing and redirects.

export type SetCookie = {
  name: string;
  value: string;
  // Attribute names in lower case; flag attributes map to "".
  attributes: Map<string, string>;
};

export function parseSetCookie(header: string): SetCookie {
  const [pair = "", ...rest] = header.split(";").map((part) => part.trim());
  const eq = pair.indexOf("=");
  const attributes = new Map<string, string>();
  for (const attribute of rest) {
    const sep = attribute.indexOf("=");
    const key = (
      sep === -1 ? attribute : attribute.slice(0, sep)
    ).toLowerCase();
    attributes.set(key, sep === -1 ? "" : attribute.slice(sep + 1));
  }
  return {
    name: eq === -1 ? "" : pair.slice(0, eq),
    value: eq === -1 ? "" : pair.slice(eq + 1),
    attributes,
  };
}

// Every Set-Cookie of the response with the given name.
export function setCookiesNamed(res: Response, name: string): SetCookie[] {
  return res.headers
    .getSetCookie()
    .map(parseSetCookie)
    .filter((cookie) => cookie.name === name);
}

// The single Set-Cookie with the given name, or an error.
export function singleSetCookie(res: Response, name: string): SetCookie {
  const cookies = setCookiesNamed(res, name);
  if (cookies.length !== 1) {
    throw new Error(
      `expected one Set-Cookie ${name}, got ${String(cookies.length)}: ` +
        JSON.stringify(res.headers.getSetCookie()),
    );
  }
  const [cookie] = cookies;
  if (cookie === undefined) {
    throw new Error(`no Set-Cookie ${name}`);
  }
  return cookie;
}

// True when the Set-Cookie deletes the cookie (Max-Age=0 or past Expires).
export function isClearingCookie(cookie: SetCookie, now: number): boolean {
  const maxAge = cookie.attributes.get("max-age");
  if (maxAge !== undefined) {
    return Number(maxAge) <= 0;
  }
  const expires = cookie.attributes.get("expires");
  return expires !== undefined && Date.parse(expires) <= now;
}

// Location of a redirect, resolved against the request origin.
export function redirectTarget(res: Response, base: string): URL {
  const location = res.headers.get("location");
  if (location === null) {
    throw new Error(`no Location header (status ${String(res.status)})`);
  }
  return new URL(location, base);
}
