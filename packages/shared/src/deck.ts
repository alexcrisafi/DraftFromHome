// Decks (design: Mazzi; A-022, D-042), shared by the Worker and the web app.
import { DRAFT_CONFIG_LIMITS } from "./draft-config.ts";

// The colors a deck can hold basics of; no Wastes (A-022).
export const BASIC_COLORS = ["W", "U", "B", "R", "G"] as const;

export type BasicColor = (typeof BASIC_COLORS)[number];

// Upper bound of the basics of one color (A-022).
export const MAX_BASICS_PER_COLOR = 60;

export type Basics = Record<BasicColor, number>;

// The largest pool, so the largest main: packs × pack size at the limits
// of A-009 (100 cards).
export const MAX_POOL_SIZE =
  DRAFT_CONFIG_LIMITS.packsPerPlayer.max * DRAFT_CONFIG_LIMITS.packSize.max;
