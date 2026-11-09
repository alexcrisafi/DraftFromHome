// Copy and share of a link (D-038, A-041).

// Starts the copy right away: iOS refuses to copy after an await (D-038),
// so call it in the click handler, before any await of your own.
export function copyText(text: string): Promise<void> {
  try {
    return navigator.clipboard.writeText(text);
  } catch (reason) {
    return Promise.reject(reason);
  }
}

export type ShareResult = "shared" | "cancelled" | "copied" | "copy-failed";

// The phone's share sheet when there is one; otherwise, or when the browser
// refuses it (Safari can, after a network call: A-041), the copy.
export async function shareOrCopy(data: {
  title: string;
  text: string;
  url: string;
}): Promise<ShareResult> {
  if ("share" in navigator && navigator.canShare?.(data) !== false) {
    try {
      await navigator.share(data);
      return "shared";
    } catch (reason) {
      // The user closed the share sheet: nothing to say.
      if (reason instanceof DOMException && reason.name === "AbortError") {
        return "cancelled";
      }
    }
  }
  try {
    await copyText(data.url);
    return "copied";
  } catch {
    return "copy-failed";
  }
}
