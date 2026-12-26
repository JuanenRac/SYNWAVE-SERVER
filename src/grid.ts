// =============================================================================
// SYNWAVE - src/grid.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// One grid for everything that goes by the time of day: programme (names, texts,
// audio source, announcements), RDS (preset and timed texts) and output level, as
// slots of a weekly calendar with holidays and as dated events. Off as shipped.
// While it is on, a field it sets goes before the earlier timetable of that field;
// a field it does not set is left to the earlier timetables, which are kept as
// they are. A manual override of those still wins. It has no way to arm, enable or
// mute the transmitter. Simulation: nothing is sent to an encoder or a transmitter.
import { ApiError } from "./errors.ts";
import { AIRABLE, PLACEHOLDER_MARK } from "./rdsModes.ts";
import { DAY_MS, instantOf, localText, parseLocal } from "./programme/time.ts";
import { FIELDS, parseProgramme, type Field, type Programme } from "./programme/timetable.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const GRID_ENTRIES_MAX = 200;
export const HOLIDAYS_MAX = 200;
export const GRID_PREVIEW_DAYS_MAX = 31;
const PREVIEW_CHANGES_MAX = 200;
const EVENT_MAX_DAYS = 31;
const PROBLEMS_MAX = 20;
const LEVEL_MIN_DB = -60;
const RAMP_MAX_S = 600;
/** The column of the week a holiday takes when it names none. */
export const HOLIDAY_COLUMN = 8;

export const GRID_FIELDS = [...FIELDS, "rds_preset", "rds_ps", "rds_radiotext", "level_db"] as const;
export type GridField = (typeof GRID_FIELDS)[number];

export interface GridChanges extends Programme {
  rds_preset?: string;
  rds_ps?: string;
  rds_radiotext?: string;
  level_db?: number;
}

interface Entry {
  id: string;
  name: string;
  enabled: boolean;
  /** 0 to 9: of two slots of a kind that set the same field, the higher one; of equal ones, the first. */
  priority: number;
  changes: GridChanges;
}

export interface GridSlot extends Entry {
  /** 1 (Monday) to 7 (Sunday), 8 for holidays. */
  days: number[];
  start: string;
  /** "24:00" is the end of the day; an end that is not after the start is on the next day. */
  end: string;
}

export interface GridEvent extends Entry {
  /** Local time of the station, "YYYY-MM-DDTHH:MM". */
  start: string;
  end: string;
}

export interface Holiday {
  /** "YYYY-MM-DD", or "MM-DD" for every year. */
  date: string;
  name: string;
  /** The column of the week that day takes: 1 to 7, or 8 for the holiday slots. */
  as: number;
}

export interface Grid {
  enabled: boolean;
  /** Time a change of output level takes while on air. */
  ramp_seconds: number;
  holidays: Holiday[];
  defaults: GridChanges;
  week: GridSlot[];
  events: GridEvent[];
}

export const EMPTY_GRID: Grid = { enabled: false, ramp_seconds: 0, holidays: [], defaults: {}, week: [], events: [] };

export interface GridDocument {
  version: 1;
  revision: number;
  grid: Grid;
}

interface Problem {
  field: string;
  problem: string;
}

/** What a saved preset and the licensed limit allow; null skips the check, as when a saved file is read back. */
export interface GridChecks {
  presets: string[] | null;
  limit: number | null;
}

type Report = (field: string, problem: string) => void;

const printable = (value: string): boolean => !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value);
const whole = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

