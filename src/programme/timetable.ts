// =============================================================================
// SYNWAVE - src/programme/timetable.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The timetable as data: its checks, its conflicts and what it says for a time.
// It names programme information only (labels, texts, audio source and
// announcements). Nothing here reaches the transmitter.
import { isObject } from "../schema.ts";
import { DAY_MS, instantOf, knownZone, parseLocal } from "./time.ts";

export const ANNOUNCEMENTS = [
  "road_traffic", "transport", "warning", "news", "weather", "event", "special_event", "programme_information", "sport", "financial",
] as const;

export const ENTRIES_MAX = 100;
const EVENT_MAX_DAYS = 31;
const WEEK_MINUTES = 7 * 1440;
const PROBLEMS_MAX = 20;

/** The fields a timetable may set, and nothing else. */
export const FIELDS = ["service_label", "short_label", "radiotext", "dls", "audio_source", "announcements"] as const;
export type Field = (typeof FIELDS)[number];

export interface Programme {
  service_label?: string;
  short_label?: string;
  radiotext?: string;
  dls?: string;
  audio_source?: string;
  announcements?: string[];
}

export interface WeeklyEntry {
  id: string;
  name: string;
  /** 1 is Monday, 7 is Sunday: the day the entry starts. */
  days: number[];
  start: string;
  /** "24:00" is the end of the day; an end that is not after the start is on the next day. */
  end: string;
  changes: Programme;
}

export interface EventEntry {
  id: string;
  name: string;
  /** Local time of the zone, "YYYY-MM-DDTHH:MM". */
  start: string;
  end: string;
  changes: Programme;
}

export interface Timetable {
  time_zone: string;
  /** What is in force when no entry says otherwise. */
  defaults: Programme;
  weekly: WeeklyEntry[];
  events: EventEntry[];
}

export interface Problem {
  entry?: string;
  field: string;
  problem: string;
  /** For a conflict, the other entry and the fields both set. */
  other?: string;
  fields?: string[];
}

export class TimetableError extends Error {
  readonly problems: Problem[];

  constructor(problems: Problem[]) {
    super("The timetable is not valid.");
    this.problems = problems.slice(0, PROBLEMS_MAX);
  }
}

export const EMPTY_TIMETABLE: Timetable = { time_zone: "UTC", defaults: {}, weekly: [], events: [] };

const TEXT_LIMITS: Record<string, { min: number; max: number }> = {
  service_label: { min: 1, max: 16 },
  short_label: { min: 1, max: 8 },
  radiotext: { min: 0, max: 64 },
  // The limit of a dynamic label is in bytes.
  dls: { min: 0, max: 128 },
};

type Report = (field: string, problem: string) => void;

const printable = (value: string): boolean => !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value);

/** The programme fields of an object; anything else in it is a problem, so nothing else can slip through. */
export function parseProgramme(value: unknown, report: Report, prefix = "changes"): Programme {
  const out: Programme = {};
  if (!isObject(value)) {
    report(prefix, "must be an object");
    return out;
  }
  for (const [key, item] of Object.entries(value)) {
    const field = `${prefix}.${key}`;
    const limit = TEXT_LIMITS[key];
    if (limit !== undefined) {
      const length = typeof item !== "string" ? -1 : key === "dls" ? Buffer.byteLength(item) : [...item].length;
      if (typeof item !== "string" || !printable(item) || length < limit.min || length > limit.max) {
        report(field, `must be a text of ${limit.min} to ${limit.max} ${key === "dls" ? "bytes" : "characters"} without control characters`);
      } else out[key as "dls"] = item;
    } else if (key === "audio_source") {
      if (typeof item !== "string" || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(item)) report(field, "must be the name of a source: a-z, 0-9, dot, hyphen, underscore");
      else out.audio_source = item;
    } else if (key === "announcements") {
      const valid = Array.isArray(item) && item.every((kind) => (ANNOUNCEMENTS as readonly unknown[]).includes(kind)) && new Set(item).size === item.length;
      if (!valid) report(field, "must be a list of announcement kinds without repeats");
      else out.announcements = [...(item as string[])];
    } else report(field.slice(0, 80), "is not a field of the programme");
  }
  return out;
}

