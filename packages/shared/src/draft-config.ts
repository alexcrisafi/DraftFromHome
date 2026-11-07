// Draft configuration limits and defaults, shared by the Worker and the web
// app (requirements: Configurazione del draft).

// A-009. packSize must also be an exact multiple of picksPerPass (D-023):
// that rule is checked by the engine's validateConfig.
export const DRAFT_CONFIG_LIMITS = {
  players: { min: 2, max: 8 },
  packsPerPlayer: { min: 1, max: 5 },
  packSize: { min: 5, max: 20 },
  picksPerPass: { min: 1, max: 3 },
} as const;

// A-019: settings of a new draft (provisional, to confirm with Alex).
export const DEFAULT_DRAFT_SETTINGS = {
  players: 8,
  packsPerPlayer: 3,
  packSize: 15,
  picksPerPass: 1,
  adminPlays: true,
} as const;
