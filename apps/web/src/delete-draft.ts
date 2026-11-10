// «Elimina draft» (D-077): the word to type before «Elimina» is enabled.
export const DELETE_CONFIRM_WORD = "delete";

// Exact match: no trim, no case folding, no Unicode normalisation.
export function isDeleteConfirmed(text: string): boolean {
  return text === DELETE_CONFIRM_WORD;
}
