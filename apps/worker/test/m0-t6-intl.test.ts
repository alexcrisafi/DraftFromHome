import { describe, expect, it } from "vitest";

// Acceptance tests for M0-T6 (technical spikes), AC1.
// Runs inside workerd through @cloudflare/vitest-plugin. The reminder cron
// (design: «Promemoria e fascia notturna») computes each player's local hour
// with Intl.DateTimeFormat and users.timezone, so the Workers runtime must
// resolve IANA zones correctly, with and without daylight saving time.
// No app code is involved: this checks the runtime itself.

const ZONES = ["Europe/Rome", "America/New_York", "Asia/Tokyo"] as const;
type Zone = (typeof ZONES)[number];

interface LocalTime {
  date: string; // YYYY-MM-DD
  hour: number;
  minute: number;
}

function localTime(instant: Date, timeZone: Zone): LocalTime {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);

  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((p) => p.type === type);
    if (found === undefined) {
      throw new Error(`missing ${type} part`);
    }
    return found.value;
  };

  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    hour: Number(part("hour")),
    minute: Number(part("minute")),
  };
}

// [label, UTC instant, zone, expected local date, hour, minute]
type Case = [string, number, Zone, string, number, number];

const CASES: Case[] = [
  // Europe/Rome: CET (UTC+1) in winter, CEST (UTC+2) in summer.
  [
    "Rome winter, CET",
    Date.UTC(2026, 0, 15, 12, 0),
    "Europe/Rome",
    "2026-01-15",
    13,
    0,
  ],
  [
    "Rome summer, CEST",
    Date.UTC(2026, 6, 15, 12, 0),
    "Europe/Rome",
    "2026-07-15",
    14,
    0,
  ],
  [
    "Rome winter, day rolls over",
    Date.UTC(2026, 0, 15, 23, 30),
    "Europe/Rome",
    "2026-01-16",
    0,
    30,
  ],
  // Europe 2026: forward on Sun 29 March at 01:00 UTC.
  [
    "Rome last minute of CET",
    Date.UTC(2026, 2, 29, 0, 59),
    "Europe/Rome",
    "2026-03-29",
    1,
    59,
  ],
  [
    "Rome first minute of CEST",
    Date.UTC(2026, 2, 29, 1, 0),
    "Europe/Rome",
    "2026-03-29",
    3,
    0,
  ],
  // Europe 2026: back on Sun 25 October at 01:00 UTC.
  [
    "Rome last minute of CEST",
    Date.UTC(2026, 9, 25, 0, 59),
    "Europe/Rome",
    "2026-10-25",
    2,
    59,
  ],
  [
    "Rome first minute of CET",
    Date.UTC(2026, 9, 25, 1, 0),
    "Europe/Rome",
    "2026-10-25",
    2,
    0,
  ],

  // America/New_York: EST (UTC-5) in winter, EDT (UTC-4) in summer.
  [
    "New York winter, EST",
    Date.UTC(2026, 0, 15, 12, 0),
    "America/New_York",
    "2026-01-15",
    7,
    0,
  ],
  [
    "New York summer, EDT",
    Date.UTC(2026, 6, 15, 12, 0),
    "America/New_York",
    "2026-07-15",
    8,
    0,
  ],
  [
    "New York winter, day rolls back",
    Date.UTC(2026, 0, 15, 3, 0),
    "America/New_York",
    "2026-01-14",
    22,
    0,
  ],
  // US 2026: forward on Sun 8 March at 07:00 UTC.
  [
    "New York last minute of EST",
    Date.UTC(2026, 2, 8, 6, 59),
    "America/New_York",
    "2026-03-08",
    1,
    59,
  ],
  [
    "New York first minute of EDT",
    Date.UTC(2026, 2, 8, 7, 0),
    "America/New_York",
    "2026-03-08",
    3,
    0,
  ],
  // US 2026: back on Sun 1 November at 06:00 UTC.
  [
    "New York last minute of EDT",
    Date.UTC(2026, 10, 1, 5, 59),
    "America/New_York",
    "2026-11-01",
    1,
    59,
  ],
  [
    "New York first minute of EST",
    Date.UTC(2026, 10, 1, 6, 0),
    "America/New_York",
    "2026-11-01",
    1,
    0,
  ],

  // Asia/Tokyo: JST (UTC+9) all year, no daylight saving time.
  [
    "Tokyo winter",
    Date.UTC(2026, 0, 15, 12, 0),
    "Asia/Tokyo",
    "2026-01-15",
    21,
    0,
  ],
  [
    "Tokyo summer",
    Date.UTC(2026, 6, 15, 12, 0),
    "Asia/Tokyo",
    "2026-07-15",
    21,
    0,
  ],
  [
    "Tokyo, day rolls over",
    Date.UTC(2026, 0, 15, 20, 0),
    "Asia/Tokyo",
    "2026-01-16",
    5,
    0,
  ],
  [
    "Tokyo at the Europe spring switch",
    Date.UTC(2026, 2, 29, 1, 0),
    "Asia/Tokyo",
    "2026-03-29",
    10,
    0,
  ],
  [
    "Tokyo at the US autumn switch",
    Date.UTC(2026, 10, 1, 6, 0),
    "Asia/Tokyo",
    "2026-11-01",
    15,
    0,
  ],
];

describe("M0-T6 Intl time zones in the Workers runtime", () => {
  it("M0-T6-AC1: tests run in the Workers runtime", () => {
    expect(navigator.userAgent).toBe("Cloudflare-Workers");
  });

  it.each(CASES)(
    "M0-T6-AC1: %s gives the right local time",
    (_label, utc, zone, date, hour, minute) => {
      expect(localTime(new Date(utc), zone)).toEqual({ date, hour, minute });
    },
  );

  it("M0-T6-AC1: the local hour is enough to apply the 00:00-07:59 night window", () => {
    // 2026-11-07T23:30Z: past midnight in Rome, morning in Tokyo, evening in New York.
    const instant = new Date(Date.UTC(2026, 10, 7, 23, 30));
    const isNight = (zone: Zone): boolean => localTime(instant, zone).hour < 8;

    expect(localTime(instant, "Europe/Rome")).toEqual({
      date: "2026-11-08",
      hour: 0,
      minute: 30,
    });
    expect(localTime(instant, "Asia/Tokyo")).toEqual({
      date: "2026-11-08",
      hour: 8,
      minute: 30,
    });
    expect(localTime(instant, "America/New_York")).toEqual({
      date: "2026-11-07",
      hour: 18,
      minute: 30,
    });
    expect(isNight("Europe/Rome")).toBe(true);
    expect(isNight("Asia/Tokyo")).toBe(false);
    expect(isNight("America/New_York")).toBe(false);
  });

  it.each(ZONES)(
    "M0-T6-AC1: resolvedOptions echoes the IANA zone %s",
    (zone) => {
      expect(
        new Intl.DateTimeFormat("en-GB", { timeZone: zone }).resolvedOptions()
          .timeZone,
      ).toBe(zone);
    },
  );

  it("M0-T6-AC1: an unknown time zone throws a RangeError", () => {
    expect(
      () => new Intl.DateTimeFormat("en-GB", { timeZone: "Mars/Base" }),
    ).toThrow(RangeError);
  });
});
