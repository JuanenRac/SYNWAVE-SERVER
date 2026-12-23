// =============================================================================
// SYNWAVE - src/programme/time.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Local time of a named zone and back, with the rules of the time zone database
// of the runtime (Intl). A local time stands for the first instant at which the
// clock of the zone shows it or a later one, so:
// - a time that is skipped (clocks going forward) is the instant of the jump;
// - a time that happens twice (clocks going back) is the first of the two.

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", era: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(zone, found);
  }
  return found;
}

/** A zone by its name (Area/Place or UTC); offsets written as +01:00 are not taken. */
export function knownZone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone) || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** The wall clock of the zone at an instant, written as the milliseconds of the same figures in UTC. */
export function localMillis(zone: string, instant: number): number {
  const parts: Record<string, string> = {};
  for (const part of formatter(zone).formatToParts(instant)) parts[part.type] = part.value;
  const whole = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second),
  );
  return whole + (((instant % 1000) + 1000) % 1000);
}

/** The first instant at which the zone shows `local` (same convention as localMillis) or a later time. */
export function instantOf(zone: string, local: number): number {
  const offsets = [local - DAY_MS, local + DAY_MS].map((probe) => localMillis(zone, probe) - probe);
  const exact = offsets.map((offset) => local - offset).filter((instant) => localMillis(zone, instant) === local);
  if (exact.length > 0) return Math.min(...exact);
  // Skipped: search the jump. The wall clock only moves forward around it.
  let low = local - Math.max(...offsets) - DAY_MS;
  let high = local - Math.min(...offsets) + DAY_MS;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (localMillis(zone, middle) >= local) high = middle;
    else low = middle;
  }
  return high;
}

/** "YYYY-MM-DDTHH:MM" of the zone at an instant. */
export function localText(zone: string, instant: number): string {
  return new Date(localMillis(zone, instant)).toISOString().slice(0, 16);
}

/** The milliseconds of a "YYYY-MM-DDTHH:MM" of a real calendar date from 2000 to 2099; null otherwise. */
export function parseLocal(text: string): number | null {
  const match = /^(20\d\d)-(\d\d)-(\d\d)T([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (match === null) return null;
  const [, year, month, day, hour, minute] = match.map(Number) as unknown as number[];
  const value = Date.UTC(year as number, (month as number) - 1, day as number, hour as number, minute as number);
  return new Date(value).toISOString().slice(0, 16) === text ? value : null;
}

export { DAY_MS };