function parseChanges(value: unknown, field: string, checks: GridChecks, report: Report): GridChanges {
  if (!isObject(value)) {
    report(field, "must be an object");
    return {};
  }
  const { rds_preset, rds_ps, rds_radiotext, level_db, ...programme } = value;
  const out: GridChanges = parseProgramme(programme, report, field);
  if (rds_preset !== undefined) {
    if (typeof rds_preset !== "string" || rds_preset.length < 1 || rds_preset.length > 32 || !AIRABLE.test(rds_preset) ||
      (checks.presets !== null && !checks.presets.includes(rds_preset))) report(`${field}.rds_preset`, "must name a saved preset of RDS");
    else out.rds_preset = rds_preset;
  }
  if (rds_ps !== undefined) {
    if (typeof rds_ps !== "string" || rds_ps.length > 64 || !AIRABLE.test(rds_ps) || rds_ps.trim() === "" ||
      rds_ps.replace(PLACEHOLDER_MARK, "").trim().length > 8) report(`${field}.rds_ps`, "must be a name of at most 8 characters of ASCII besides the placeholders");
    else out.rds_ps = rds_ps.trim();
  }
  if (rds_radiotext !== undefined) {
    if (typeof rds_radiotext !== "string" || rds_radiotext.length > 64 || !AIRABLE.test(rds_radiotext)) {
      report(`${field}.rds_radiotext`, "must be at most 64 characters of ASCII, without $ ^ ` ~");
    } else out.rds_radiotext = rds_radiotext.trim();
  }
  if (level_db !== undefined) {
    if (!(typeof level_db === "number" && level_db >= LEVEL_MIN_DB && level_db <= 0 && Math.abs(level_db * 10 - Math.round(level_db * 10)) < 1e-6)) {
      report(`${field}.level_db`, `must be from ${LEVEL_MIN_DB} to 0 dB in steps of 0.1`);
    } else if (checks.limit !== null && level_db > checks.limit) report(`${field}.level_db`, `must not be above the licensed limit of ${checks.limit} dB`);
    else out.level_db = level_db;
  }
  return out;
}

const DAY_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(text: unknown, end: boolean): number | null {
  if (typeof text !== "string") return null;
  if (end && text === "24:00") return 1440;
  const match = DAY_TIME.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** A yearly date is checked against a leap year, so that 29 February can be given. */
const realDate = (date: string): boolean => parseLocal(`${date.length === 5 ? `2096-${date}` : date}T00:00`) !== null;

/** A whole grid, or an ApiError that lists what is wrong. */
export function parseGrid(value: unknown, checks: GridChecks): Grid {
  const problems: Problem[] = [];
  const report: Report = (field, problem) => {
    if (problems.length < PROBLEMS_MAX) problems.push({ field: field.slice(0, 120), problem });
  };
  const fail = () => new ApiError("INVALID_SCHEMA", "The grid is not valid.", { problems });
  if (!isObject(value)) {
    report("grid", "must be an object");
    throw fail();
  }
  const given: Record<string, unknown> = { ...EMPTY_GRID, ...value };
  for (const key of Object.keys(given)) if (!(key in EMPTY_GRID)) report(key.slice(0, 40), "is not a field of the grid");
  if (typeof given.enabled !== "boolean") report("enabled", "must be true or false");
  if (!whole(given.ramp_seconds, 0, RAMP_MAX_S)) report("ramp_seconds", `must be a whole number from 0 to ${RAMP_MAX_S}`);

  const list = (key: string, max: number): unknown[] => {
    const items = given[key];
    if (Array.isArray(items) && items.length <= max) return items;
    report(key, `must be a list of at most ${max} entries`);
    return [];
  };

  const dates = new Set<string>();
  const holidays = list("holidays", HOLIDAYS_MAX).flatMap((item, index): Holiday[] => {
    const name = `holidays[${index}]`;
    if (!isObject(item) || Object.keys(item).some((key) => !["date", "name", "as"].includes(key))) {
      report(name, "is not a holiday");
      return [];
    }
    const { date, name: label, as = HOLIDAY_COLUMN } = item;
    if (typeof date !== "string" || !/^(20\d\d-)?\d\d-\d\d$/.test(date) || !realDate(date)) report(`${name}.date`, "must be a date, YYYY-MM-DD, or MM-DD for every year");
    else if (dates.has(date)) report(`${name}.date`, "is given twice");
    else dates.add(date);
    if (typeof label !== "string" || label.length < 1 || label.length > 64 || !printable(label)) report(`${name}.name`, "must be a text of 1 to 64 characters");
    if (!whole(as, 1, HOLIDAY_COLUMN)) report(`${name}.as`, "must be from 1 (Monday) to 7 (Sunday), or 8 for the holiday slots");
    return [{ date: date as string, name: label as string, as: as as number }];
  });

  const ids = new Set<string>();
  const entries = (key: "week" | "events", extra: string[]) => list(key, GRID_ENTRIES_MAX).flatMap((item, index) => {
    const at = `${key}[${index}]`;
    if (!isObject(item)) {
      report(at, "must be an object");
      return [];
    }
    for (const field of Object.keys(item)) {
      if (!["id", "name", "enabled", "priority", "start", "end", "changes", ...extra].includes(field)) report(`${at}.${field.slice(0, 40)}`, "is not a field of an entry");
    }
    const { id, name, enabled = true, priority = 0 } = item;
    if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(id)) report(`${at}.id`, "must be 1 to 64 letters, digits, dots, hyphens or underscores");
    else if (ids.has(id)) report(`${at}.id`, "is used twice");
    else ids.add(id);
    if (typeof name !== "string" || name.length < 1 || name.length > 64 || !printable(name)) report(`${at}.name`, "must be a text of 1 to 64 characters");
    if (typeof enabled !== "boolean") report(`${at}.enabled`, "must be true or false");
    if (!whole(priority, 0, 9)) report(`${at}.priority`, "must be a whole number from 0 to 9");
    const changes = parseChanges(item.changes, `${at}.changes`, checks, report);
    if (isObject(item.changes) && Object.keys(item.changes).length === 0) report(`${at}.changes`, "must set at least one field");
    return [{ item, at, entry: { id: id as string, name: name as string, enabled: enabled !== false, priority: priority as number, changes } }];
  });

  const week = entries("week", ["days"]).map(({ item, at, entry }): GridSlot => {
    const { days, start, end } = item;
    const valid = Array.isArray(days) && days.length > 0 && days.every((day) => whole(day, 1, HOLIDAY_COLUMN)) && new Set(days).size === days.length;
    if (!valid) report(`${at}.days`, "must list days from 1 (Monday) to 7 (Sunday), 8 for holidays, without repeats");
    const from = minutesOf(start, false);
    const to = minutesOf(end, true);
    if (from === null) report(`${at}.start`, "must be HH:MM");
    if (to === null) report(`${at}.end`, "must be HH:MM, or 24:00");
    if (from !== null && from === to) report(`${at}.end`, "cannot be the start");
    return { ...entry, days: valid ? [...(days as number[])].sort() : [], start: start as string, end: end as string };
  });

  const events = entries("events", []).map(({ item, at, entry }): GridEvent => {
    const from = typeof item.start === "string" ? parseLocal(item.start) : null;
    const to = typeof item.end === "string" ? parseLocal(item.end) : null;
    if (from === null) report(`${at}.start`, "must be a real date and time, YYYY-MM-DDTHH:MM, from 2000 to 2099");
    if (to === null) report(`${at}.end`, "must be a real date and time, YYYY-MM-DDTHH:MM, from 2000 to 2099");
    if (from !== null && to !== null && (to <= from || to - from > EVENT_MAX_DAYS * DAY_MS)) report(`${at}.end`, `must be after the start and at most ${EVENT_MAX_DAYS} days later`);
    return { ...entry, start: item.start as string, end: item.end as string };
  });

  const defaults = parseChanges(given.defaults, "defaults", checks, report);
  if (problems.length > 0) throw fail();
  return { enabled: given.enabled as boolean, ramp_seconds: given.ramp_seconds as number, holidays, defaults, week, events };
}

