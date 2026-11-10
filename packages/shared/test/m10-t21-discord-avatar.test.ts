import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as shared from "../src/index";

// Acceptance tests for M10-T21-AC1 and AC2, shared part: the URL of a
// Discord avatar (D-078, DEV-020, A-074).
//
// Contract (packages/shared/src/discord-avatar.ts, exported by the index):
// - DISCORD_CDN_ORIGIN = "https://cdn.discordapp.com"
// - DISCORD_AVATAR_SIZE = 128 (a small image: at most 128 px)
// - discordAvatarUrl(discordId, avatar): string | null, pure. With a numeric
//   id (^\d+$) and a hash ^(a_)?[0-9a-f]{32}$ it gives
//   https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=128
//   An animated hash (a_…) gives the static .png too (A-074). Any other id
//   or hash (null, "", path tricks, upper case, wrong length) gives null.

type AvatarUrl = (discordId: string, avatar: string | null) => string | null;

const exported = shared as unknown as Record<string, unknown>;

function avatarUrl(discordId: string, avatar: string | null): string | null {
  const fn = exported["discordAvatarUrl"];
  expect(fn, "discordAvatarUrl exported by @mtg-draft/shared").toBeTypeOf(
    "function",
  );
  return (fn as AvatarUrl)(discordId, avatar);
}

const ID = "123456789012345678";
const HASH = "0123456789abcdef0123456789abcdef";

const hexChar = fc.constantFrom(..."0123456789abcdef".split(""));
const hash32 = fc
  .array(hexChar, { minLength: 32, maxLength: 32 })
  .map((chars) => chars.join(""));
const snowflake = fc
  .array(fc.constantFrom(..."0123456789".split("")), {
    minLength: 1,
    maxLength: 20,
  })
  .map((digits) => digits.join(""));

const VALID_HASH = /^(a_)?[0-9a-f]{32}$/;

describe("M10-T21 discordAvatarUrl", () => {
  it("M10-T21-AC1: the URL is the Discord CDN one for discord_id and avatar, png, size 128", () => {
    expect(exported["DISCORD_CDN_ORIGIN"]).toBe("https://cdn.discordapp.com");
    expect(exported["DISCORD_AVATAR_SIZE"]).toBe(128);
    expect(avatarUrl(ID, HASH)).toBe(
      `https://cdn.discordapp.com/avatars/${ID}/${HASH}.png?size=128`,
    );
  });

  it("M10-T21-AC1: an animated hash (a_) gives the static png (A-074)", () => {
    expect(avatarUrl(ID, `a_${HASH}`)).toBe(
      `https://cdn.discordapp.com/avatars/${ID}/a_${HASH}.png?size=128`,
    );
  });

  it("M10-T21-AC1: the size is a power of two of at most 128 px", () => {
    const size = exported["DISCORD_AVATAR_SIZE"];
    expect(size).toBeTypeOf("number");
    const n = size as number;
    expect(n).toBeLessThanOrEqual(128);
    expect(n).toBeGreaterThan(0);
    expect(Number.isInteger(Math.log2(n))).toBe(true);
  });

  it("M10-T21-AC1: every valid id and hash gives a CDN URL with that id and hash (property)", () => {
    fc.assert(
      fc.property(snowflake, hash32, fc.boolean(), (id, hex, animated) => {
        const hash = animated ? `a_${hex}` : hex;
        const url = avatarUrl(id, hash);
        expect(url).not.toBeNull();
        const parsed = new URL(url as string);
        expect(parsed.origin).toBe("https://cdn.discordapp.com");
        expect(parsed.pathname).toBe(`/avatars/${id}/${hash}.png`);
        expect(parsed.search).toBe("?size=128");
      }),
    );
  });

  it("M10-T21-AC2: no avatar (null or empty) gives null", () => {
    expect(avatarUrl(ID, null)).toBeNull();
    expect(avatarUrl(ID, "")).toBeNull();
  });

  it("M10-T21-AC2: a malformed hash gives null", () => {
    for (const bad of [
      "../x",
      "../../../evil",
      `${HASH}/../x`,
      `${HASH}.png`,
      `${HASH}?size=4096`,
      HASH.toUpperCase(),
      HASH.slice(1),
      `${HASH}0`,
      "g".repeat(32),
      `b_${HASH}`,
      `a_${HASH.slice(1)}`,
      ` ${HASH}`,
      `${HASH} `,
      "avatar-hash",
    ]) {
      expect(avatarUrl(ID, bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("M10-T21-AC2: a malformed discord id gives null", () => {
    for (const bad of [
      "",
      "abc",
      "12/34",
      "../123",
      "123 ",
      "-123",
      "12.5",
      "１２３",
    ]) {
      expect(avatarUrl(bad, HASH), JSON.stringify(bad)).toBeNull();
    }
  });

  it("M10-T21-AC2: any hash outside ^(a_)?[0-9a-f]{32}$ gives null (property)", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }).filter((s) => !VALID_HASH.test(s)),
        (hash) => {
          expect(avatarUrl(ID, hash)).toBeNull();
        },
      ),
    );
  });
});
