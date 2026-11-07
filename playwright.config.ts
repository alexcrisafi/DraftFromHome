import { defineConfig, devices } from "@playwright/test";

const isCI = Boolean(process.env.CI);

// Phone viewport used by every e2e test (requirements: mobile first).
const phone = {
  ...devices["Desktop Chrome"],
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

// Separate local D1 for the e2e tests, relative to apps/worker: `db:reset`
// runs there and vite.config.ts resolves it there (D-038).
const E2E_D1_PERSIST_DIR = ".wrangler/e2e-state";

export default defineConfig({
  testDir: "apps/web/e2e",
  workers: 1,
  forbidOnly: isCI,
  use: { trace: "retain-on-failure" },
  projects: [
    {
      name: "dev",
      testMatch: /\.dev\.spec\.ts$/,
      use: { ...phone, baseURL: "http://localhost:5173" },
    },
    {
      name: "built",
      testMatch: /\.built\.spec\.ts$/,
      use: { ...phone, baseURL: "http://localhost:4173" },
    },
  ],
  webServer: [
    {
      // Fresh e2e database before the server starts. Never reuse a running
      // `npm run dev`: it would use the development database (D-038).
      command: "npm run db:reset && npm run dev",
      env: { D1_PERSIST_DIR: E2E_D1_PERSIST_DIR },
      url: "http://localhost:5173/api/health",
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: "npm run preview -w @mtg-draft/web",
      url: "http://localhost:4173/api/health",
      timeout: 180_000,
      reuseExistingServer: !isCI,
    },
  ],
});
