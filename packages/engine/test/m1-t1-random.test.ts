import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRng, shuffle } from "../src/index";

// Acceptance tests for M1-T1 (seeded PRNG and shuffle). Design: "Motore del
// draft > Avvio" and D-027: sfc32 seeded by xmur3, `createRng(seed, stream)`
// with independent streams, `shuffle` is Fisher–Yates on a copy.
// The golden values lock the algorithm: changing it would change the packs of
// saved drafts.

const CUBE_SIZE = 540;
const GOLDEN_SEED = "m1-t1-golden";

function indices(length: number): number[] {
  return Array.from({ length }, (_, i) => i);
}

function sortedNumbers(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

describe("M1-T1 seeded PRNG and shuffle", () => {
  it("M1-T1-AC1: same seed and stream give the same permutation", () => {
    const items = indices(CUBE_SIZE);
    const first = shuffle(items, createRng("draft-seed-1", "packs"));
    const second = shuffle(items, createRng("draft-seed-1", "packs"));

    expect(second).toEqual(first);
    expect(first).not.toEqual(items);
  });

  it("M1-T1-AC1: golden values for a fixed seed", () => {
    const rng = createRng(GOLDEN_SEED, "test");
    const firstFive = Array.from({ length: 5 }, () => rng.nextUint32());
    expect(firstFive).toEqual([
      4008097680, 4113540866, 3260037436, 3987933241, 3158310492,
    ]);

    expect(shuffle(indices(10), createRng(GOLDEN_SEED, "test"))).toEqual([
      7, 3, 8, 6, 1, 9, 5, 4, 2, 0,
    ]);
    expect(shuffle(indices(10), createRng(GOLDEN_SEED, "other"))).toEqual([
      0, 6, 1, 2, 5, 9, 4, 3, 8, 7,
    ]);
  });

  it("M1-T1-AC1: different streams of one seed are independent", () => {
    const items = indices(CUBE_SIZE);
    const seats = shuffle(items, createRng("draft-seed-1", "seats"));
    const packs = shuffle(items, createRng("draft-seed-1", "packs"));
    expect(packs).not.toEqual(seats);

    // Drawing from one stream does not move another stream of the same seed.
    const untouched = createRng("draft-seed-1", "packs").nextUint32();
    const busy = createRng("draft-seed-1", "seats");
    for (let i = 0; i < 100; i += 1) {
      busy.nextUint32();
    }
    const afterBusy = createRng("draft-seed-1", "packs").nextUint32();
    expect(afterBusy).toBe(untouched);
  });

  it("M1-T1-AC2: 100 seeds on 540 elements give 100 distinct permutations", () => {
    const items = indices(CUBE_SIZE);
    const permutations = new Set<string>();
    for (let s = 0; s < 100; s += 1) {
      permutations.add(
        shuffle(items, createRng(`seed-${String(s)}`, "test")).join(","),
      );
    }
    expect(permutations.size).toBe(100);
  });

  it("M1-T1-AC3: shuffle keeps the same elements (examples)", () => {
    const rng = createRng("m1-t1-examples", "test");

    const empty: number[] = [];
    const shuffledEmpty = shuffle(empty, rng);
    expect(shuffledEmpty).toEqual([]);
    expect(shuffledEmpty).not.toBe(empty);

    const single = ["x"];
    const shuffledSingle = shuffle(single, rng);
    expect(shuffledSingle).toEqual(["x"]);
    expect(shuffledSingle).not.toBe(single);

    const items = indices(CUBE_SIZE);
    const snapshot = [...items];
    const shuffled = shuffle(items, rng);
    expect(shuffled).not.toBe(items);
    expect(items).toEqual(snapshot);
    expect(shuffled).toHaveLength(CUBE_SIZE);
    expect(new Set(shuffled).size).toBe(CUBE_SIZE);
    expect(sortedNumbers(shuffled)).toEqual(snapshot);

    const repeated = [3, 1, 3, 3, 2, 1, 2, 3];
    const repeatedSnapshot = [...repeated];
    const shuffledRepeated = shuffle(repeated, rng);
    expect(repeated).toEqual(repeatedSnapshot);
    expect(sortedNumbers(shuffledRepeated)).toEqual(
      sortedNumbers(repeatedSnapshot),
    );

    const objects = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const objectsSnapshot = [...objects];
    const shuffledObjects = shuffle(objects, rng);
    expect(objects).toEqual(objectsSnapshot);
    expect(shuffledObjects).toHaveLength(objects.length);
    for (const original of objects) {
      // Same references, not copies.
      expect(shuffledObjects.filter((item) => item === original)).toHaveLength(
        1,
      );
    }
  });

  it("M1-T1-AC3: shuffle is a permutation (property)", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.array(fc.integer()),
        (seed, items) => {
          const snapshot = [...items];
          const shuffled = shuffle(items, createRng(seed, "test"));
          expect(items).toEqual(snapshot);
          expect(shuffled).not.toBe(items);
          expect(sortedNumbers(shuffled)).toEqual(sortedNumbers(snapshot));
        },
      ),
    );
  });

  it("M1-T1-AC3: nextInt stays in range", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.bigInt({ min: 1n, max: 2n ** 32n }).map(Number),
        (seed, max) => {
          const rng = createRng(seed, "test");
          for (let i = 0; i < 20; i += 1) {
            const value = rng.nextInt(max);
            expect(Number.isInteger(value)).toBe(true);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(max);
          }
        },
      ),
    );

    const rng = createRng("m1-t1-range", "test");
    for (let i = 0; i < 20; i += 1) {
      const value = rng.nextUint32();
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(2 ** 32);
    }
    expect(rng.nextInt(1)).toBe(0);

    expect(() => rng.nextInt(0)).toThrow(RangeError);
    expect(() => rng.nextInt(-3)).toThrow(RangeError);
    expect(() => rng.nextInt(1.5)).toThrow(RangeError);
    expect(() => rng.nextInt(Number.NaN)).toThrow(RangeError);
    expect(() => rng.nextInt(2 ** 32 + 1)).toThrow(RangeError);
  });

  it("M1-T1: an empty seed is rejected", () => {
    expect(() => createRng("", "test")).toThrow(RangeError);
  });
});
