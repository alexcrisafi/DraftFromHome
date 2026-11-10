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

// ---- Night hours (design: Promemoria e fascia notturna; A-001) -------------

// The night is local 00:00–07:59: no reminders, silent draft messages.
export const NIGHT_END_HOUR = 8;

// Hour 0–23 at `now` (epoch ms) in `timeZone`. An invalid name counts as UTC.
export function localHour(timeZone: string, now: number): number {
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .find((part) => part.type === "hour")?.value;
  let hour: string | undefined;
  try {
    hour = format(timeZone);
  } catch {
    hour = format("UTC");
  }
  return Number(hour) % 24;
}

export function isNightHour(timeZone: string, now: number): boolean {
  return localHour(timeZone, now) < NIGHT_END_HOUR;
}

// ---- Match reminders (M10-T36, D-094, A-077) --------------------------------

const MATCH_REMINDER_ZONE = "Europe/Rome";
const MATCH_REMINDER_WEEKDAYS: readonly string[] = ["Tue", "Sat"];
const MATCH_REMINDER_HOUR = 18;

function romeParts(now: number): Map<string, string> {
  return new Map(
    new Intl.DateTimeFormat("en-US", {
      timeZone: MATCH_REMINDER_ZONE,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
}

// Tuesday or Saturday, 18:00-18:59 in Europe/Rome (DST follows Rome).
export function isMatchReminderTime(now: number): boolean {
  const parts = romeParts(now);
  return (
    MATCH_REMINDER_WEEKDAYS.includes(parts.get("weekday") ?? "") &&
    Number(parts.get("hour")) % 24 === MATCH_REMINDER_HOUR
  );
}

// The date at `now` in Europe/Rome, YYYY-MM-DD.
export function romeDate(now: number): string {
  const parts = romeParts(now);
  return `${parts.get("year") ?? ""}-${parts.get("month") ?? ""}-${parts.get("day") ?? ""}`;
}