const DAY_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(text: string, end: boolean): number | null {
  if (end && text === "24:00") return 1440;
  const match = DAY_TIME.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** Minutes from the start of a weekly entry to its end. */
function duration(entry: { start: string; end: string }): number {
  const start = minutesOf(entry.start, false) as number;
  const end = minutesOf(entry.end, true) as number;
  return end > start ? end - start : end + 1440 - start;
}

/** A whole timetable, or a TimetableError that lists what is wrong, conflicts included. */
export function parseTimetable(value: unknown): Timetable {
  const problems: Problem[] = [];
  const fail = () => new TimetableError(problems);
  if (!isObject(value)) {
    problems.push({ field: "timetable", problem: "must be an object" });
    throw fail();
  }
  for (const key of Object.keys(value)) {
    if (!["time_zone", "defaults", "weekly", "events"].includes(key)) problems.push({ field: key.slice(0, 80), problem: "is not a field of the timetable" });
  }
  const zone = value.time_zone;
  if (typeof zone !== "string" || !knownZone(zone)) problems.push({ field: "time_zone", problem: "is not a known time zone (Area/Place or UTC)" });
  const defaults = parseProgramme(value.defaults ?? {}, (field, problem) => problems.push({ field, problem }), "defaults");

  const ids = new Set<string>();
  const list = <T>(name: "weekly" | "events", extra: string[], build: (entry: Record<string, unknown>, report: Report) => Partial<T>): T[] => {
    const raw = value[name] ?? [];
    if (!Array.isArray(raw) || raw.length > ENTRIES_MAX) {
      problems.push({ field: name, problem: `must be a list of at most ${ENTRIES_MAX} entries` });
      return [];
    }
    return raw.flatMap((item: unknown, index: number) => {
      const entry = isObject(item) ? item : {};
      const id = typeof entry.id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(entry.id) ? entry.id : undefined;
      const before = problems.length;
      const report: Report = (field, problem) => {
        if (problems.length < PROBLEMS_MAX) problems.push({ entry: id ?? `${name}[${index}]`, field, problem });
      };
      if (!isObject(item)) report(name, "must be an object");
      if (id === undefined) report("id", "must be 1 to 64 letters, digits, dots, hyphens or underscores");
      else if (ids.has(id)) report("id", "is used twice");
      else ids.add(id);
      for (const key of Object.keys(entry)) {
        if (!["id", "name", "start", "end", "changes", ...extra].includes(key)) report(key.slice(0, 80), "is not a field of an entry");
      }
      if (typeof entry.name !== "string" || entry.name.length < 1 || entry.name.length > 64 || !printable(entry.name)) {
        report("name", "must be a text of 1 to 64 characters");
      }
      const changes = parseProgramme(entry.changes, report);
      if (Object.keys(changes).length === 0 && problems.length === before) report("changes", "must set at least one field");
      const built = build(entry, report);
      return problems.length === before ? [{ id, name: entry.name, ...built, changes } as T] : [];
    });
  };

  const weekly = list<WeeklyEntry>("weekly", ["days"], (entry, report) => {
    const { days, start, end } = entry;
    const validDays = Array.isArray(days) && days.length > 0 && days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) &&
      new Set(days).size === days.length;
    if (!validDays) report("days", "must list days from 1 (Monday) to 7 (Sunday) without repeats");
    const from = typeof start === "string" ? minutesOf(start, false) : null;
    const to = typeof end === "string" ? minutesOf(end, true) : null;
    if (from === null) report("start", "must be HH:MM");
    if (to === null) report("end", "must be HH:MM, or 24:00");
    if (from !== null && from === to) report("end", "cannot be the start");
    return { days: validDays ? [...(days as number[])].sort() : [], start: start as string, end: end as string };
  });

  const events = list<EventEntry>("events", [], (entry, report) => {
    const from = typeof entry.start === "string" ? parseLocal(entry.start) : null;
    const to = typeof entry.end === "string" ? parseLocal(entry.end) : null;
    if (from === null) report("start", "must be a real date and time, YYYY-MM-DDTHH:MM, from 2000 to 2099");
    if (to === null) report("end", "must be a real date and time, YYYY-MM-DDTHH:MM, from 2000 to 2099");
    if (from !== null && to !== null && (to <= from || to - from > EVENT_MAX_DAYS * DAY_MS)) {
      report("end", `must be after the start and at most ${EVENT_MAX_DAYS} days later`);
    }
    return { start: entry.start as string, end: entry.end as string };
  });

  if (problems.length > 0) throw fail();
  const table: Timetable = { time_zone: zone as string, defaults, weekly, events };
  problems.push(...conflicts(table));
  if (problems.length > 0) throw fail();
  return table;
}

