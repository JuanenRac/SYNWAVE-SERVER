// =============================================================================
// SYNWAVE - src/history.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The history of the readings: one line for each interval, in one file for each
// UTC day of the data folder, kept for a number of days. Without a data folder
// only the latest lines are kept in memory. A figure that is not VALID is kept
// as null, so that an old one is never drawn as measured.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { QUANTITIES } from "./catalog.ts";
import { ApiError } from "./errors.ts";
import type { Reading } from "./plant.ts";
import type { Clock } from "./simulator.ts";

export const POINTS_MAX = 5000;
export const CSV_ROWS_MAX = 100_000;
const SPAN_MAX_MS = 31 * 86_400_000;
const MEMORY_LINES = 720;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
/** A full UTC time; anything else is refused. */
const UTC = /^20\d\d-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/;

/** `metric_id` or `metric_id#instance`. */
type Key = string;

interface Line {
  t: number;
  origin: string;
  values: ReadonlyMap<Key, number | null>;
}

const keyOf = (reading: Reading): Key => (reading.instance === undefined ? reading.metric_id : `${reading.metric_id}#${reading.instance}`);
const unitOf = (metric: string) => QUANTITIES.find((quantity) => quantity.id === metric)?.unit;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface Range {
  from: number;
  to: number;
}

/** The times of a query: `to` defaults to now and `from` to one hour before it. */
export function rangeOf(from: string | null, to: string | null, now: number): Range {
  const read = (text: string | null, fallback: number) => {
    if (text === null) return fallback;
    const time = UTC.test(text) ? Date.parse(text) : Number.NaN;
    if (!Number.isFinite(time)) throw new ApiError("INVALID_SCHEMA", "A time is UTC, such as 2030-01-31T08:00:00Z.");
    return time;
  };
  const end = read(to, now);
  const start = read(from, end - 3_600_000);
  if (start > end || end - start > SPAN_MAX_MS) throw new ApiError("INVALID_SCHEMA", "from is before to, and at most 31 days apart.");
  return { from: start, to: end };
}

export class History {
  private readonly clock: Clock;
  private readonly folder: string | null;
  private readonly intervalMs: number;
  private readonly memory: Line[] = [];
  private lastAt: number | null = null;
  /** The keys of the last header written; a change writes a new one. */
  private header = "";
  private day = "";
  /** Days of history kept; the settings may change it. */
  days: () => number;
  saveFailed = false;

  constructor(clock: Clock, dataDir: string, intervalMs: number, days: () => number) {
    this.clock = clock;
    this.intervalMs = intervalMs;
    this.days = days;
    this.folder = dataDir === "" ? null : join(dataDir, "history");
    if (this.folder !== null) mkdirSync(this.folder, { recursive: true, mode: 0o700 });
  }

  /** Keeps one line when the interval has passed since the last. A reading that is not newer than it is not kept. */
  record(readings: () => Reading[]): void {
    const now = this.clock.mono();
    if (this.lastAt !== null && now - this.lastAt < this.intervalMs) return;
    this.lastAt = now;
    const t = this.clock.wall().getTime();
    const list = readings();
    const values = new Map(list.map((reading) => [keyOf(reading), reading.quality === "VALID" ? reading.value : null]));
    const origin = String(list[0]?.origin ?? "SIMULATED");
    if (this.folder === null) {
      this.memory.push({ t, origin, values });
      if (this.memory.length > MEMORY_LINES) this.memory.shift();
      return;
    }
    try {
      const day = dayOf(t);
      const header = JSON.stringify({ k: [...values.keys()], o: origin });
      let text = "";
      if (day !== this.day || header !== this.header) text += `${header}\n`;
      text += `${JSON.stringify({ t, v: [...values.values()] })}\n`;
      // A line cut short by a power failure must not swallow the next one.
      appendFileSync(join(this.folder, `${day}.jsonl`), day !== this.day ? `\n${text}` : text, { mode: 0o600 });
      if (day !== this.day) this.prune(t);
      this.day = day;
      this.header = header;
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the history cannot be saved:", (error as Error).message);
      this.saveFailed = true;
      this.header = "";
    }
  }

