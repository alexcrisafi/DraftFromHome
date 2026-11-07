import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Acceptance test for M0-T4: D1 is isolated per test file (D-019).
// This file and m0-t4-isolation-b.test.ts each insert one user. Rows written by
// any other test file must not be visible here. Keep exactly one test and one
// insert in this file.

const DISCORD_ID = "m0-t4-isolation-a";

describe("M0-T4 D1 isolation", () => {
  it("M0-T4-AC2: D1 is isolated per test file (file A)", async () => {
    await env.DB.prepare(
      "INSERT INTO users (id, discord_id, username) VALUES (?, ?, ?)",
    )
      .bind(crypto.randomUUID(), DISCORD_ID, "isolation-a")
      .run();

    const { results } = await env.DB.prepare(
      "SELECT discord_id FROM users",
    ).all<{ discord_id: string }>();

    expect(results.map((row) => row.discord_id)).toEqual([DISCORD_ID]);
  });
});
