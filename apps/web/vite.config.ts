import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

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
        // Same local D1 state as `npm run db:reset` (apps/worker/.wrangler/state).
        persistState: { path: "../worker/.wrangler/state" },
        ...(isDev && {
          config: (worker) => ({ vars: { ...worker.vars, ...devVars } }),
        }),
      }),
    ],
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
  };
});