  private prune(now: number): void {
    const oldest = dayOf(now - this.days() * 86_400_000);
    for (const name of readdirSync(this.folder as string)) {
      const day = DAY_FILE.exec(name)?.[1];
      if (day !== undefined && day < oldest) rmSync(join(this.folder as string, name), { force: true });
    }
  }

  /** The lines of a range, oldest first. A line that cannot be understood is passed over. */
  private *lines({ from, to }: Range): Generator<Line> {
    if (this.folder === null) {
      for (const line of this.memory) if (line.t >= from && line.t <= to) yield line;
      return;
    }
    const first = dayOf(from);
    const last = dayOf(to);
    const names = readdirSync(this.folder).filter((name) => {
      const day = DAY_FILE.exec(name)?.[1];
      return day !== undefined && day >= first && day <= last;
    }).sort();
    for (const name of names) {
      let keys: Key[] = [];
      let origin = "SIMULATED";
      for (const text of readFileSync(join(this.folder, name), "utf8").split("\n")) {
        if (text === "") continue;
        let entry: { k?: Key[]; o?: string; t?: number; v?: (number | null)[] };
        try {
          entry = JSON.parse(text) as typeof entry;
        } catch {
          continue;
        }
        if (Array.isArray(entry.k)) {
          keys = entry.k;
          origin = String(entry.o);
        } else if (typeof entry.t === "number" && Array.isArray(entry.v) && entry.v.length === keys.length && entry.t >= from && entry.t <= to) {
          const values = entry.v;
          yield { t: entry.t, origin, values: new Map(keys.map((key, index) => [key, values[index] ?? null])) };
        }
      }
    }
  }

  /** One quantity over a range; more lines than `limit` are gathered in equal spans of time. */
  series(metric: string, instance: string | null, range: Range, limit: number) {
    const unit = unitOf(metric);
    if (unit === undefined) throw new ApiError("NOT_FOUND", "There is no such quantity.");
    const key = instance === null ? metric : `${metric}#${instance}`;
    const found: { t: number; value: number | null }[] = [];
    let origin: string | null = null;
    for (const line of this.lines(range)) {
      if (!line.values.has(key)) continue;
      origin = line.origin;
      found.push({ t: line.t, value: line.values.get(key) ?? null });
    }
    const thinned = found.length > limit;
    const points: { t: string; value: number | null; min: number | null; max: number | null }[] = [];
    const size = thinned ? Math.ceil(found.length / limit) : 1;
    for (let index = 0; index < found.length; index += size) {
      const group = found.slice(index, index + size);
      const values = group.map((item) => item.value).filter((value): value is number => value !== null);
      const none = values.length === 0;
      points.push({
        t: new Date((group[0] as { t: number }).t).toISOString(),
        value: none ? null : values.reduce((total, value) => total + value, 0) / values.length,
        min: none ? null : Math.min(...values),
        max: none ? null : Math.max(...values),
      });
    }
    return {
      metric_id: metric, ...(instance === null ? {} : { instance }), unit, origin,
      from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString(), thinned, points,
    };
  }

  /** The range as CSV. `wanted`: keys (`metric_id` alone takes every instance); null takes all. */
  csv(wanted: string | null, range: Range) {
    const keys = wanted === null ? null : new Set(wanted.split(",").filter(Boolean));
    for (const key of keys ?? []) {
      if (unitOf(key.split("#")[0] as string) === undefined) throw new ApiError("NOT_FOUND", "There is no such quantity.");
    }
    const rows: string[] = [];
    let truncated = false;
    outer: for (const line of this.lines(range)) {
      const time = new Date(line.t).toISOString();
      for (const [key, value] of line.values) {
        const [metric, instance = ""] = key.split("#") as [string, string?];
        if (keys !== null && !keys.has(key) && !keys.has(metric)) continue;
        if (rows.length >= CSV_ROWS_MAX) {
          truncated = true;
          break outer;
        }
        rows.push(`${time},${metric},${instance},${value ?? ""},${unitOf(metric) ?? ""},${line.origin}`);
      }
    }
    return {
      filename: `synwave-history-${dayOf(range.from)}-${dayOf(range.to)}.csv`, format: "csv" as const, rows: rows.length, truncated,
      csv: ["timestamp_utc,metric_id,instance,value,unit,origin", ...rows, ""].join("\r\n"),
    };
  }
}
