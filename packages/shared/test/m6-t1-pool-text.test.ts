import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { poolText } from "../src/index";

// Acceptance tests for M6-T1, text export (A-006, A-024, D-042): poolText
// turns the card names of a pool, in pick order, into one line "1 <name>\n"
// per card. Duplicate names stay separate lines; no names give "".

describe("M6-T1 poolText", () => {
  it("M6-T1-AC1: one line '1 <name>' per card, in the given order, each ending with a newline", () => {
    expect(poolText(["Lightning Bolt", "Counterspell", "Llanowar Elves"])).toBe(
      "1 Lightning Bolt\n1 Counterspell\n1 Llanowar Elves\n",
    );
    expect(poolText(["Black Lotus"])).toBe("1 Black Lotus\n");
  });

  it("M6-T1-AC1: duplicate names stay on separate lines, not merged into '2 <name>'", () => {
    expect(poolText(["Island", "Opt", "Island", "Island"])).toBe(
      "1 Island\n1 Opt\n1 Island\n1 Island\n",
    );
  });

  it("M6-T1-AC1: an empty pool gives an empty string", () => {
    expect(poolText([])).toBe("");
  });

  it("M6-T1-AC1: names are written as they are (commas, apostrophes, split cards, accents)", () => {
    expect(
      poolText([
        "Jace, the Mind Sculptor",
        "Urza's Saga",
        "Fire // Ice",
        "Lim-Dûl's Vault",
      ]),
    ).toBe(
      "1 Jace, the Mind Sculptor\n1 Urza's Saga\n1 Fire // Ice\n1 Lim-Dûl's Vault\n",
    );
  });

  it("M6-T1-AC1: for any list of names the text is the lines '1 ' + name + '\\n' joined (property)", () => {
    // Names without line breaks, as card names are.
    const name = fc.string({ minLength: 1 }).filter((s) => !/[\r\n]/.test(s));
    fc.assert(
      fc.property(fc.array(name, { maxLength: 60 }), (names) => {
        const text = poolText(names);
        expect(text).toBe(names.map((n) => `1 ${n}\n`).join(""));
        const lines = text.split("\n");
        expect(lines.pop()).toBe("");
        expect(lines).toEqual(names.map((n) => `1 ${n}`));
      }),
    );
  });

  it("M6-T1-AC1: poolText does not change its input", () => {
    const names = Object.freeze(["Opt", "Opt"]);
    expect(poolText(names)).toBe("1 Opt\n1 Opt\n");
    expect(names).toEqual(["Opt", "Opt"]);
  });
});
