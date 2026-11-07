// Time zone names (M2-T2, D-035): an IANA name accepted by Intl, never an
// offset such as +01:00.

export const MAX_TIME_ZONE_LENGTH = 64;

// Letters, digits and the separators of IANA names. The first character is a
// letter, so offsets like "+01:00" are rejected before Intl sees them.
const IANA_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

export function isIanaTimeZone(timeZone: string): boolean {
  return canonicalTimeZone(timeZone) !== null;
}

// The canonical spelling of a valid IANA name ("europe/rome" -> "Europe/Rome"),
// or null when the name is not valid.
export function canonicalTimeZone(timeZone: string): string | null {
  if (
    timeZone.length === 0 ||
    timeZone.length > MAX_TIME_ZONE_LENGTH ||
    !IANA_NAME_PATTERN.test(timeZone)
  ) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
      .timeZone;
  } catch {
    return null;
  }
}
