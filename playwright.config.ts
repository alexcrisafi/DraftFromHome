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
      command: "npm run dev",
      url: "http://localhost:5173/api/health",
      timeout: 120_000,
      reuseExistingServer: !isCI,
    },
    {
      command: "npm run preview -w @mtg-draft/web",
      url: "http://localhost:4173/api/health",
      timeout: 180_000,
      reuseExistingServer: !isCI,
    },
  ],
});
