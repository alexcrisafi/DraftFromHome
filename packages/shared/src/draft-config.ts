// Draft configuration limits and defaults, shared by the Worker and the web
// app (requirements: Configurazione del draft).

// A-009, D-047: the technical limits of the API. packSize must also be an
// exact multiple of picksPerPass (D-023): that rule is checked by the
// engine's validateConfig. The API does not apply D-048.
export const DRAFT_CONFIG_LIMITS = {
  players: { min: 2, max: 8 },
  packsPerPlayer: { min: 1, max: 5 },
  packSize: { min: 5, max: 20 },
  picksPerPass: { min: 1, max: 2 },
} as const;

// D-048: the cards each player has at the end of the draft
// (packsPerPlayer x packSize), in at most MAX_OFFERED_PACKS packs. These rules
// only shape the choices of the web app.
export const DRAFT_CARDS_PER_PLAYER = { min: 42, max: 50 } as const;
export const MAX_OFFERED_PACKS = 4;

// A-019 as changed by D-048: settings of a new draft.
export const DEFAULT_DRAFT_SETTINGS = {
  players: 6,
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
  adminPlays: true,
} as const;

// D-048: the configuration a format change goes to.
export const FORMAT_DEFAULTS: Readonly<
  Record<number, { readonly packSize: number; readonly packsPerPlayer: number }>
> = {
  1: { packSize: 15, packsPerPlayer: 3 },
  2: { packSize: 14, packsPerPlayer: 3 },
};

// D-048: the packs per player for a pack size, the p in 1..MAX_OFFERED_PACKS
// with a total in DRAFT_CARDS_PER_PLAYER, or undefined when there is none.
// The p is unique: p and p + 1 both fit 42..50 only when p >= 6.
export function packsPerPlayerFor(packSize: number): number | undefined {
  for (let packs = 1; packs <= MAX_OFFERED_PACKS; packs += 1) {
    const total = packs * packSize;
    if (
      total >= DRAFT_CARDS_PER_PLAYER.min &&
      total <= DRAFT_CARDS_PER_PLAYER.max
    ) {
      return packs;
    }
  }
  return undefined;
}

// D-023, D-048: the pack sizes offered for a format, in ascending order: the
// exact multiples of picksPerPass within the packSize limits of A-009 that
// have a D-048 total.
export function packSizeOptions(picksPerPass: number): number[] {
  const { min, max } = DRAFT_CONFIG_LIMITS.packSize;
  const options: number[] = [];
  for (let size = min; size <= max; size += 1) {
    if (size % picksPerPass === 0 && packsPerPlayerFor(size) !== undefined) {
      options.push(size);
    }
  }
  return options;
}

// D-048: the pack size and packs per player of a format. A format without an
// entry in FORMAT_DEFAULTS falls back to its first offered pack size.
export function formatDefaults(picksPerPass: number): {
  packSize: number;
  packsPerPlayer: number;
} {
  const defaults = FORMAT_DEFAULTS[picksPerPass];
  if (defaults !== undefined) {
    return {
      packSize: defaults.packSize,
      packsPerPlayer: defaults.packsPerPlayer,
    };
  }
  const packSize =
    packSizeOptions(picksPerPass)[0] ?? DEFAULT_DRAFT_SETTINGS.packSize;
  return {
    packSize,
    packsPerPlayer:
      packsPerPlayerFor(packSize) ?? DEFAULT_DRAFT_SETTINGS.packsPerPlayer,
  };
}