/** A saved document that is not understood is refused whole. */
export function parseGridDocument(value: unknown): GridDocument {
  if (!isObject(value) || value.version !== 1 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) {
    throw new Error("the saved grid is not understood");
  }
  // A preset deleted or a limit lowered after the grid was written is applied when it runs, so neither is checked here.
  return { version: 1, revision: value.revision as number, grid: parseGrid(value.grid, { presets: null, limit: null }) };
}

/** The holiday of a local date; one with the year goes before a yearly one. */
export const holidayOf = (grid: Grid, date: string): Holiday | undefined =>
  grid.holidays.find((item) => item.date === date) ?? grid.holidays.find((item) => item.date === date.slice(5));

interface Run {
  entry: GridSlot | GridEvent;
  /** 1 for a dated event, which goes before the week. */
  rank: number;
  index: number;
  start: number;
  end: number;
}

/** The runs of the slots that are on and touch [from, to]. A slot that goes past midnight belongs to the day it starts. */
export function gridRuns(grid: Grid, zone: string, from: number, to: number): Run[] {
  const found: Run[] = [];
  // Many slots share their hours, and working out a local time is the costly part.
  const known = new Map<number, number>();
  const at = (local: number) => {
    let instant = known.get(local);
    if (instant === undefined) known.set(local, (instant = instantOf(zone, local)));
    return instant;
  };
  for (let day = Math.floor(from / DAY_MS) - 2; day <= Math.floor(to / DAY_MS) + 2; day += 1) {
    const midnight = day * DAY_MS;
    const date = new Date(midnight).toISOString().slice(0, 10);
    const column = holidayOf(grid, date)?.as ?? (new Date(midnight).getUTCDay() || 7);
    grid.week.forEach((entry, index) => {
      if (!entry.enabled || !entry.days.includes(column)) return;
      const begin = minutesOf(entry.start, false) as number;
      const close = minutesOf(entry.end, true) as number;
      found.push({ entry, rank: 0, index, start: at(midnight + begin * 60_000), end: at(midnight + (close > begin ? close : close + 1440) * 60_000) });
    });
  }
  grid.events.forEach((entry, index) => {
    if (!entry.enabled) return;
    found.push({ entry, rank: 1, index, start: at(parseLocal(entry.start) as number), end: at(parseLocal(entry.end) as number) });
  });
  return found.filter((run) => run.end >= from && run.start <= to);
}

