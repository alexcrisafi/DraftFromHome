import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { draftTitle } from "../src/index";

// Acceptance tests for M10-T14-AC7: the title of a draft (D-064, A-064).
//
// Contract:
// - draftTitle(name, cubeName): a pure function exported by
//   @mtg-draft/shared, used by the Worker (channel messages) and the web app
//   (titles and lists).
// - It gives the draft name when it is not empty after trim, else the cube
//   name when that is not empty after trim, else null. The result is
//   trimmed: never "", never with spaces at the edges.

function title(name: string | null, cubeName: string | null): string | null {
  expect(draftTitle, "draftTitle exported by @mtg-draft/shared").toBeTypeOf(
    "function",
  );
  return draftTitle(name, cubeName);
}

describe("M10-T14 draftTitle", () => {
  it("M10-T14-AC7: the draft name wins over the cube name", () => {
    expect(title("Draft del lunedì", "Cubo di Alex")).toBe("Draft del lunedì");
    expect(title("Draft del lunedì", null)).toBe("Draft del lunedì");
    expect(title("Draft del lunedì", "")).toBe("Draft del lunedì");
    // Trimmed.
    expect(title("  Draft del lunedì \n", "Cubo di Alex")).toBe(
      "Draft del lunedì",
    );
  });

  it("M10-T14-AC7: without a name (null, empty or blank) the cube name", () => {
    for (const name of [null, "", " ", "\t\n "]) {
      expect(title(name, "Cubo di Alex"), JSON.stringify(name)).toBe(
        "Cubo di Alex",
      );
      expect(title(name, "  Cubo di Alex "), JSON.stringify(name)).toBe(
        "Cubo di Alex",
      );
    }
  });

  it("M10-T14-AC7: without both (a blank cube name counts as none) null", () => {
    for (const name of [null, "", "   "]) {
      for (const cubeName of [null, "", "  ", "\t"]) {
        expect(
          title(name, cubeName),
          JSON.stringify([name, cubeName]),
        ).toBeNull();
      }
    }
  });

  it("M10-T14-AC7: is pure: the same inputs give the same result", () => {
    const first = title("Draft", "Cubo");
    expect(title("Draft", "Cubo")).toBe(first);
    expect(title(null, "Cubo")).toBe("Cubo");
    expect(title("Draft", "Cubo")).toBe(first);
  });

  it("M10-T14-AC7: property: a non-empty name always wins; else null or a non-empty trimmed string", () => {
    const text = fc.oneof(
      fc.constant(null),
      fc.string(),
      fc.constantFrom("", " ", "\t", "\n", "  \t\n "),
      fc
        .tuple(
          fc.constantFrom("", " ", "  ", "\t"),
          fc.string({ minLength: 1 }),
          fc.constantFrom("", " ", "\n"),
        )
        .map(([a, b, c]) => a + b + c),
    );
    fc.assert(
      fc.property(text, text, (name, cubeName) => {
        const result = title(name, cubeName);
        const ownName = name?.trim() ?? "";
        const cube = cubeName?.trim() ?? "";
        if (ownName !== "") {
          expect(result).toBe(ownName);
        } else if (cube !== "") {
          expect(result).toBe(cube);
        } else {
          expect(result).toBeNull();
        }
        if (result !== null) {
          expect(result).not.toBe("");
          expect(result).toBe(result.trim());
        }
      }),
    );
  });
});
