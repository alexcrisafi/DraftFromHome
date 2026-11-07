import {
  FIXTURE_CUBE_ID,
  FIXTURE_CUBE_SHORT_ID,
} from "@mtg-draft/fakes/fixtures";
import { describe, expect, it } from "vitest";
import { CUBE_ID_PATTERN, parseCubeLink } from "../src/index";

// Acceptance tests for M3-T1-AC1: the id of the cube comes from the link the
// admin pastes, `https://cubecobra.com/cube/list/<id>` or
// `https://cubecobra.com/cube/overview/<id>`, with a short id or a UUID
// (design: Import del cubo > CubeCobra, step 1; D-032).
//
// Anything that is not a CubeCobra cube link gives INVALID_CUBE_LINK, without
// throwing: the id goes into a URL that the browser calls.

const IDS = [FIXTURE_CUBE_ID, FIXTURE_CUBE_SHORT_ID] as const;
const SECTIONS = ["list", "overview"] as const;

function linkCases(id: string): string[] {
  return SECTIONS.flatMap((section) => {
    const path = `cubecobra.com/cube/${section}/${id}`;
    return [
      `https://${path}`,
      `https://${path}/`,
      `https://${path}?view=table&sort=Color`,
      `https://${path}#cards`,
      `https://${path}/?view=spoiler#top`,
      `https://www.${path}`,
      `http://${path}`,
      // Schemeless, as people often copy it.
      path,
      `www.${path}`,
      // Spaces and new lines around a pasted link.
      `  https://${path}  `,
      `\nhttps://${path}\t`,
    ];
  });
}

const INVALID_LINKS = [
  "",
  "   ",
  // Other hosts, also look-alikes.
  `https://evil.com/cube/list/${FIXTURE_CUBE_ID}`,
  `https://cubecobra.com.evil.com/cube/list/${FIXTURE_CUBE_ID}`,
  `https://evilcubecobra.com/cube/list/${FIXTURE_CUBE_ID}`,
  `https://cubecobra.evil.com/cube/list/${FIXTURE_CUBE_ID}`,
  `evil.com/cube/list/${FIXTURE_CUBE_ID}`,
  // Missing id.
  "https://cubecobra.com/cube/list/",
  "https://cubecobra.com/cube/list",
  "https://cubecobra.com/cube/overview/",
  "https://cubecobra.com/",
  "https://cubecobra.com",
  // Not a cube page.
  `https://cubecobra.com/cube/api/cubeJSON/${FIXTURE_CUBE_SHORT_ID}`,
  `https://cubecobra.com/user/view/${FIXTURE_CUBE_SHORT_ID}`,
  `https://cubecobra.com/cube/unknown/${FIXTURE_CUBE_SHORT_ID}`,
  `https://cubecobra.com/cube/list/${FIXTURE_CUBE_SHORT_ID}/extra`,
  `https://cubecobra.com/list/${FIXTURE_CUBE_SHORT_ID}`,
  // Other protocols.
  `ftp://cubecobra.com/cube/list/${FIXTURE_CUBE_SHORT_ID}`,
  "javascript:alert(1)",
  // Characters that are not allowed in an id.
  "fixture cube",
  "fixture/cube",
  "<script>alert(1)</script>",
  "../../etc/passwd",
  "fixture%2Fcube",
  `https://cubecobra.com/cube/list/fixture%20cube`,
  `https://cubecobra.com/cube/list/${"a".repeat(101)}`,
  "a".repeat(101),
];

describe("M3-T1 parseCubeLink", () => {
  it("M3-T1-AC1: extracts the id from CubeCobra list and overview links, with UUID or short id", () => {
    for (const id of IDS) {
      for (const link of linkCases(id)) {
        expect(parseCubeLink(link), JSON.stringify(link)).toEqual({
          ok: true,
          value: id,
        });
      }
    }

    // A bare id, as the admin may paste it.
    for (const id of IDS) {
      expect(parseCubeLink(id), id).toEqual({ ok: true, value: id });
      expect(parseCubeLink(` ${id}\n`), id).toEqual({ ok: true, value: id });
    }
    // Ids are case-sensitive: kept as they are.
    expect(parseCubeLink("https://cubecobra.com/cube/list/My_Cube-01")).toEqual(
      { ok: true, value: "My_Cube-01" },
    );
    expect(CUBE_ID_PATTERN.test(FIXTURE_CUBE_ID)).toBe(true);
    expect(CUBE_ID_PATTERN.test(FIXTURE_CUBE_SHORT_ID)).toBe(true);
  });

  it("M3-T1-AC1: rejects links that are not a CubeCobra cube, without throwing", () => {
    for (const link of INVALID_LINKS) {
      const label = JSON.stringify(link);
      let result: unknown;
      try {
        result = parseCubeLink(link);
      } catch (error) {
        throw new Error(`${label}: parseCubeLink threw ${String(error)}`, {
          cause: error,
        });
      }
      expect(result, label).toEqual({
        ok: false,
        error: { code: "INVALID_CUBE_LINK" },
      });
    }
  });
});
