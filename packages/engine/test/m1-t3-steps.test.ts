import { describe, expect, it } from "vitest";
import { packSteps, pickGroups } from "../src/index";
import type { EngineResult, PackStep } from "../src/index";

// Acceptance tests for M1-T3 (steps of a pack). Design: "Passi di un
// pacchetto" and D-023. With picks_per_pass = n the steps are n times "pick"
// then "pass", repeated until the pack is empty. pack_size must be an exact
// multiple of n, so every pick takes exactly n cards.

type EngineErrorOf<T> = Extract<EngineResult<T>, { ok: false }>["error"];

function expectOk<T>(result: EngineResult<T>): T {
  if (!result.ok) {
    throw new Error(`expected ok, got error ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function expectErr<T>(result: EngineResult<T>): EngineErrorOf<T> {
  if (result.ok) {
    throw new Error(`expected error, got ok ${JSON.stringify(result.value)}`);
  }
  return result.error;
}

function repeat<T>(unit: readonly T[], times: number): T[] {
  return Array.from({ length: times }, () => unit).flat();
}

function groupSteps(n: number): PackStep[] {
  return [...Array.from({ length: n }, (): PackStep => "pick"), "pass"];
}

describe("M1-T3 steps of a pack", () => {
  it("M1-T3-AC1: n = 1 and 15 cards give 15 groups of 1", () => {
    const groups = expectOk(pickGroups(15, 1));
    expect(groups).toHaveLength(15);
    expect(groups.every((size) => size === 1)).toBe(true);

    const steps = expectOk(packSteps(15, 1));
    expect(steps).toEqual(repeat<PackStep>(["pick", "pass"], 15));
  });

  it("M1-T3-AC2: n = 2 and 15 cards give PACK_SIZE_NOT_MULTIPLE", () => {
    const expected = {
      code: "PACK_SIZE_NOT_MULTIPLE",
      packSize: 15,
      picksPerPass: 2,
    };

    const groupsResult = pickGroups(15, 2);
    expect(groupsResult.ok).toBe(false);
    expect(expectErr(groupsResult)).toEqual(expected);

    const stepsResult = packSteps(15, 2);
    expect(stepsResult.ok).toBe(false);
    expect(expectErr(stepsResult)).toEqual(expected);
  });

  it("M1-T3-AC3: n = 2 and 14 cards give 7 groups of 2", () => {
    const groups = expectOk(pickGroups(14, 2));
    expect(groups).toEqual([2, 2, 2, 2, 2, 2, 2]);

    const steps = expectOk(packSteps(14, 2));
    expect(steps).toEqual(repeat<PackStep>(["pick", "pick", "pass"], 7));
  });

  it("M1-T3-AC4: n = 3 and 15 cards give 5 groups of 3", () => {
    const groups = expectOk(pickGroups(15, 3));
    expect(groups).toEqual([3, 3, 3, 3, 3]);

    const steps = expectOk(packSteps(15, 3));
    expect(steps).toEqual(
      repeat<PackStep>(["pick", "pick", "pick", "pass"], 5),
    );
  });
});

describe("M1-T3 steps of a pack: edge cases", () => {
  it("n equal to the pack size gives one group of n", () => {
    expect(expectOk(pickGroups(3, 3))).toEqual([3]);
    expect(expectOk(packSteps(3, 3))).toEqual(["pick", "pick", "pick", "pass"]);
  });

  it("n greater than the pack size gives PACK_SIZE_NOT_MULTIPLE", () => {
    const expected = {
      code: "PACK_SIZE_NOT_MULTIPLE",
      packSize: 2,
      picksPerPass: 3,
    };
    expect(expectErr(pickGroups(2, 3))).toEqual(expected);
    expect(expectErr(packSteps(2, 3))).toEqual(expected);
  });

  const invalidCases: ReadonlyArray<{
    packSize: number;
    picksPerPass: number;
    field: "packSize" | "picksPerPass";
    value: number;
  }> = [
    { packSize: 15, picksPerPass: 0, field: "picksPerPass", value: 0 },
    { packSize: 0, picksPerPass: 1, field: "packSize", value: 0 },
    { packSize: -14, picksPerPass: 2, field: "packSize", value: -14 },
    { packSize: 15, picksPerPass: 1.5, field: "picksPerPass", value: 1.5 },
    { packSize: NaN, picksPerPass: 1, field: "packSize", value: NaN },
    {
      packSize: 15,
      picksPerPass: Infinity,
      field: "picksPerPass",
      value: Infinity,
    },
    // packSize is checked before picksPerPass.
    { packSize: 0, picksPerPass: 0, field: "packSize", value: 0 },
  ];

  it.each(invalidCases)(
    "packSize $packSize and picksPerPass $picksPerPass give INVALID_CONFIG on $field",
    ({ packSize, picksPerPass, field, value }) => {
      const expected = { code: "INVALID_CONFIG", field, value };
      expect(expectErr(pickGroups(packSize, picksPerPass))).toEqual(expected);
      expect(expectErr(packSteps(packSize, picksPerPass))).toEqual(expected);
    },
  );

  it("every n from 1 to 3 and pack size from 1 to 20 splits into equal groups or fails", () => {
    for (let n = 1; n <= 3; n++) {
      for (let packSize = 1; packSize <= 20; packSize++) {
        const groupsResult = pickGroups(packSize, n);
        const stepsResult = packSteps(packSize, n);

        if (packSize % n === 0) {
          const groups = expectOk(groupsResult);
          expect(groups).toHaveLength(packSize / n);
          expect(groups.every((size) => size === n)).toBe(true);
          expect(groups.reduce((sum, size) => sum + size, 0)).toBe(packSize);

          const steps = expectOk(stepsResult);
          expect(steps).toEqual(repeat(groupSteps(n), packSize / n));
          expect(steps[steps.length - 1]).toBe("pass");
        } else {
          const expected = {
            code: "PACK_SIZE_NOT_MULTIPLE",
            packSize,
            picksPerPass: n,
          };
          expect(expectErr(groupsResult)).toEqual(expected);
          expect(expectErr(stepsResult)).toEqual(expected);
        }
      }
    }
  });
});
