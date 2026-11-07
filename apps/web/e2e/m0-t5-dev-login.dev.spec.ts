import { expect, test } from "@playwright/test";

// Acceptance test for M0-T5-AC4, Playwright project "dev": in `npm run dev`
// (ENV=local, EXTERNALS=fake by default, D-020) /auth/dev-login creates the
// user and a session, sets the session cookie and redirects to the home.

test.describe("M0-T5 dev-login", () => {
  test("M0-T5-AC4: dev-login works in npm run dev", async ({
    page,
    context,
  }) => {
    expect(await context.cookies()).toEqual([]);

    const response = await page.goto("/auth/dev-login?user=alice");

    expect(response?.status()).toBe(200);
    const url = new URL(page.url());
    expect(url.pathname).toBe("/");
    expect(url.search).toBe("");

    const cookies = await context.cookies();
    expect(cookies).toHaveLength(1);
    const [session] = cookies;
    expect(session).toMatchObject({
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    });
    expect(session?.value).not.toBe("");
    // Max-Age gives an expiry in the future (-1 means a session cookie).
    expect(session?.expires ?? -1).toBeGreaterThan(Date.now() / 1000);

    // HttpOnly: the page script cannot read it.
    const visible = await page.evaluate<string>("document.cookie");
    expect(visible).not.toContain(session?.name ?? "");
  });
});
