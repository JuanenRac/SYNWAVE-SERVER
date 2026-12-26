// =============================================================================
// SYNWAVE - src/powerTimetable.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The output level by time of day: a weekly grid, dated exceptions, an override
// until a set time and a ramp between levels. It only ever lowers the level: the
// level in force is the least of the configured one, the licensed limit of the
// administrator and the scheduled one. It starts no emission, writes no setting
// and does nothing to a mute or a fault. Simulation: the level is that of the
// simulated output; no transmitter is commanded.
import { ApiError } from "./errors.ts";
import type { GridPower } from "./grid.ts";
import { localText } from "./programme/time.ts";
import type { Report } from "./rdsModes.ts";
import { activeAt, parseTimetable, type Active, type RdsTimetable } from "./rdsTimetable.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const LEVEL_MIN_DB = -60;
export const LEVEL_MAX_DB = 0;
export const RAMP_MAX_S = 600;

export interface LevelSlot {
  enabled: boolean;
  level_db: number;
  from: string;
  to: string;
  priority: number;
  days?: number[];
  date?: string;
}

export interface PowerTimetable {
  enabled: boolean;
  week: LevelSlot[];
  dates: LevelSlot[];
  /** Level of the hours no slot covers; null for the configured one. */
  default_level_db: number | null;
  override_level_db: number | null;
  /** "YYYY-MM-DDTHH:MM" of the station, or "" for no override. */
  override_until: string;
  ramp_seconds: number;
}

export const EMPTY_POWER: PowerTimetable = {
  enabled: false, week: [], dates: [], default_level_db: null, override_level_db: null, override_until: "", ramp_seconds: 0,
};

const isLevel = (value: unknown): value is number =>
  typeof value === "number" && value >= LEVEL_MIN_DB && value <= LEVEL_MAX_DB && Math.abs(value * 10 - Math.round(value * 10)) < 1e-6;
const LEVEL_TEXT = `from ${LEVEL_MIN_DB} to ${LEVEL_MAX_DB} dB in steps of 0.1`;

/** The same slots as the timetable of RDS, with the level written where that one names a preset. */
const asPresets = (table: PowerTimetable): RdsTimetable => {
  const slot = ({ level_db, ...rest }: LevelSlot) => ({ ...rest, preset: String(level_db) });
  const text = (level: number | null) => (level === null ? "" : String(level));
  return {
    week: table.week.map(slot) as RdsTimetable["week"], dates: table.dates.map(slot) as RdsTimetable["dates"],
    default_preset: text(table.default_level_db), override_preset: text(table.override_level_db), override_until: table.override_until, change_pi: false,
  };
};

export function parsePowerTimetable(value: unknown, limit: number | null): PowerTimetable {
  const problems: { field: string; problem: string }[] = [];
  const report: Report = (field, problem) => {
    if (problems.length < 20) problems.push({ field: field.replace("timetable.", ""), problem });
  };
  const fail = () => new ApiError("INVALID_SCHEMA", "The power timetable is not valid.", { problems });
  if (!isObject(value)) {
    report("timetable", "must be an object");
    throw fail();
  }
  const given: Record<string, unknown> = { ...EMPTY_POWER, ...value };
  for (const key of Object.keys(given)) if (!(key in EMPTY_POWER)) report(key.slice(0, 40), "is not a field of the power timetable");
  const level = (item: unknown, field: string, empty: boolean) => {
    if (empty && item === null) return;
    if (!isLevel(item)) report(field, `must be ${LEVEL_TEXT}`);
    else if (limit !== null && item > limit) report(field, `must not be above the licensed limit of ${limit} dB`);
  };
  const names: string[] = [];
  const slots = (key: "week" | "dates") => {
    const list = Array.isArray(given[key]) ? (given[key] as unknown[]) : null;
    if (list === null) report(key, "must be a list");
    return (list ?? []).map((item, index) => {
      if (!isObject(item) || "preset" in item) {
        report(`${key}[${index}]`, "is not a slot");
        return item;
      }
      const { level_db, ...rest } = item;
      level(level_db, `${key}[${index}].level_db`, false);
      names.push(String(level_db));
      return { ...rest, preset: String(level_db) };
    });
  };
  const week = slots("week");
  const dates = slots("dates");
  level(given.default_level_db, "default_level_db", true);
  level(given.override_level_db, "override_level_db", true);
  for (const item of [given.default_level_db, given.override_level_db]) if (item !== null) names.push(String(item));
  parseTimetable({
    week, dates, default_preset: given.default_level_db === null ? "" : String(given.default_level_db),
    override_preset: given.override_level_db === null ? "" : String(given.override_level_db), override_until: given.override_until, change_pi: false,
  }, names, report);
  if (typeof given.enabled !== "boolean") report("enabled", "must be true or false");
  if (!(Number.isInteger(given.ramp_seconds) && (given.ramp_seconds as number) >= 0 && (given.ramp_seconds as number) <= RAMP_MAX_S)) {
    report("ramp_seconds", `must be a whole number from 0 to ${RAMP_MAX_S}`);
  }
  if (problems.length > 0) throw fail();
  const table = structuredClone(given) as unknown as PowerTimetable;
  for (const slot of [...table.week, ...table.dates]) slot.enabled = slot.enabled !== false;
  return table;
}

export interface PowerClock {
  wall: () => Date;
  mono: () => number;
}

export interface PowerContext {
  time_zone: string;
  synchronised: boolean;
  /** The level setting of the channel: what the schedule never goes above. */
  configured_db: number;
  /** The RF is on. Unknown counts as off. */
  on_air: boolean;
}

interface Document {
  version: 1;
  revision: number;
  timetable: PowerTimetable;
  max_level_db: number | null;
}