export interface Resolved {
  changes: GridChanges;
  /** Where each field comes from: "grid:default" or "grid:" and the identifier of a slot. */
  sources: Partial<Record<GridField, string>>;
}

/** Field by field: the defaults, then the week by priority, then the dated events by priority. */
export function resolve(grid: Grid, runs: Run[], instant: number): Resolved {
  const changes: GridChanges = {};
  const sources: Resolved["sources"] = {};
  const layer = (given: GridChanges, source: string) => {
    for (const field of GRID_FIELDS) {
      if (given[field] === undefined) continue;
      Object.assign(changes, { [field]: structuredClone(given[field]) });
      sources[field] = source;
    }
  };
  layer(grid.defaults, "grid:default");
  const holding = runs.filter((run) => run.start <= instant && instant < run.end)
    // The one that wins is applied last: of equal rank and priority, the first of the list.
    .sort((a, b) => a.rank - b.rank || a.entry.priority - b.entry.priority || b.index - a.index);
  for (const run of holding) layer(run.entry.changes, `grid:${run.entry.id}`);
  return { changes, sources };
}

export interface GridRds {
  preset?: { preset: string; reason: "date" | "week" | "default" };
  ps?: string;
  radiotext?: string;
}

export interface GridPower {
  /** null while the grid gives no level at this time. */
  level: number | null;
  ramp_seconds: number;
}

export class GridService {
  revision = 0;
  grid: Grid = structuredClone(EMPTY_GRID);
  saveFailed = false;
  /** True when there was a saved document and it could not be used; the file is kept aside. */
  readonly loadFailed: boolean = false;
  private readonly clock: Clock;
  private readonly file: JsonFile | null;
  private readonly zone: () => string;
  private readonly changed: (revision: number) => void;
  /** The runs of the days last asked for: working out the local times is the costly part. */
  private cache: { key: string; runs: Run[] } | null = null;

