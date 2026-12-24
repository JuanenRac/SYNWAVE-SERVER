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
  "ps_modes", "ps_align", "rt_messages", "rtplus", "ptyn", "long_ps", "ecc_lic", "free_groups", "oda", "tmc", "uecp",
  // Data sources not read yet.
  "source_webhook", "source_hls", "source_playout", "source_rss", "source_sensors",
] as const;

export interface PsFrame {
  text: string;
  seconds: number;
  repeats: number;
}

export interface RtMessage {
  text: string;
  seconds: number;
}

export interface Scheduled {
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

export const parseFrames = (value: unknown, report: Report, text: Text): PsFrame[] =>
  entries(value, "ps_frames", FRAMES_MAX, ["text", "seconds", "repeats"], report, (item, name) => {
    if (!isSeconds(item.seconds, 0.5, 60)) report(`${name}.seconds`, "must be from 0.5 to 60 seconds in steps of 0.1");
    if (!whole(item.repeats, 1, 16)) report(`${name}.repeats`, "must be a whole number from 1 to 16");
    return { text: text(item, "text", 8, `${name}.text`), seconds: item.seconds as number, repeats: item.repeats as number };
  });

export const parseMessages = (value: unknown, report: Report, text: Text): RtMessage[] =>
  entries(value, "rt_messages", MESSAGES_MAX, ["text", "seconds"], report, (item, name) => {
    if (!isSeconds(item.seconds, 5, 600)) report(`${name}.seconds`, "must be from 5 to 600 seconds");
    return { text: text(item, "text", 64, `${name}.text`), seconds: item.seconds as number };
  });

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const parseSchedule = (value: unknown, report: Report, text: Text): Scheduled[] =>
  entries(value, "schedule", SCHEDULE_MAX, ["target", "text", "days", "from", "to", "priority"], report, (item, name) => {
    const { target, days, from, to, priority } = item;
    if (target !== "ps" && target !== "radiotext") report(`${name}.target`, "must be ps or radiotext");
    const validDays = Array.isArray(days) && days.length > 0 && days.every((day) => whole(day, 1, 7)) && new Set(days).size === days.length;
    if (!validDays) report(`${name}.days`, "must list days from 1 (Monday) to 7 (Sunday) without repeats");
    if (typeof from !== "string" || !CLOCK.test(from)) report(`${name}.from`, "must be a time such as 07:30");
    if (typeof to !== "string" || !CLOCK.test(to) || to === from) report(`${name}.to`, "must be a time such as 09:00, other than the start");
    if (!whole(priority, 0, 9)) report(`${name}.priority`, "must be a whole number from 0 to 9");
    return {
      target: target === "radiotext" ? "radiotext" : "ps", text: text(item, "text", target === "radiotext" ? 64 : 8, `${name}.text`),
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
    if (item.target !== target || (found !== undefined && item.priority <= found.priority)) continue;
    const overnight = item.to < item.from;
    const holds = overnight
      ? (item.days.includes(today) && time >= item.from) || (item.days.includes(yesterday) && time < item.to)
      : item.days.includes(today) && time >= item.from && time < item.to;
    if (holds) found = item;
  }
  return found;
}

/** {station}, {date} (day-month) and {time}; any other text between braces stays as written. */
export function fillPlaceholders(text: string, station: string, timeZone: string, instant: number): string {
  if (!text.includes("{")) return text;
  const local = localText(timeZone, instant);
  const known: Record<string, string> = { station, date: `${local.slice(8, 10)}-${local.slice(5, 7)}`, time: local.slice(11) };
  return text.replace(/\{(station|date|time)\}/g, (_, name: string) => known[name] as string);
}
