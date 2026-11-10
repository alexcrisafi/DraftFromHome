// The user's drafts of GET /api/me/drafts as the home (M10-T1) and the ☰
// menu (M10-T3, D-056) show them: the same state text and the same target.
import type { MyDraft } from "./api";
import { displayName } from "./names";

// «Tocca a te: N pacchetti», «In attesa di …», «Iscritto: …», «Draft finito».
export function myDraftStateText(draft: MyDraft): string {
  const { state } = draft;
  switch (state.kind) {
    case "pick":
      return `Tocca a te: ${String(state.packs)} ${
        state.packs === 1 ? "pacchetto" : "pacchetti"
      }`;
    case "waiting":
      return state.from === null
        ? "In attesa degli altri"
        : `In attesa di ${displayName(state.from)}`;
    case "lobby":
      return "Iscritto: in attesa dell'avvio";
    case "matches":
      return state.pending === 1 && state.opponent !== null
        ? `Partita da giocare contro ${displayName(state.opponent)}`
        : `Partite da giocare: ${String(state.pending)}`;
    case "deck":
      return "Draft finito";
  }
}

// The pick page when it is the user's turn, the table while waiting or in
// the lobby, the deck when the draft is finished.
export function myDraftHref(draft: MyDraft): string {
  const base = `/d/${draft.id}`;
  switch (draft.state.kind) {
    case "pick":
      return `${base}/pick`;
    case "waiting":
    case "lobby":
      return base;
    case "matches":
      return `${base}/matches`;
    case "deck":
      return `${base}/deck`;
  }
}
