export const ENGINE_NAME = "mtg-draft-engine";

export { packSteps, pickGroups } from "./steps";
export type { PackStep } from "./steps";
export type { EngineError, EngineResult, InvalidLogReason } from "./errors";
export { createRng, shuffle } from "./random";
export type { Rng } from "./random";
export { cubeShortfall, validateConfig } from "./config";
export type { CubeShortfall, DraftConfig } from "./config";
export { buildPacks, packFor } from "./packs";
export type { Packs } from "./packs";
export { assignSeats } from "./seats";
export type { SeatAssignment } from "./seats";
export { replay } from "./replay";
export { replaySteps } from "./replay-steps";
export type { ReplayStep } from "./replay-steps";
export type {
  DraftState,
  PackInPlay,
  PickRecord,
  ReplayInput,
  SeatState,
} from "./replay";
export { applyPick } from "./pick";
export type { PickOutcome, PickRequest } from "./pick";
export { infoBar, packView, pool, tableView } from "./views";
export type {
  Direction,
  InfoBar,
  PackView,
  SeatPackView,
  SeatView,
  TableView,
} from "./views";
export { seatProgress } from "./progress";
export type { PackCount, SeatProgress } from "./progress";
export { decisionNotice, tableNotice } from "./table-notices";
export type { DecisionRef, TableNotice } from "./table-notices";
export { roundRobin } from "./round-robin";
export type { Pairing } from "./round-robin";
export { POINTS_DRAW, POINTS_WIN, standings } from "./standings";
export type { StandingMatch, StandingPlayer, StandingRow } from "./standings";
export {
  AUTOPICK_COLOR_BONUS,
  AUTOPICK_DEFAULT_ELO,
  PICK_TIMER_MS,
  autopickChoice,
  forcedPick,
  pickTimerMs,
  PICK_TIMER_PER_CARD_MS,
} from "./autopick";
export type { AutopickCard } from "./autopick";
