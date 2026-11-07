import { isAllowedTestUrl } from "./network-allowlist";

// Network guard for integration tests (D-019, M0-T4-AC4).
//
// `installNetworkGuard()` replaces `globalThis.fetch` with a guard that lets
// only the hosts in test/network-allowlist.ts through. A request to any other
// host rejects with `BlockedNetworkError` and is recorded, so a test still
// fails when the code swallows the error (see test/setup-network-guard.ts).
//
// This module has no side effects on import except remembering the original
// fetch: the setup file installs the guard. That keeps the test precondition
// `globalThis.fetch !== unguardedFetch` meaningful.
//
// Known limit: `connect()` from `cloudflare:sockets` does not pass through
// here. The miniflare `outboundService` in vitest.config.ts blocks fetches
// that bypass this guard.

const UNGUARDED_FETCH_KEY = Symbol.for("mtg-draft.unguardedFetch");

type GlobalWithUnguardedFetch = typeof globalThis & {
  [key: symbol]: typeof fetch | undefined;
};

function rememberUnguardedFetch(): typeof fetch {
  const global = globalThis as GlobalWithUnguardedFetch;
  // Stored once on globalThis: installing the guard again (new test file,
  // same isolate) must never wrap the guard itself.
  const stored = global[UNGUARDED_FETCH_KEY] ?? globalThis.fetch;
  global[UNGUARDED_FETCH_KEY] = stored;
  return stored;
}

// The original fetch, below the guard. Requests through it still hit the
// miniflare `outboundService` backstop.
export const unguardedFetch: typeof fetch = rememberUnguardedFetch();

export class BlockedNetworkError extends Error {
  override readonly name = "BlockedNetworkError";
  readonly url: string;

  constructor(url: string) {
    super(
      `Blocked network request to ${url} in tests. Tests may only reach ` +
        "local hosts and fakes: see apps/worker/test/network-allowlist.ts.",
    );
    this.url = url;
  }
}

let blockedRequests: string[] = [];

// Returns the URLs blocked since the last call and clears the list.
export function takeBlockedRequests(): string[] {
  const taken = blockedRequests;
  blockedRequests = [];
  return taken;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

const guardedFetch: typeof fetch = (input, init) => {
  const url = urlOf(input);
  if (!isAllowedTestUrl(url)) {
    blockedRequests.push(url);
    return Promise.reject(new BlockedNetworkError(url));
  }
  return unguardedFetch(input, init);
};

export function installNetworkGuard(): void {
  Object.defineProperty(globalThis, "fetch", {
    value: guardedFetch,
    writable: true,
    configurable: true,
  });
}
