// Test fixture for M0-T4-AC4: Worker code that calls a real external host.
// It reads the global `fetch` at call time, so the test guard applies to it.
export default {
  async fetch(): Promise<Response> {
    return fetch("https://discord.com/api/v10/users/@me");
  },
} satisfies ExportedHandler;