const shared = (a: Programme, b: Programme): string[] => FIELDS.filter((field) => a[field] !== undefined && b[field] !== undefined);

/**
 * Two entries of the same kind that overlap and set the same field: there would be no way to say which one wins.
 * A one-off event over a weekly entry is not a conflict: the event wins.
 */
export function conflicts(table: Timetable): Problem[] {
  const found: Problem[] = [];
  const report = (entry: string, other: string, fields: string[]) => {
    if (found.length < PROBLEMS_MAX) found.push({ entry, other, fields, field: fields[0] as string, problem: "overlaps and sets the same field" });
  };
  // Every run of a weekly entry as minutes of the week; a run that crosses the end of the week is split.
  const runs = table.weekly.flatMap((entry) => entry.days.flatMap((day) => {
    const start = (day - 1) * 1440 + (minutesOf(entry.start, false) as number);
    const end = start + duration(entry);
    return end <= WEEK_MINUTES ? [{ entry, start, end }] : [{ entry, start, end: WEEK_MINUTES }, { entry, start: 0, end: end - WEEK_MINUTES }];
  }));
  const seen = new Set<string>();
  for (let i = 0; i < runs.length; i += 1) {
    for (let j = i + 1; j < runs.length; j += 1) {
      const [a, b] = [runs[i]!, runs[j]!];
      if (a.entry === b.entry || a.start >= b.end || b.start >= a.end) continue;
      const fields = shared(a.entry.changes, b.entry.changes);
      const key = `${a.entry.id}\n${b.entry.id}`;
      if (fields.length > 0 && !seen.has(key)) {
        seen.add(key);
        report(a.entry.id, b.entry.id, fields);
      }
    }
  }
  for (let i = 0; i < table.events.length; i += 1) {
    for (let j = i + 1; j < table.events.length; j += 1) {
      const [a, b] = [table.events[i]!, table.events[j]!];
      // The text form of local times sorts as the times do.
      if (a.start >= b.end || b.start >= a.end) continue;
      const fields = shared(a.changes, b.changes);
      if (fields.length > 0) report(a.id, b.id, fields);
    }
  }
  return found;
}

/** One run of an entry as instants. */
export interface Occurrence {
  id: string;
  name: string;
  kind: "weekly" | "event";
  start: number;
  end: number;
  changes: Programme;
}

const clockText = (day: number, minutes: number) => day + minutes * 60_000;

/**
 * The runs that touch [from, to]. A run that falls wholly inside a skipped hour has start equal to end: it does not happen.
 * Days of the calendar are counted on local dates, so a day of 23 or 25 hours is one day.
 */
export function occurrences(table: Timetable, from: number, to: number): Occurrence[] {
  const zone = table.time_zone;
  const found: Occurrence[] = [];
  const first = Math.floor(from / DAY_MS) - 2;
  const last = Math.floor(to / DAY_MS) + 2;
  for (let index = first; index <= last; index += 1) {
    const day = index * DAY_MS;
    const weekday = new Date(day).getUTCDay() || 7;
    for (const entry of table.weekly) {
      if (!entry.days.includes(weekday)) continue;
      const begin = minutesOf(entry.start, false) as number;
      found.push({
        id: entry.id, name: entry.name, kind: "weekly", changes: entry.changes,
        start: instantOf(zone, clockText(day, begin)), end: instantOf(zone, clockText(day, begin + duration(entry))),
      });
    }
  }
  for (const entry of table.events) {
    const start = instantOf(zone, parseLocal(entry.start) as number);
    const end = instantOf(zone, parseLocal(entry.end) as number);
    found.push({ id: entry.id, name: entry.name, kind: "event", changes: entry.changes, start, end });
  }
  // A run that was skipped is kept when it belongs here, so that the preview can say so.
  return found.filter((run) => run.end >= from && run.start <= to);
}
