import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T2 (Worker and web in local dev).
// Runs inside workerd through @cloudflare/vitest-plugin. `exports.default` is
// the main Worker of the wrangler config, in the same isolate as the test.

describe("M0-T2 health endpoint", () => {
  it('M0-T2-AC1: GET /api/health returns 200 with {"ok":true}', async () => {
    const res = await exports.default.fetch("http://localhost/api/health");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
    const body: unknown = await res.json();
    expect(body).toEqual({ ok: true });
  });
});
