// The selection rule of the pick screen (D-061, A-053, A-056): choosing a
// card that is not selected yet. With n = 1 the selection moves to the new
// card; with n ≥ 2 the new card is added while fewer than n are selected,
// otherwise it takes the place of the first one chosen. The order of choice
// is kept, so the oldest choice is always first.
export function nextSelection(
  current: readonly number[],
  cardIdx: number,
  needed: number,
): number[] {
  if (current.includes(cardIdx)) {
    return [...current];
  }
  if (needed <= 1) {
    return [cardIdx];
  }
  if (current.length < needed) {
    return [...current, cardIdx];
  }
  return [...current.slice(current.length - needed + 1), cardIdx];
}
