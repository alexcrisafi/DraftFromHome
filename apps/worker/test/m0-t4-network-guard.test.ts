import { beforeAll, describe, expect, it } from "vitest";
import externalCallWorker from "./fixtures/external-call-worker";
import { isAllowedTestUrl } from "./network-allowlist";
import {
  BlockedNetworkError,
  takeBlockedRequests,
  unguardedFetch,
} from "./network-guard";

// Acceptance tests for M0-T4-AC4: integration tests fail if code calls a real
// external host (D-019). A guard on globalThis.fetch blocks and records
// external requests; miniflare `outboundService` blocks them below the guard.
//
// Safety: the imports above are static. If the guard module does not exist,
// this file fails before any fetch runs.

const EXTERNAL_URLS = [
  "https://discord.com/api/v10/users/@me",
  "https://api.scryfall.com/cards/collection",
  "https://cubecobra.com/cube/api/cubeJSON/x",
] as const;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

describe("M0-T4 network guard", () => {
  beforeAll(() => {
    // Precondition: never send a real request if the guard is not installed.
    if (globalThis.fetch === unguardedFetch) {
      throw new Error("the fetch guard is not installed");
    }
  });

  it.each(EXTERNAL_URLS)(
    "M0-T4-AC4: a fetch to a real external host rejects with a clear error (%s)",
    async (url) => {
      const { host, pathname } = new URL(url);

      const error = await rejection(fetch(url));

      expect(error).toBeInstanceOf(BlockedNetworkError);
      expect(messageOf(error)).toContain(host);
      expect(messageOf(error)).toContain(pathname);
      expect(takeBlockedRequests()).toEqual([url]);
    },
  );

  it("M0-T4-AC4: Worker code that calls an external host fails", async () => {
    const error = await rejection(externalCallWorker.fetch());

    expect(error).toBeInstanceOf(BlockedNetworkError);
    expect(messageOf(error)).toContain("discord.com");
    expect(takeBlockedRequests()).toEqual([
      "https://discord.com/api/v10/users/@me",
    ]);
  });

  it("M0-T4-AC4: a swallowed blocked request is still recorded", async () => {
    const url = "https://api.scryfall.com/cards/collection";

    await fetch(url).catch(() => null);

    expect(takeBlockedRequests()).toContain(url);
    expect(takeBlockedRequests()).toEqual([]);
  });

  it("M0-T4-AC4: outbound network is blocked below the fetch guard", async () => {
    const url = "https://blocked.invalid/x";

    const res = await unguardedFetch(url);

    expect(res.status).toBe(502);
    expect(res.headers.get("x-test-network-guard")).toBe("blocked");
    expect(await res.text()).toContain(url);
  });

  it("M0-T4-AC4: only local hosts are allowed", () => {
    for (const url of [
      "http://localhost:8787/x",
      "http://127.0.0.1/x",
      "http://[::1]/x",
    ]) {
      expect(isAllowedTestUrl(url), url).toBe(true);
    }
    for (const url of [
      "https://discord.com",
      "https://api.scryfall.com",
      "https://cards.scryfall.io",
      "https://localhost.evil.com",
    ]) {
      expect(isAllowedTestUrl(url), url).toBe(false);
    }
  });
});
