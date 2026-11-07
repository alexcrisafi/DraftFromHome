import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T4 (test harness), integration part.
// Runs inside workerd through @cloudflare/vitest-plugin, against the local D1
// binding `env.DB`. D1 is isolated per file, not per test (D-019): every test
// here uses fresh ids.

describe("M0-T4 integration harness", () => {
  it("M0-T4-AC2: tests run in the Workers runtime", () => {
    expect(navigator.userAgent).toBe("Cloudflare-Workers");
  });

  it("M0-T4-AC2: migrations are applied before the tests", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM d1_migrations ORDER BY id",
    ).all<{ name: string }>();

    const expected = env.TEST_MIGRATIONS.map((migration) => migration.name);
    expect(expected).not.toEqual([]);
    expect(results.map((row) => row.name)).toEqual(expected);
  });

  it("M0-T4-AC2: writes a row to D1 and reads it back", async () => {
    const id = crypto.randomUUID();
    const discordId = `m0-t4-${crypto.randomUUID()}`;

    await env.DB.prepare(
      "INSERT INTO users (id, discord_id, username) VALUES (?, ?, ?)",
    )
      .bind(id, discordId, "m0-t4-user")
      .run();

    const row = await env.DB.prepare(
      "SELECT id, discord_id, username FROM users WHERE id = ?",
    )
      .bind(id)
      .first<{ id: string; discord_id: string; username: string }>();

    expect(row).toEqual({
      id,
      discord_id: discordId,
      username: "m0-t4-user",
    });
  });
});
