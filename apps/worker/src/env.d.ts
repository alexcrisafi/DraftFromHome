// Worker secrets (design: Permessi e sicurezza > Regole), typed by hand.
// They are not declared in wrangler.jsonc `secrets`: that makes wrangler read
// the shell environment in dev and copy it into dist/.dev.vars on build.
// Locally they come from .dev.vars, the fake-mode placeholders in
// apps/web/vite.config.ts, or the test bindings in vitest.config.ts.
declare namespace Cloudflare {
  interface Env {
    DISCORD_CLIENT_ID: string;
    DISCORD_CLIENT_SECRET: string;
    // 32 random bytes, base64: encrypts the webhook tokens (M2-T4, D-044).
    WEBHOOK_ENCRYPTION_KEY?: string;
  }
}