function parseDocument(value: unknown): Document {
  if (!isObject(value) || value.version !== 1 || !Number.isInteger(value.revision)) throw new Error("the power timetable is not understood");
  const limit = value.max_level_db;
  if (limit !== null && !isLevel(limit)) throw new Error("the licensed limit is not understood");
  // A limit lowered after the timetable was written is applied when it runs, so it is not checked here.
  return { version: 1, revision: value.revision as number, timetable: parsePowerTimetable(value.timetable, null), max_level_db: limit as number | null };
}

export class PowerService {
  private readonly file: JsonFile | null;
  private document: Document = { version: 1, revision: 0, timetable: structuredClone(EMPTY_POWER), max_level_db: null };
  saveFailed = false;
  readonly loadFailed: boolean = false;
  /** The level of the schedule now, ramp included; null while it asks for nothing. */
  private scheduled: number | null = null;
  private wanted: number | null = null;
  private ramp: { from: number; started: number; ms: number } | null = null;
  private reason: Active["reason"] | "grid" | "off" | "clock" = "off";
  private readonly clock: PowerClock;
  private readonly context: () => PowerContext;
  private readonly changed: (from: number | null, to: number | null, reason: string) => void;

  private readonly grid: () => GridPower | null;

  constructor(clock: PowerClock, dataDir: string, context: () => PowerContext, changed: (from: number | null, to: number | null, reason: string) => void,
    grid: () => GridPower | null = () => null) {
    this.grid = grid;
    this.clock = clock;
    this.context = context;
    this.changed = changed;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "power.json");
    try {
      const saved = this.file?.read() ?? null;
      if (saved !== null) this.document = parseDocument(saved);
    } catch (error) {
      console.error("the saved power timetable cannot be used:", (error as Error).message);
      this.file?.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  private write(next: Document): void {
    try {
      this.file?.write(next);
      this.saveFailed = false;
    } catch (error) {
      console.error("the power timetable cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
    this.document = next;
  }

  private base(revision: unknown): void {
    if (revision !== this.document.revision) throw new ApiError("STALE_REVISION");
  }

  replace(revision: unknown, timetable: unknown) {
    this.base(revision);
    const parsed = parsePowerTimetable(timetable, this.document.max_level_db);
    this.write({ ...this.document, revision: this.document.revision + 1, timetable: parsed });
    this.tick();
    return this.view();
  }

  setLimit(revision: unknown, limit: unknown) {
    this.base(revision);
    if (limit !== null && !isLevel(limit)) throw new ApiError("INVALID_SCHEMA", `max_level_db is null or ${LEVEL_TEXT}.`);
    this.write({ ...this.document, revision: this.document.revision + 1, max_level_db: limit as number | null });
    this.tick();
    return this.view();
  }

  get limit(): number | null {
    return this.document.max_level_db;
  }

  /** The most the output may be now: the least of the limit and the schedule; null for no cap. */
  cap(): number | null {
    const caps = [this.document.max_level_db, this.scheduled].filter((item): item is number => item !== null);
    return caps.length === 0 ? null : Math.min(...caps);
  }

  tick(): void {
    const table = this.document.timetable;
    const context = this.context();
    const grid = this.grid();
    if (!table.enabled && grid === null) {
      this.follow(null, "off", context, 0);
      this.scheduled = this.wanted = this.ramp = null;
      return;
    }
    // Without a clock to trust, what is in force stays.
    if (!context.synchronised) {
      this.reason = "clock";
      return;
    }
    const active = table.enabled ? activeAt(asPresets(table), context.time_zone, this.clock.wall().getTime()) : null;
    // A level of the grid goes before the timetable, but not before a manual override of it.
    const level = active?.reason === "override" ? null : grid?.level ?? null;
    if (level !== null) this.follow(level, "grid", context, grid!.ramp_seconds);
    else {
      this.follow(active === null || active.preset === "" ? null : Number(active.preset), active?.reason ?? "default", context,
        table.enabled ? table.ramp_seconds : grid!.ramp_seconds);
    }
    if (this.ramp === null) {
      this.scheduled = this.wanted;
      return;
    }
    const done = (this.clock.mono() - this.ramp.started) / this.ramp.ms;
    const to = this.wanted ?? context.configured_db;
    if (done >= 1) {
      this.ramp = null;
      this.scheduled = this.wanted;
    } else this.scheduled = Math.round((this.ramp.from + (to - this.ramp.from) * done) * 10) / 10;
  }

  private follow(wanted: number | null, reason: PowerService["reason"], context: PowerContext, rampSeconds: number): void {
    this.reason = reason;
    if (wanted === this.wanted) return;
    const from = this.scheduled ?? context.configured_db;
    this.changed(this.wanted, wanted, reason);
    this.wanted = wanted;
    // Off air there is nothing to ramp.
    this.ramp = rampSeconds > 0 && context.on_air ? { from, started: this.clock.mono(), ms: rampSeconds * 1000 } : null;
  }

  view() {
    const context = this.context();
    const cap = this.cap();
    const level = cap === null ? context.configured_db : Math.min(cap, context.configured_db);
    return {
      revision: this.document.revision,
      timetable: structuredClone(this.document.timetable),
      max_level_db: this.document.max_level_db,
      configured_level_db: context.configured_db,
      level_db: level,
      target_level_db: this.wanted,
      reason: this.reason,
      ramping: this.ramp !== null,
      on_air: context.on_air,
      clock: { now: this.clock.wall().toISOString(), local: localText(context.time_zone, this.clock.wall().getTime()), time_zone: context.time_zone, synchronised: context.synchronised },
      /** No transmitter is commanded: the level is that of the simulated output. */
      simulated: true as const,
    };
  }
}
