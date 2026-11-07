/**
 * Seeded pseudo-random generator of the engine (design "Motore del draft >
 * Avvio", D-027): sfc32 seeded by xmur3, 32-bit integer operations only, so
 * workerd and browsers give the same results.
 *
 * The algorithm is FROZEN by golden tests. Changing anything here changes the
 * packs of saved drafts, so it needs a new decision in docs/decisions.md.
 *
 * xmur3 and sfc32 come from bryc's "PRNGs" collection (public domain):
 * https://github.com/bryc/code/blob/master/jshash/PRNGs.md
 * sfc32 is Chris Doty-Humphrey's Small Fast Counting generator (PractRand).
 */

const TWO_POW_32 = 2 ** 32;
const WARM_UP_ROUNDS = 12;

export interface Rng {
  /** Next value, an integer in [0, 2^32). */
  nextUint32(): number;
  /** Unbiased integer in [0, max). `max` is an integer in [1, 2^32]. */
  nextInt(max: number): number;
}

/** xmur3 string hash: returns a function that yields 32-bit hash values. */
function xmur3(input: string): () => number {
  let h = 1779033703 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

/** sfc32: returns a function that yields unsigned 32-bit integers. */
function sfc32(seedA: number, seedB: number, seedC: number, seedD: number) {
  let a = seedA | 0;
  let b = seedB | 0;
  let c = seedC | 0;
  let d = seedD | 0;
  return (): number => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
}

/**
 * Creates a generator for one `stream` of a draft `seed`. Each use (for
 * example "seats", "packs") has its own stream, so a new use does not change
 * the values of the others.
 */
export function createRng(seed: string, stream: string): Rng {
  if (seed.length === 0) {
    throw new RangeError("seed must not be empty");
  }
  const hash = xmur3(`${stream}:${seed}`);
  const next = sfc32(hash(), hash(), hash(), hash());
  for (let i = 0; i < WARM_UP_ROUNDS; i += 1) {
    next();
  }

  return {
    nextUint32: next,
    nextInt(max: number): number {
      if (!Number.isInteger(max) || max < 1 || max > TWO_POW_32) {
        throw new RangeError(
          `max must be an integer in [1, 2^32], got ${String(max)}`,
        );
      }
      // Rejection sampling: drop the top values that would bias the modulo.
      const limit = TWO_POW_32 - (TWO_POW_32 % max);
      let value = next();
      while (value >= limit) {
        value = next();
      }
      return value % max;
    },
  };
}

/** Fisher–Yates shuffle on a copy. The input array is not changed. */
export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const result = [...items];
  for (let i = result.length - 1; i >= 1; i -= 1) {
    const j = rng.nextInt(i + 1);
    const temp = result[i] as T;
    result[i] = result[j] as T;
    result[j] = temp;
  }
  return result;
}
