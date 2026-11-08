import path from "node:path";
import type { AddressInfo } from "node:net";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { serve } from "@hono/node-server";
import { configDefaults, defineConfig } from "vitest/config";
// Relative path, not "@mtg-draft/fakes": Vite bundles relative imports of the
// config file, while Node would load the package's TypeScript sources itself.
import { discordFake } from "../../fakes/src/index.ts";
import { isAllowedTestUrl } from "./test/network-allowlist.ts";

// Second network block (D-019), below the fetch guard: every outbound request
// of the Worker under test reaches this handler in Node. Allowed hosts are
// forwarded; anything else gets a 502 and never leaves the machine.
async function outboundService(request: Request): Promise<Response> {
  if (!isAllowedTestUrl(request.url)) {
    return new Response(
      `Blocked outbound request to ${request.url} (test network guard)`,
      { status: 502, headers: { "x-test-network-guard": "blocked" } },
    );
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
  });
}

// The Discord fake on a local Node server, so a test can check that the
// outboundService forwards an allowed request (M0-T5, D-019). Worker code does
// not use it: in fake mode createExternalFetch serves the fakes in process.
async function startLocalDiscordFake(): Promise<string> {
  const info = await new Promise<AddressInfo>((resolve) => {
    const server = serve(
      {
        fetch: (request) => discordFake.fetch(request),
        port: 0,
        hostname: "127.0.0.1",
        overrideGlobalObjects: false,
      },
      resolve,
    );
    server.unref();
  });
  return `http://127.0.0.1:${info.port}`;
}

export default defineConfig(async () => {
  // Read in Node.js; test/apply-migrations.ts applies them inside workerd.
  const migrations = await readD1Migrations(
    path.join(import.meta.dirname, "migrations"),
  );

  const localFakeOrigin = await startLocalDiscordFake();

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Override the safe wrangler.jsonc defaults (D-020).
            ENV: "local",
            EXTERNALS: "fake",
            // Test-only values for the Discord login (M2-T1).
            DISCORD_CLIENT_ID: "test-client-id",
            DISCORD_CLIENT_SECRET: "test-client-secret",
            APP_BASE_URL: "http://localhost",
            // Test-only key for the webhook tokens (M2-T4, D-044).
            WEBHOOK_ENCRYPTION_KEY:
              "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
            TEST_LOCAL_FAKE_ORIGIN: localFakeOrigin,
          },
          outboundService,
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      // test/node runs in Node, from the root vitest.config.ts.
      exclude: [...configDefaults.exclude, "test/node/**"],
      setupFiles: [
        "./test/setup-network-guard.ts",
        "./test/apply-migrations.ts",
      ],
    },
  };
});
