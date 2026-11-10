import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DELETE_CONFIRM_WORD, isDeleteConfirmed } from "../src/delete-draft.ts";

// Acceptance tests for M10-T20 (pure part of AC2), unit part: the word that
// enables «Elimina» in the «Elimina draft» dialog (D-077).
//
// Contract for apps/web/src/delete-draft.ts:
// - DELETE_CONFIRM_WORD: "delete".
// - isDeleteConfirmed(text): true only when `text` is exactly "delete". No
//   trim, no case folding, no Unicode normalisation: "Delete", "delete ",
//   " delete", "DELETE", "dele" and "" are all false.

describe("M10-T20 delete confirmation word", () => {
  it("M10-T20-AC2: the confirmation word is exactly 'delete'", () => {
    expect(DELETE_CONFIRM_WORD).toBe("delete");
  });

  it("M10-T20-AC2: isDeleteConfirmed('delete') is true", () => {
    expect(isDeleteConfirmed("delete")).toBe(true);
    expect(isDeleteConfirmed(DELETE_CONFIRM_WORD)).toBe(true);
  });

  it.each([
    [""],
    ["d"],
    ["dele"],
    ["delet"],
    ["Delete"],
    ["DELETE"],
    ["delete "],
    [" delete"],
    ["delete\n"],
    ["\tdelete"],
    ["deletee"],
    ["delete delete"],
    ["elimina"],
    ["dеlete"], // Cyrillic "е"
    ["delete​"], // zero-width space
  ])(
    "M10-T20-AC2: isDeleteConfirmed(%j) is false (not exactly 'delete')",
    (text) => {
      expect(isDeleteConfirmed(text)).toBe(false);
    },
  );

  it("M10-T20-AC2: property: isDeleteConfirmed(text) is true iff text === 'delete'", () => {
    const near = fc.oneof(
      fc.string(),
      fc.constantFrom("delete", "Delete", "delete ", " delete", "dele"),
      fc
        .tuple(fc.string({ maxLength: 2 }), fc.string({ maxLength: 2 }))
        .map(([before, after]) => `${before}delete${after}`),
    );
    fc.assert(
      fc.property(near, (text) => {
        expect(isDeleteConfirmed(text)).toBe(text === "delete");
      }),
    );
  });
});
