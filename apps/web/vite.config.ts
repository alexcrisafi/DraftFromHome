import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Local D1 state, shared with `npm run db:reset` (apps/worker/package.json).
// Default: apps/worker/.wrangler/state. D1_PERSIST_DIR, relative to
// apps/worker like in db:reset, selects another one: the e2e tests use their
// own (D-038).
const DEFAULT_PERSIST_PATH = "../worker/.wrangler/state";
const WORKER_DIR = new URL("../worker/", import.meta.url);

function d1PersistPath(): string {
  const dir = process.env.D1_PERSIST_DIR;
  if (!dir) {
    return DEFAULT_PERSIST_PATH;
  }
  return fileURLToPath(
    new URL(dir.endsWith("/") ? dir : `${dir}/`, WORKER_DIR),
  );
}

export default defineConfig(({ command, isPreview }) => {
  // `npm run dev` only: local mode with fakes (D-020), so `.dev.vars` is
  // optional. EXTERNALS=real in the shell uses the real services. Build and
  // preview keep the wrangler.jsonc defaults (ENV=production, EXTERNALS=real).
  // Precedence in dev (wrangler getVarsForDev): wrangler.jsonc vars, then
  // these values, then apps/worker/.dev.vars (or .env when there is no
  // .dev.vars), which override both. So .dev.vars must not set ENV or
  // EXTERNALS (see .dev.vars.example): `vite build` also copies it into dist.
  // wrangler.jsonc must not declare `secrets`: with it, wrangler also reads
  // the shell environment here (see apps/worker/src/env.d.ts).
  const isDev = command === "serve" && isPreview !== true;
  const externals = process.env.EXTERNALS ?? "fake";
  // The browser calls CubeCobra directly; with fakes, the Worker serves the
  // CubeCobra fake on the same origin (D-016, D-020).
  const useFakes = isDev && externals === "fake";
  const devVars: Record<string, string> = {
    ENV: "local",
    EXTERNALS: externals,
    APP_BASE_URL: "http://localhost:5173",
    // The Discord fake does not check the client credentials: placeholders,
    // so the login works without .dev.vars (D-020). With EXTERNALS=real the
    // real ones must come from .dev.vars.
    ...(useFakes && {
      DISCORD_CLIENT_ID: "fake-client-id",
      DISCORD_CLIENT_SECRET: "fake-client-secret",
      // Fake-mode only key for the webhook tokens of the Discord fake
      // (M2-T4, D-044). A real key must come from .dev.vars.
      WEBHOOK_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    }),
  };
  const cubeCobraBaseUrl = useFakes
    ? "/__fakes/cubecobra"
    : "https://cubecobra.com";

  return {
    define: {
      "import.meta.env.VITE_CUBECOBRA_BASE_URL":
        JSON.stringify(cubeCobraBaseUrl),
    },
    plugins: [
      react(),
      cloudflare({
        configPath: "../worker/wrangler.jsonc",
        remoteBindings: false,
        inspectorPort: false,
        persistState: { path: d1PersistPath() },
        ...(isDev && {
          config: (worker) => ({ vars: { ...worker.vars, ...devVars } }),
        }),
      }),
    ],
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
  };
});
