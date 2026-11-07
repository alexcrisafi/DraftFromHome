import { expect, test, type Page } from "@playwright/test";
import {
  FIXTURE_CUBE_ID,
  PRIVATE_CUBE_ID,
} from "../../../fakes/src/fixtures/cards.ts";

// Acceptance tests for M0-T5-AC6, Playwright project "dev": in `npm run dev`
// (ENV=local, EXTERNALS=fake by default, D-020) the Worker serves the
// CubeCobra fake under /__fakes/cubecobra on the same origin, and the web
// calls it instead of https://cubecobra.com (D-016).
//
// The page imports the web module /src/externals.ts, which the Vite dev
// server serves from source, and uses its URLs from the browser.

const FAKE_CUBECOBRA_BASE = "/__fakes/cubecobra";
const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

type CubeCobraUrls = { base: unknown; cubeUrl: unknown; privateUrl: unknown };
type CubeFetchResult = { status: number; mainboard: number };

// The CubeCobra URLs that the web app uses, read in the page.
async function readWebCubeCobraUrls(page: Page): Promise<CubeCobraUrls> {
  return page.evaluate<CubeCobraUrls>(
    `import("/src/externals.ts").then((m) => ({
      base: m.CUBECOBRA_BASE_URL,
      cubeUrl: m.cubeJsonUrl(${JSON.stringify(FIXTURE_CUBE_ID)}),
      privateUrl: m.cubeJsonUrl(${JSON.stringify(PRIVATE_CUBE_ID)}),
    }))`,
  );
}

// fetch() from the page, as the browser of the admin does.
async function fetchCubeInPage(
  page: Page,
  url: string,
): Promise<CubeFetchResult> {
  return page.evaluate(async (target) => {
    const res = await fetch(target);
    let mainboard = -1;
    if (res.ok) {
      const body = (await res.json()) as {
        cards?: { mainboard?: unknown };
      };
      const cards = body.cards?.mainboard;
      mainboard = Array.isArray(cards) ? cards.length : -1;
    }
    return { status: res.status, mainboard };
  }, url);
}

// Opens the home, reads the web URLs and calls the fake CubeCobra.
async function runCubeCobraFlow(page: Page): Promise<void> {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);

  const urls = await readWebCubeCobraUrls(page);
  expect(urls.base).toBe(FAKE_CUBECOBRA_BASE);
  expect(urls.cubeUrl).toBe(
    `${FAKE_CUBECOBRA_BASE}/cube/api/cubeJSON/${FIXTURE_CUBE_ID}`,
  );
  expect(urls.privateUrl).toBe(
    `${FAKE_CUBECOBRA_BASE}/cube/api/cubeJSON/${PRIVATE_CUBE_ID}`,
  );

  const cube = await fetchCubeInPage(page, String(urls.cubeUrl));
  expect(cube.status).toBe(200);
  expect(cube.mainboard).toBeGreaterThanOrEqual(540);

  const privateCube = await fetchCubeInPage(page, String(urls.privateUrl));
  expect(privateCube.status).toBe(404);
}

test.describe("M0-T5 CubeCobra fake in dev", () => {
  test("M0-T5-AC6: npm run dev serves the fakes and the web points to them", async ({
    page,
  }) => {
    await runCubeCobraFlow(page);
  });

  test("M0-T5-AC6: no request leaves localhost", async ({ page }) => {
    const requested: string[] = [];
    page.on("request", (request) => {
      requested.push(request.url());
    });

    await runCubeCobraFlow(page);

    // The flow did reach the fake, on the page origin.
    const cubePath = `${FAKE_CUBECOBRA_BASE}/cube/api/cubeJSON/${FIXTURE_CUBE_ID}`;
    expect(
      requested.some((url) => new URL(url).pathname === cubePath),
      requested.join("\n"),
    ).toBe(true);

    // data: and blob: URLs never reach the network.
    const external = requested.filter((url) => {
      const { protocol, hostname } = new URL(url);
      return (
        protocol !== "data:" &&
        protocol !== "blob:" &&
        !LOCAL_HOSTS.has(hostname)
      );
    });
    expect(external).toEqual([]);
  });
});
