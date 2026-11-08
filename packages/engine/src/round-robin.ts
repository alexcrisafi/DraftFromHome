/** One match of the round robin: `home` is the first of the pair. */
export interface Pairing {
  readonly round: number;
  readonly home: string;
  readonly away: string;
}

/**
 * Round-robin pairings with the circle method (design "Mazzi, partite e
 * classifica > Partite", D-043). `seatOrdered` is the players by seat. With
 * an odd count a rest slot (null) is added and its pairs are left out, so
 * one player rests each round. In each round slots[i] plays slots[m−1−i],
 * slots[i] at home; then every slot but the first moves one place. Output in
 * round order, then pair order; fewer than 2 players give no pairings.
 */
export function roundRobin(seatOrdered: readonly string[]): Pairing[] {
  if (seatOrdered.length < 2) {
    return [];
  }
  let slots: (string | null)[] = [...seatOrdered];
  if (slots.length % 2 === 1) {
    slots.push(null);
  }
  const m = slots.length;
  const pairings: Pairing[] = [];
  for (let round = 1; round < m; round += 1) {
    for (let i = 0; i < m / 2; i += 1) {
      const home = slots[i] ?? null;
      const away = slots[m - 1 - i] ?? null;
      if (home !== null && away !== null) {
        pairings.push({ round, home, away });
      }
    }
    slots = [slots[0] ?? null, slots[m - 1] ?? null, ...slots.slice(1, m - 1)];
  }
  return pairings;
}
