import { expect, test } from "@playwright/test";

// Acceptance tests for M0-T2, Playwright project "dev": `npm run dev`
// (Vite dev server with the Worker) on http://localhost:5173.
//
// UI contract: one element with data-testid="api-health" and data-status in
// loading | ok | error. The tests do not depend on the visible text.

const SCREENSHOT_PATH = "test-results/m0-t2-home-390x844.png";

test.describe("M0-T2 home page in dev", () => {
  test("M0-T2-AC2: npm run dev serves the page and it shows the API status ok", async ({
    page,
  }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);

    await expect(page.getByTestId("api-health")).toHaveAttribute(
      "data-status",
      "ok",
    );

    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });
  });

  test("M0-T2-AC2: the page shows an error status when /api/health fails", async ({
    page,
  }) => {
    await page.route("**/api/health", (route) =>
      route.fulfill({ status: 500 }),
    );

    await page.goto("/");

    await expect(page.getByTestId("api-health")).toHaveAttribute(
      "data-status",
      "error",
    );
  });

  test("M0-T2-AC4: e2e runs at a 390x844 phone viewport", async ({ page }) => {
    await page.goto("/");

    expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  });
});
