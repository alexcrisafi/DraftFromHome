import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { fakeDiscordProfile } from "../../../fakes/src/users.ts";

// Shared Playwright fixtures for the e2e tests (D-038).
//
// networkGuard (auto): no request of the browser may leave localhost. Every
// request to another host is aborted and recorded, and the test fails at the
// end if the list is not empty. The default context is guarded; contexts
// opened with the `openContext` fixture are guarded too.
//
// Card images (D-021, from M3-T4 and M4-T4): the images come from
// cards.scryfall.io and from the `.invalid` host of the fixture `imgUrl`,
// which have no fake. Answer them with a local image through a route that
// runs before the guard (Playwright runs page routes before context routes,
// and the last registered context route first), for example a shared
// `routeCardImages(context)` helper added here and called in `guard()` before
// `context.route("**/*", …)` would make them local. Do not add those hosts to
// LOCAL_HOSTS: they must never reach the network.

const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);
const LOCAL_PROTOCOLS: ReadonlySet<string> = new Set(["data:", "blob:"]);

export function isLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    LOCAL_PROTOCOLS.has(parsed.protocol) || LOCAL_HOSTS.has(parsed.hostname)
  );
}

export type NetworkGuard = {
  // Guards a context created in the test with browser.newContext().
  watch(context: BrowserContext): Promise<void>;
  // Requests outside localhost seen so far.
  readonly blocked: readonly string[];
};

type Fixtures = {
  networkGuard: NetworkGuard;
  // A new browser context with the project options (phone viewport,
  // baseURL), guarded and closed at the end of the test.
  openContext: () => Promise<BrowserContext>;
};

export const test = base.extend<Fixtures>({
  networkGuard: [
    async ({ context }, use) => {
      const blocked: string[] = [];

      const watch = async (target: BrowserContext): Promise<void> => {
        // Route handlers only see the first URL of a redirect chain, so the
        // redirect hops are checked on the request event.
        target.on("request", (request) => {
          if (request.redirectedFrom() !== null && !isLocalUrl(request.url())) {
            blocked.push(request.url());
          }
        });
        await target.route("**/*", async (route, request) => {
          if (isLocalUrl(request.url())) {
            await route.continue();
            return;
          }
          blocked.push(request.url());
          await route.abort("blockedbyclient");
        });
      };

      await watch(context);
      await use({ watch, blocked });
      expect(blocked, "requests outside localhost").toEqual([]);
    },
    { auto: true },
  ],

  openContext: async ({ browser, networkGuard }, use) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      opened.push(context);
      await networkGuard.watch(context);
      return context;
    });
    for (const context of opened) {
      await context.close();
    }
  },
});

export { expect };

// Logs in through /auth/dev-login (D-020) and waits for the home.
export async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto(`/auth/dev-login?user=${encodeURIComponent(name)}`);
  await page.waitForURL("/");
}

// A dev-login user name that no other test uses: ^[a-z0-9_.]{2,32}$.
export function uniqueUserName(prefix: string): string {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `${prefix}_${suffix}`;
}

// The name the app shows for a fake Discord user (its global_name).
export function displayNameOf(name: string): string {
  return fakeDiscordProfile(name).global_name ?? name;
}
