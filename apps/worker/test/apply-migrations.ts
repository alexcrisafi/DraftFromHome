import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Applies migrations/ to the local D1 binding before each test file, the same
// way `wrangler d1 migrations apply` does. Already applied ones are skipped.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