  constructor(clock: Clock, dataDir: string, zone: () => string, changed: (revision: number) => void) {
    this.clock = clock;
    this.zone = zone;
    this.changed = changed;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "grid.json");
    try {
      const saved = this.file?.read() ?? null;
      if (saved !== null) {
        const document = parseGridDocument(saved);
        this.revision = document.revision;
        this.grid = document.grid;
      }
    } catch (error) {
      console.error("the saved grid cannot be used:", (error as Error).message);
      this.file?.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  document(): GridDocument {
    return { version: 1, revision: this.revision, grid: this.grid };
  }

  private take(grid: Grid, revision: number): void {
    this.grid = grid;
    this.revision = revision;
    this.cache = null;
    try {
      this.file?.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      console.error("the grid cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
    this.changed(revision);
  }

  replace(baseRevision: unknown, value: unknown, checks: GridChecks): void {
    const grid = parseGrid(value, checks);
    if (baseRevision !== this.revision) throw new ApiError("STALE_REVISION", "The request was built on an older grid.");
    this.take(grid, this.revision + 1);
  }

  /** Takes the grid of a backup, as a new revision. */
  restore(document: GridDocument): void {
    this.take(document.grid, Math.max(this.revision, document.revision) + 1);
  }

  private runsAt(instant: number): Run[] {
    const zone = this.zone();
    const day = Math.floor(instant / DAY_MS);
    const key = `${this.revision} ${zone} ${day}`;
    if (this.cache?.key !== key) this.cache = { key, runs: gridRuns(this.grid, zone, day * DAY_MS, (day + 1) * DAY_MS) };
    return this.cache.runs;
  }

  /** What the grid says at an instant; nothing while it is off. */
  at(instant: number): Resolved {
    return this.grid.enabled ? resolve(this.grid, this.runsAt(instant), instant) : { changes: {}, sources: {} };
  }

  /** The instants in (from, to] at which a slot of these runs starts or ends. */
  private static boundaries(runs: Run[], from: number, to: number): number[] {
    const found = new Set<number>();
    for (const run of runs) {
      if (run.start === run.end) continue;
      for (const instant of [run.start, run.end]) if (instant > from && instant <= to) found.add(instant);
    }
    return [...found].sort((a, b) => a - b);
  }

  /** The programme fields over a span of time, for the programme in force and its preview. */
  window(from: number, to: number) {
    const { grid } = this;
    const runs = grid.enabled ? gridRuns(grid, this.zone(), from, to) : [];
    return {
      boundaries: GridService.boundaries(runs, from, to),
      programme: (instant: number) => {
        const resolved: Resolved = grid.enabled ? resolve(grid, runs, instant) : { changes: {}, sources: {} };
        const changes: Programme = {};
        const sources: Partial<Record<Field, string>> = {};
        for (const field of FIELDS) {
          if (resolved.changes[field] === undefined) continue;
          Object.assign(changes, { [field]: resolved.changes[field] });
          sources[field] = resolved.sources[field] as string;
        }
        return { changes, sources };
      },
    };
  }

  names(): [string, string][] {
    return [...this.grid.week, ...this.grid.events].map((entry) => [`grid:${entry.id}`, entry.name]);
  }

  rds(): GridRds {
    const { changes, sources } = this.at(this.clock.wall().getTime());
    const from = sources.rds_preset;
    const reason = from === "grid:default" ? "default" : this.grid.events.some((event) => `grid:${event.id}` === from) ? "date" : "week";
    return {
      ...(changes.rds_preset === undefined ? {} : { preset: { preset: changes.rds_preset, reason } }),
      ...(changes.rds_ps === undefined ? {} : { ps: changes.rds_ps }),
      ...(changes.rds_radiotext === undefined ? {} : { radiotext: changes.rds_radiotext }),
    };
  }

  /** null while the grid is off or sets no level anywhere: the level timetable is then on its own. */
  power(): GridPower | null {
    const { grid } = this;
    const sets = [grid.defaults, ...[...grid.week, ...grid.events].filter((entry) => entry.enabled).map((entry) => entry.changes)]
      .some((changes) => changes.level_db !== undefined);
    if (!grid.enabled || !sets) return null;
    return { level: this.at(this.clock.wall().getTime()).changes.level_db ?? null, ramp_seconds: grid.ramp_seconds };
  }

  view(presets: string[]) {
    const now = this.clock.wall().getTime();
    const zone = this.zone();
    const local = localText(zone, now);
    const used = [this.grid.defaults, ...[...this.grid.week, ...this.grid.events].map((entry) => entry.changes)]
      .flatMap((changes) => (changes.rds_preset === undefined ? [] : [changes.rds_preset]));
    return {
      revision: this.revision,
      grid: structuredClone(this.grid),
      time_zone: zone,
      now_utc: new Date(now).toISOString(),
      now_local: local,
      holiday: holidayOf(this.grid, local.slice(0, 10))?.name ?? null,
      in_force: this.at(now),
      /** Presets the grid names and RDS no longer has: those slots leave the RDS preset as it was. */
      missing_presets: [...new Set(used)].filter((name) => !presets.includes(name)),
      /** Nothing here is sent to an encoder or a transmitter. */
      simulated: true as const,
    };
  }

  /** The changes of the grid after `from`, up to `days` later. */
  preview(from: number, days: number) {
    const zone = this.zone();
    const to = from + days * DAY_MS;
    const runs = this.grid.enabled ? gridRuns(this.grid, zone, from, to) : [];
    const changes = [];
    let previous = JSON.stringify(this.grid.enabled ? resolve(this.grid, runs, from).changes : {});
    let truncated = false;
    for (const instant of GridService.boundaries(runs, from, to)) {
      const resolved = resolve(this.grid, runs, instant);
      const text = JSON.stringify(resolved.changes);
      if (text === previous) continue;
      previous = text;
      if (changes.length === PREVIEW_CHANGES_MAX) {
        truncated = true;
        break;
      }
      const local = localText(zone, instant);
      changes.push({ at_utc: new Date(instant).toISOString(), local, holiday: holidayOf(this.grid, local.slice(0, 10))?.name ?? null, ...resolved });
    }
    return { time_zone: zone, from_utc: new Date(from).toISOString(), days, changes, truncated, simulated: true as const };
  }
}
