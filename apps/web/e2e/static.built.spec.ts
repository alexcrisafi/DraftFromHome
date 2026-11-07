import { expect, test } from "@playwright/test";

// Acceptance tests for M0-T2, Playwright project "built": the built web app
// served by the Worker (`vite build && vite preview`) on
// http://localhost:4173. Web pages and API share one origin.

const VITE_DEV_CLIENT = "/@vite/client";

test.describe("M0-T2 built worker serves web and API", () => {
  test('M0-T2-AC1: /api/health on the built worker returns {"ok":true}', async ({
    request,
  }) => {
    const res = await request.get("/api/health");

    expect(res.status()).toBe(200);
    const body: unknown = await res.json();
    expect(body).toEqual({ ok: true });
  });

  test("M0-T2-AC3: the worker serves the built web app and the API on the same origin", async ({
    page,
    request,
  }) => {
    // The HTML must be the production build, not the Vite dev server page.
    const html = await request.get("/");
    expect(html.status()).toBe(200);
    expect(await html.text()).not.toContain(VITE_DEV_CLIENT);

    const healthResponse = page.waitForResponse((res) =>
      new URL(res.url()).pathname.endsWith("/api/health"),
    );
    await page.goto("/");
    const health = await healthResponse;

    await expect(page.getByTestId("api-health")).toHaveAttribute(
      "data-status",
      "ok",
    );
    expect(health.status()).toBe(200);
    expect(new URL(health.url()).origin).toBe(new URL(page.url()).origin);
  });

  test("M0-T2-AC3: SPA fallback and API navigation are routed correctly", async ({
    page,
  }) => {
    // A deep link that is not a file falls back to index.html.
    const deepLink = await page.goto("/any/deep/link");
    expect(deepLink?.status()).toBe(200);
    expect(deepLink?.headers()["content-type"] ?? "").toContain("text/html");
    await expect(page.locator("#root")).toHaveCount(1);

    // A browser navigation to the API must reach the Worker, not the SPA
    // fallback (navigation requests are the ones the fallback catches).
    const api = await page.goto("/api/health");
    expect(api?.status()).toBe(200);
    expect(api?.headers()["content-type"] ?? "").toContain("application/json");
    const body: unknown = await api?.json();
    expect(body).toEqual({ ok: true });
  });
});
