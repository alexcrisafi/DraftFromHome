import { expect, test } from "@playwright/test";

// Acceptance test for M0-T4-AC3, Playwright project "dev": the e2e harness
// runs against `npm run dev` (Vite dev server with the Worker) on
// http://localhost:5173, at a 390x844 phone viewport.

const DEV_ORIGIN = "http://localhost:5173";
const VITE_DEV_CLIENT = "/@vite/client";

test.describe("M0-T4 e2e harness", () => {
  test("M0-T4-AC3: opens the home at 390x844 against npm run dev", async ({
    page,
  }) => {
    const response = await page.goto("/");

    expect(response?.status()).toBe(200);
    expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
    expect(new URL(page.url()).origin).toBe(DEV_ORIGIN);
    // The dev server injects the Vite client; a build does not.
    expect((await response?.text()) ?? "").toContain(VITE_DEV_CLIENT);

    await expect(page.getByTestId("api-health")).toHaveAttribute(
      "data-status",
      "ok",
    );
  });
});
