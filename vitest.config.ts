import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "scripts/**/*.test.ts",
      "packages/**/*.test.ts",
      "fakes/**/*.test.ts",
      // Worker code that must also run in Node (M3-T3-AC7, AC8).
      "apps/worker/test/node/**/*.test.ts",
      // Pure web modules (M10-T17).
      "apps/web/test/**/*.test.ts",
    ],
    environment: "node",
  },
});
