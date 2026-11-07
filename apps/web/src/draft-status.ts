// How the app names the status of a draft.
import type { DraftStatus } from "./api";

export const DRAFT_STATUS_TEXT: Record<DraftStatus, string> = {
  setup: "In preparazione",
  lobby: "In attesa dei giocatori",
  running: "In corso",
  done: "Finito",
};
