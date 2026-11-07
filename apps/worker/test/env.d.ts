// Bindings that exist only in tests (see vitest.config.ts).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    // Origin of the local Discord fake server (http://127.0.0.1:<port>).
    TEST_LOCAL_FAKE_ORIGIN: string;
  }
}
