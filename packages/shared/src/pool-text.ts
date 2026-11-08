// Text export of a pool (A-006, A-024, D-042): one line "1 <name>" per card,
// in the given order. Duplicate names stay separate lines.
export function poolText(names: readonly string[]): string {
  return names.map((name) => `1 ${name}\n`).join("");
}
