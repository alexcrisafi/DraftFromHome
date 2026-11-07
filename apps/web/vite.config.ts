import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    cloudflare({
      configPath: "../worker/wrangler.jsonc",
      remoteBindings: false,
      inspectorPort: false,
      // Same local D1 state as `npm run db:reset` (apps/worker/.wrangler/state).
      persistState: { path: "../worker/.wrangler/state" },
    }),
  ],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
