import { fakeDiscordProfile } from "@mtg-draft/fakes";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isAllowedTestUrl } from "./network-allowlist";

// Acceptance test for M0-T5-AC1, D-019 follow-up: the second network level
// (miniflare `outboundService` in vitest.config.ts) forwards a request to an
// allowed host. The test env binding TEST_LOCAL_FAKE_ORIGIN is the origin of a
// Node server on 127.0.0.1 that serves the Discord fake. The request leaves
// workerd, so it passes through the fetch guard and then the outboundService.
//
// The fake is stateless: a token issued by one instance is valid on another.

const REDIRECT_URI = "http://localhost:5173/auth/callback";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function jsonObject(res: Response): Promise<Record<string, unknown>> {
  const body: unknown = await res.json();
  if (!isRecord(body)) {
    throw new Error(`expected a JSON object, got ${JSON.stringify(body)}`);
  }
  return body;
}

function localFakeOrigin(): string {
  const value: unknown = (env as unknown as Record<string, unknown>)
    .TEST_LOCAL_FAKE_ORIGIN;
  if (typeof value !== "string" || value === "") {
    throw new Error(
      "TEST_LOCAL_FAKE_ORIGIN binding is missing (apps/worker/vitest.config.ts)",
    );
  }
  return value;
}

describe("M0-T5 forwarding to a local fake", () => {
  it("M0-T5-AC1: the second network level forwards an allowed request to a local Discord fake", async () => {
    const origin = localFakeOrigin();
    const { hostname, protocol } = new URL(origin);
    expect(protocol).toBe("http:");
    expect(hostname).toBe("127.0.0.1");
    expect(isAllowedTestUrl(origin)).toBe(true);

    // Authorize on the local server.
    const state = crypto.randomUUID();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "fake-client-id",
      redirect_uri: REDIRECT_URI,
      scope: "identify",
      state,
      fake_user: "bob",
    });
    const authorized = await fetch(`${origin}/oauth2/authorize?${query}`, {
      redirect: "manual",
    });
    expect(authorized.headers.get("x-test-network-guard")).toBeNull();
    expect(authorized.status).toBe(302);
    const code = new URL(
      authorized.headers.get("location") ?? "",
    ).searchParams.get("code");
    expect(code).toMatch(/.+/);

    // Token exchange with a form body: the POST body is forwarded too.
    const tokenRes = await fetch(`${origin}/api/v10/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code ?? "",
        redirect_uri: REDIRECT_URI,
        client_id: "fake-client-id",
        client_secret: "fake-client-secret",
      }).toString(),
    });
    expect(tokenRes.headers.get("x-test-network-guard")).toBeNull();
    expect(tokenRes.status).toBe(200);
    const accessToken = (await jsonObject(tokenRes)).access_token;
    expect(accessToken).toEqual(expect.any(String));

    const me = await fetch(`${origin}/api/v10/users/@me`, {
      headers: { Authorization: `Bearer ${String(accessToken)}` },
    });
    expect(me.headers.get("x-test-network-guard")).toBeNull();
    expect(me.status).toBe(200);
    const body = await jsonObject(me);
    expect(body).toMatchObject(fakeDiscordProfile("bob"));
    expect(body.id).toEqual(expect.any(String));
    expect(body.username).toEqual(expect.any(String));

    // The local fake applies its own rules: no token, 401.
    const anonymous = await fetch(`${origin}/api/v10/users/@me`);
    expect(anonymous.headers.get("x-test-network-guard")).toBeNull();
    expect(anonymous.status).toBe(401);
  });
});
