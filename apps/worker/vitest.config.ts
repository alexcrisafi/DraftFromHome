import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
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

export default defineConfig(async () => {
  // Read in Node.js; test/apply-migrations.ts applies them inside workerd.
  const migrations = await readD1Migrations(
    path.join(import.meta.dirname, "migrations"),
  );

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        remoteBindings: false,
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations },
          outboundService,
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: [
        "./test/setup-network-guard.ts",
        "./test/apply-migrations.ts",
      ],
    },
  };
});
