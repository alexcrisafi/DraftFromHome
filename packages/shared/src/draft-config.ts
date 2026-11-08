// Draft configuration limits and defaults, shared by the Worker and the web
// app (requirements: Configurazione del draft).

// A-009, D-047. packSize must also be an exact multiple of picksPerPass (D-023):
// that rule is checked by the engine's validateConfig.
export const DRAFT_CONFIG_LIMITS = {
  players: { min: 2, max: 8 },
  packsPerPlayer: { min: 1, max: 5 },
  packSize: { min: 5, max: 20 },
  picksPerPass: { min: 1, max: 2 },
} as const;

// A-019: settings of a new draft (provisional, to confirm with Alex).
export const DEFAULT_DRAFT_SETTINGS = {
  players: 8,
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
  adminPlays: true,
} as const;

// D-023: the pack sizes offered for a format, the exact multiples of
// picksPerPass within the packSize limits of A-009, in ascending order.
export function packSizeOptions(picksPerPass: number): number[] {
  const { min, max } = DRAFT_CONFIG_LIMITS.packSize;
  const options: number[] = [];
  for (let size = min; size <= max; size += 1) {
    if (size % picksPerPass === 0) {
      options.push(size);
    }
  }
  return options;
}

// The pack size kept when the format changes: the largest option not above
// packSize, else the smallest option.
export function fitPackSize(packSize: number, picksPerPass: number): number {
  const options = packSizeOptions(picksPerPass);
  let fitted = options[0] ?? DRAFT_CONFIG_LIMITS.packSize.min;
  for (const option of options) {
    if (option <= packSize) {
      fitted = option;
    }
  }
  return fitted;
}
