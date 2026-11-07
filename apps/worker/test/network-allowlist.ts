// Hosts that tests may reach over the network (D-019). Everything else is
// blocked by the fetch guard (test/network-guard.ts) and by the miniflare
// `outboundService` in vitest.config.ts.
//
// Pure TypeScript with no runtime imports: it runs both in Node (vitest
// config) and in workerd (test setup).
//
// The fakes (M0-T5, D-020) need no host here: in fake mode
// createExternalFetch serves them in process, without network. The local
// Discord fake server used by the forwarding test listens on 127.0.0.1.
export const ALLOWED_TEST_HOSTS = ["localhost", "127.0.0.1", "[::1]"] as const;

const allowedHosts: ReadonlySet<string> = new Set(ALLOWED_TEST_HOSTS);

// Exact hostname match: "localhost.evil.com" is not "localhost".
export function isAllowedTestUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  return allowedHosts.has(hostname);
}
