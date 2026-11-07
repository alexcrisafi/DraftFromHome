import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    "**/dist/",
    "**/.wrangler/",
    "**/coverage/",
    "**/node_modules/",
    "**/worker-configuration.d.ts",
    "test-results/",
    "playwright-report/",
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["packages/engine/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Math",
          property: "random",
          message: "Use the seeded PRNG from the engine.",
        },
      ],
    },
  },
  {
    // Engine purity (D-027): the engine must be deterministic. Flat config
    // replaces rule options per block, so the Math.random entry is repeated.
    files: ["packages/engine/src/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Math",
          property: "random",
          message: "Use the seeded PRNG from the engine.",
        },
        {
          object: "Date",
          property: "now",
          message: "The engine is pure: pass the time in as an argument.",
        },
        {
          object: "globalThis",
          property: "Math",
          message: "Use Math directly, so the purity rules can check it.",
        },
        {
          property: "getRandomValues",
          message: "The engine is pure: use the seeded PRNG from the engine.",
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "crypto",
          message: "The engine is pure: use the seeded PRNG from the engine.",
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='Math'][computed=true]",
          message: "Use Math.<name> with a static property name.",
        },
        {
          selector:
            "Identifier[name='Math']:not(MemberExpression > Identifier.object)",
          message:
            "Do not alias or destructure Math: call Math.<name> directly.",
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "The engine is pure: pass the time in as an argument.",
        },
      ],
    },
  },
  {
    // Shared code runs in the browser and the Worker: fakes are for tests only.
    files: ["packages/shared/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@mtg-draft/fakes", "@mtg-draft/fakes/*"],
              message: "Fakes and fixtures are for tests only.",
            },
          ],
        },
      ],
    },
  },
  eslintConfigPrettier,
]);
