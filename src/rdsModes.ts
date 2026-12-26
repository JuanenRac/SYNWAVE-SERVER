// =============================================================================
// SYNWAVE - src/rdsModes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What goes with the RDS data beyond the plain fields: the ways of showing the
// station name, radio text messages, placeholders and timed messages. SYNWAVE-MUX
// sends one fixed name and one radio text, so the display modes and the messages
// in turns are kept and checked here but not sent; UNSUPPORTED says so.
import { localText } from "./programme/time.ts";
import { isObject } from "./schema.ts";

/** Printable ASCII that is the same in the character table of RDS: without $ ^ ` ~. */
export const AIRABLE = /^[ -#%-\]_a-z{|}]*$/;
export const PLACEHOLDER_MARK = /\{(station|time|date|weekday|wd|day_month|freq|freq_fm|freqfm|fm_freq|freq_mhz)\}/g;
export const PS_MODES = ["static", "frames", "scroll", "words", "blocks"] as const;
export const PS_ALIGNS = ["left", "center", "right"] as const;
export const SEQUENCE_GROUPS = ["0A", "2A", "14A"] as const;
export const FRAMES_MAX = 32;
export const PS_TEXT_MAX = 128;
export const STATION_NAME_MAX = 32;
export const MESSAGES_MAX = 16;
export const SCHEDULE_MAX = 32;
export const SEQUENCE_MAX = 32;
/** The composite leaves 6 % for RDS beside the audio (85 %) and the pilot (9 %) of SYNWAVE-MUX. */
export const RDS_LEVEL_MIN = 0.01;
export const RDS_LEVEL_MAX = 0.06;

/** What can be prepared but SYNWAVE-MUX cannot send yet. */
export const UNSUPPORTED = [
  "ps_modes", "ps_align", "rt_messages", "rt_keep_screen", "rtplus", "ptyn", "long_ps", "ecc_lic", "free_groups", "oda", "tmc", "uecp", "rds2",
  // Data sources not read yet.
  "source_webhook", "source_hls", "source_playout", "source_rss", "source_sensors",
] as const;

/**
 * The switches of the features. What acts by itself or goes to the network starts off; the rest does nothing until it is
 * filled in. Switching one off keeps what was set up.
 */
export const DEFAULT_SWITCHES = {
  af: true, other_stations: true, ps_modes: true, rt_messages: true, placeholders: true, sequence: true,
  schedule: false, timetable: false, sources: false,
};
export type Switches = typeof DEFAULT_SWITCHES;

export function parseSwitches(value: unknown, report: Report): Switches {
  if (!isObject(value) || !Object.entries(value).every(([key, item]) => Object.hasOwn(DEFAULT_SWITCHES, key) && typeof item === "boolean")) {
    report("switches", `holds true or false for ${Object.keys(DEFAULT_SWITCHES).join(", ")}`);
    return { ...DEFAULT_SWITCHES };
  }
  return { ...DEFAULT_SWITCHES, ...(value as Partial<Switches>) };
}

export interface PsFrame {
  /** A frame, message or slot that is switched off is kept and not used; left out, it is on. */
  enabled?: boolean;
  text: string;
  seconds: number;
  repeats: number;
}

/** One place of the rotation of radio texts. */
export interface RtMessage {
  text: string;
  /** Texts that take turns with `text` each time this place comes. */
  also: string[];
  /** How long it stays: for some seconds, or until it was sent whole some times. */
  by: "time" | "count";
  seconds: number;
  count: number;
  /** 1: every turn; 3: one turn in three. */
  every: number;
  enabled: boolean;
  /** Days it is valid from and until, "YYYY-MM-DD", or "" for no end. */
  from: string;
  until: string;
}
export const ALSO_MAX = 8;
const DAY = /^$|^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export interface Scheduled {
  enabled?: boolean;
  target: "ps" | "radiotext";
  text: string;
  /** 1 (Monday) to 7 (Sunday). */
  days: number[];
  from: string;
  to: string;
  /** Of two that are in force, the higher one is shown; of equal ones, the first. */
  priority: number;
}

export type Report = (field: string, problem: string) => void;
type Text = (source: Record<string, unknown>, key: string, max: number, name: string) => string;

const whole = (value: unknown, min: number, max: number): boolean => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
/** Seconds in steps of a tenth. */
export const isSeconds = (value: unknown, min: number, max: number): boolean =>
  typeof value === "number" && value >= min && value <= max && Math.abs(value * 10 - Math.round(value * 10)) < 1e-6;

function entries<T>(value: unknown, field: string, max: number, fields: string[], report: Report,
  read: (item: Record<string, unknown>, name: string) => T): T[] {
  if (!Array.isArray(value) || value.length > max) {
    report(field, `must list at most ${max} entries`);
    return [];
  }
  return value.flatMap((item: unknown, index) => {
    const name = `${field}[${index}]`;
    if (!isObject(item)) {
      report(name, "must be an object");
      return [];
    }
    for (const key of Object.keys(item)) if (!fields.includes(key)) report(`${name}.${key.slice(0, 40)}`, "is not a field of this entry");
    return [read(item, name)];
  });
}

/**
 * A text for the 8 characters of the name. A placeholder is written longer than what it stands for, so only the rest has to fit;
 * what does not fit once filled is cut.
 */
function screenText(item: Record<string, unknown>, field: string, report: Report, text: Text): string {
  const written = text(item, "text", 64, field);
  if (written.replace(PLACEHOLDER_MARK, "").trim().length > 8) report(field, "must be at most 8 characters besides the placeholders");
  return written;
}

export const parseFrames = (value: unknown, report: Report, text: Text): PsFrame[] =>
  entries(value, "ps_frames", FRAMES_MAX, ["enabled", "text", "seconds", "repeats"], report, (item, name) => {
    if (item.enabled !== undefined && typeof item.enabled !== "boolean") report(`${name}.enabled`, "must be true or false");
    if (!isSeconds(item.seconds, 0.5, 60)) report(`${name}.seconds`, "must be from 0.5 to 60 seconds in steps of 0.1");
    if (!whole(item.repeats, 1, 16)) report(`${name}.repeats`, "must be a whole number from 1 to 16");
    return { enabled: item.enabled !== false, text: screenText(item, `${name}.text`, report, text), seconds: item.seconds as number, repeats: item.repeats as number };
  });

export const parseMessages = (value: unknown, report: Report, text: Text): RtMessage[] =>
  entries(value, "rt_messages", MESSAGES_MAX, ["text", "also", "by", "seconds", "count", "every", "enabled", "from", "until"], report, (given, name) => {
    const item: Record<string, unknown> = { also: [], by: "time", seconds: 30, count: 3, every: 1, enabled: true, from: "", until: "", ...given };
    if (item.by !== "time" && item.by !== "count") report(`${name}.by`, "must be time or count");
    if (!isSeconds(item.seconds, 5, 600)) report(`${name}.seconds`, "must be from 5 to 600 seconds");
    if (!whole(item.count, 1, 32)) report(`${name}.count`, "must be a whole number from 1 to 32");
    if (!whole(item.every, 1, 10)) report(`${name}.every`, "must be a whole number from 1 to 10");
    if (typeof item.enabled !== "boolean") report(`${name}.enabled`, "must be true or false");
    for (const key of ["from", "until"]) {
      if (typeof item[key] !== "string" || !DAY.test(item[key] as string)) report(`${name}.${key}`, "must be a date such as 2030-01-31, or empty");
    }
    if (item.from !== "" && item.until !== "" && (item.until as string) < (item.from as string)) report(`${name}.until`, "must not be before the first day");
    let also: string[] = [];
    if (!Array.isArray(item.also) || item.also.length > ALSO_MAX) report(`${name}.also`, `must list at most ${ALSO_MAX} texts`);
    else also = item.also.map((other: unknown, index) => text({ other }, "other", 64, `${name}.also[${index}]`));
    return {
      text: text(item, "text", 64, `${name}.text`), also, by: item.by === "count" ? "count" : "time", seconds: item.seconds as number,
      count: item.count as number, every: item.every as number, enabled: item.enabled === true, from: item.from as string, until: item.until as string,
    };
  });

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const parseSchedule = (value: unknown, report: Report, text: Text): Scheduled[] =>
  entries(value, "schedule", SCHEDULE_MAX, ["enabled", "target", "text", "days", "from", "to", "priority"], report, (item, name) => {
    if (item.enabled !== undefined && typeof item.enabled !== "boolean") report(`${name}.enabled`, "must be true or false");
    const { target, days, from, to, priority } = item;
    if (target !== "ps" && target !== "radiotext") report(`${name}.target`, "must be ps or radiotext");
    const validDays = Array.isArray(days) && days.length > 0 && days.every((day) => whole(day, 1, 7)) && new Set(days).size === days.length;
    if (!validDays) report(`${name}.days`, "must list days from 1 (Monday) to 7 (Sunday) without repeats");
    if (typeof from !== "string" || !CLOCK.test(from)) report(`${name}.from`, "must be a time such as 07:30");
    if (typeof to !== "string" || !CLOCK.test(to) || to === from) report(`${name}.to`, "must be a time such as 09:00, other than the start");
    if (!whole(priority, 0, 9)) report(`${name}.priority`, "must be a whole number from 0 to 9");
    return {
      enabled: item.enabled !== false, target: target === "radiotext" ? "radiotext" : "ps", text: target === "radiotext" ? text(item, "text", 64, `${name}.text`) : screenText(item, `${name}.text`, report, text),
      days: validDays ? [...(days as number[])].sort() : [], from: from as string, to: to as string, priority: priority as number,
    };
  });

/** The order of the groups, with the rules of SYNWAVE-MUX. */
export function parseSequence(value: unknown, otherStations: boolean, report: Report): string[] {
  if (!Array.isArray(value) || value.length > SEQUENCE_MAX || !value.every((item) => (SEQUENCE_GROUPS as readonly unknown[]).includes(item))) {
    report("sequence", `must list at most ${SEQUENCE_MAX} of ${SEQUENCE_GROUPS.join(", ")}`);
    return [];
  }
  if (value.length > 0 && !(value.includes("0A") && value.includes("2A") && (!otherStations || value.includes("14A")))) {
    report("sequence", "must hold 0A and 2A, and 14A when there are other stations");
  }
  return [...(value as string[])];
}

/** The entry in force at an instant of the time zone, for one target. An end before the start goes past midnight. */
export function inForce(schedule: Scheduled[], target: Scheduled["target"], timeZone: string, instant: number): Scheduled | undefined {
  const local = localText(timeZone, instant);
  const time = local.slice(11);
  const today = new Date(`${local.slice(0, 10)}T00:00:00Z`).getUTCDay() || 7;
  const yesterday = today === 1 ? 7 : today - 1;
  let found: Scheduled | undefined;
  for (const item of schedule) {
    if (item.enabled === false || item.target !== target || (found !== undefined && item.priority <= found.priority)) continue;
    const overnight = item.to < item.from;
    const holds = overnight
      ? (item.days.includes(today) && time >= item.from) || (item.days.includes(yesterday) && time < item.to)
      : item.days.includes(today) && time >= item.from && time < item.to;
    if (holds) found = item;
  }
  return found;
}
