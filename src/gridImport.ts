// =============================================================================
// SYNWAVE - src/gridImport.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A grid made from the earlier timetables: the programme, the RDS presets, the
// timed RDS texts and the output level. It is only a proposal: nothing is read
// from disk, nothing is changed and the grid it gives is off.
import { EMPTY_GRID, type Grid, type GridChanges } from "./grid.ts";
import type { PowerTimetable } from "./powerTimetable.ts";
import { parseLocal } from "./programme/time.ts";
import type { Timetable } from "./programme/timetable.ts";
import type { RdsSettings } from "./rds.ts";

export interface LeftOut {
  from: "programme" | "rds_timetable" | "rds_schedule" | "power";
  what: string;
}

export interface Sources {
  programme: Timetable;
  override: boolean;
  rds: RdsSettings;
  power: PowerTimetable;
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function importGrid({ programme, override, rds, power }: Sources): { grid: Grid; left_out: LeftOut[] } {
  const grid: Grid = structuredClone(EMPTY_GRID);
  const left: LeftOut[] = [];
  const leave = (from: LeftOut["from"], what: string) => left.push({ from, what });

  Object.assign(grid.defaults, structuredClone(programme.defaults));
  programme.weekly.forEach((entry, index) => grid.week.push({
    id: `p${index}-${entry.id}`.slice(0, 64), name: entry.name, enabled: true, priority: 0,
    days: [...entry.days], start: entry.start, end: entry.end, changes: structuredClone(entry.changes),
  }));
  programme.events.forEach((entry, index) => grid.events.push({
    id: `pe${index}-${entry.id}`.slice(0, 64), name: entry.name, enabled: true, priority: 0,
    start: entry.start, end: entry.end, changes: structuredClone(entry.changes),
  }));
  if (override) leave("programme", "the manual override stays with the programme");

  /** A dated slot of the earlier timetables as an event; an end before the start is on the next day. */
  const dated = (from: LeftOut["from"], id: string, name: string, slot: { date?: string; from: string; to: string; priority: number }, enabled: boolean, changes: GridChanges) => {
    const date = slot.date as string;
    if (parseLocal(`${date}T${slot.from}`) === null) return leave(from, `${date} is not a date of the calendar`);
    grid.events.push({
      id, name, enabled, priority: slot.priority, start: `${date}T${slot.from}`, end: `${slot.to < slot.from ? nextDay(date) : date}T${slot.to}`, changes,
    });
  };

  const table = rds.timetable;
  const rdsOn = rds.switches.timetable;
  table.week.forEach((slot, index) => grid.week.push({
    id: `r${index}`, name: `RDS preset ${slot.preset}`, enabled: rdsOn && slot.enabled !== false, priority: slot.priority,
    days: [...slot.days], start: slot.from, end: slot.to, changes: { rds_preset: slot.preset },
  }));
  table.dates.forEach((slot, index) => dated("rds_timetable", `rd${index}`, `RDS preset ${slot.preset}`, slot, rdsOn && slot.enabled !== false, { rds_preset: slot.preset }));
  if (table.default_preset !== "") {
    if (rdsOn) grid.defaults.rds_preset = table.default_preset;
    else leave("rds_timetable", "the default preset of a timetable that is off");
  }
  if (table.override_preset !== "") leave("rds_timetable", "the manual override stays with the RDS timetable");

  // A preset in force brings its own timed messages in place of these, which a slot of the grid cannot tell apart.
  const presetsRun = rdsOn && (table.week.length > 0 || table.dates.length > 0 || table.default_preset !== "");
  if (presetsRun && rds.schedule.length > 0) leave("rds_schedule", "timed messages stay with the RDS settings, because the RDS timetable takes presets");
  (presetsRun ? [] : rds.schedule).forEach((item, index) => {
    // An empty radio text clears it; an empty name does not exist.
    if (item.target === "ps" && item.text === "") return leave("rds_schedule", `timed message ${index} has no name`);
    grid.week.push({
      id: `m${index}`, name: `RDS ${item.target === "ps" ? "name" : "text"} ${index + 1}`, enabled: rds.switches.schedule && item.enabled !== false,
      priority: item.priority, days: [...item.days], start: item.from, end: item.to,
      changes: item.target === "ps" ? { rds_ps: item.text } : { rds_radiotext: item.text },
    });
  });

  grid.ramp_seconds = power.ramp_seconds;
  power.week.forEach((slot, index) => grid.week.push({
    id: `l${index}`, name: `Level ${slot.level_db} dB`, enabled: power.enabled && slot.enabled, priority: slot.priority,
    days: [...(slot.days ?? ALL_DAYS)], start: slot.from, end: slot.to, changes: { level_db: slot.level_db },
  }));
  power.dates.forEach((slot, index) => dated("power", `ld${index}`, `Level ${slot.level_db} dB`, slot, power.enabled && slot.enabled, { level_db: slot.level_db }));
  if (power.default_level_db !== null) {
    if (power.enabled) grid.defaults.level_db = power.default_level_db;
    else leave("power", "the default level of a timetable that is off");
  }
  if (power.override_level_db !== null) leave("power", "the manual override stays with the level timetable");
  return { grid, left_out: left };
}
