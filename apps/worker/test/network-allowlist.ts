// Hosts that tests may reach over the network (D-019). Everything else is
// blocked by the fetch guard (test/network-guard.ts) and by the miniflare
// `outboundService` in vitest.config.ts.
//
// Pure TypeScript with no runtime imports: it runs both in Node (vitest
// config) and in workerd (test setup).
//
// M0-T5 adds the hosts of the local fakes here.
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
