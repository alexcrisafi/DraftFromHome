export const ENGINE_NAME = "mtg-draft-engine";

export { packSteps, pickGroups } from "./steps";
export type { PackStep } from "./steps";
export type { EngineError, EngineResult } from "./errors";
export { createRng, shuffle } from "./random";
export type { Rng } from "./random";
export { validateConfig } from "./config";
export type { DraftConfig } from "./config";
export { buildPacks, packFor } from "./packs";
export type { Packs } from "./packs";
export { assignSeats } from "./seats";
export type { SeatAssignment } from "./seats";
