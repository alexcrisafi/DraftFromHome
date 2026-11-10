// The name of a draft (M10-T14; D-064, A-064).

export const MAX_DRAFT_NAME_LENGTH = 60;

// Inner whitespace collapsed to one space, edges trimmed; "" becomes null.
export function normalizeDraftName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim();
  return name === "" ? null : name;
}

// The draft name when it is not blank, else the cube name when it is not
// blank, else null. Never "" and never with spaces at the edges.
export function draftTitle(
  name: string | null | undefined,
  cubeName: string | null | undefined,
): string | null {
  for (const candidate of [name, cubeName]) {
    const trimmed = candidate?.trim() ?? "";
    if (trimmed !== "") {
      return trimmed;
    }
  }
  return null;
}
