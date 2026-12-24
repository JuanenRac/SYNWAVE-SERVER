// =============================================================================
// SYNWAVE - src/rdsTimetable.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Which saved preset the RDS takes at each time: a weekly grid, dated
// exceptions that go before it, an override until a set time and a default for
// the rest. Times are those of the station's time zone, summer time included.
import { localText } from "./programme/time.ts";
import type { Report } from "./rdsModes.ts";
import { isObject } from "./schema.ts";

export const SLOTS_MAX = 32;

export interface Slot {
  enabled?: boolean;
  preset: string;
  from: string;
  to: string;
  priority: number;
}
export type WeekSlot = Slot & { days: number[] };
export type DateSlot = Slot & { date: string };

export interface RdsTimetable {
  week: WeekSlot[];
  dates: DateSlot[];
  /** Preset of the hours no slot covers; "" for the settings themselves. */
  default_preset: string;
  override_preset: string;
  /** "YYYY-MM-DDTHH:MM" of the station, or "" for no override. */
  override_until: string;
  /** Lets a preset change the PI, which otherwise stays. */
  change_pi: boolean;
}

export const EMPTY_TIMETABLE: RdsTimetable = { week: [], dates: [], default_preset: "", override_preset: "", override_until: "", change_pi: false };

export interface Active {
  preset: string;
  reason: "override" | "date" | "week" | "default";
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MOMENT = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;

export function parseTimetable(value: unknown, presets: string[], report: Report): RdsTimetable {
  if (!isObject(value)) {
    report("timetable", "must be an object");
    return structuredClone(EMPTY_TIMETABLE);
  }
  const given: Record<string, unknown> = { ...EMPTY_TIMETABLE, ...value };
  for (const key of Object.keys(given)) if (!(key in EMPTY_TIMETABLE)) report(`timetable.${key.slice(0, 40)}`, "is not a field of the timetable");
  const known = (name: unknown, field: string, empty: boolean) => {
    if (!((empty && name === "") || (typeof name === "string" && presets.includes(name)))) report(field, "must name a saved preset");
  };
  const slots = <T extends Slot>(key: "week" | "dates", read: (item: Record<string, unknown>, name: string) => boolean): T[] => {
    const list = given[key];
    if (!Array.isArray(list) || list.length > SLOTS_MAX) {
      report(`timetable.${key}`, `must list at most ${SLOTS_MAX} slots`);
      return [];
    }
    const fields = ["enabled", "preset", "from", "to", "priority", key === "week" ? "days" : "date"];
    return list.flatMap((item: unknown, index) => {
      const name = `timetable.${key}[${index}]`;
      if (!isObject(item) || Object.keys(item).some((field) => !fields.includes(field))) {
        report(name, "is not a slot");
        return [];
      }
      if (item.enabled !== undefined && typeof item.enabled !== "boolean") report(`${name}.enabled`, "must be true or false");
      known(item.preset, `${name}.preset`, false);
      if (typeof item.from !== "string" || !CLOCK.test(item.from)) report(`${name}.from`, "must be a time such as 07:30");
      if (typeof item.to !== "string" || !CLOCK.test(item.to) || item.to === item.from) report(`${name}.to`, "must be a time other than the start");
      if (!(typeof item.priority === "number" && Number.isInteger(item.priority) && item.priority >= 0 && item.priority <= 9)) {
        report(`${name}.priority`, "must be a whole number from 0 to 9");
      }
      return read(item, name) ? [structuredClone(item) as unknown as T] : [];
    });
  };
  const week = slots<WeekSlot>("week", (item, name) => {
    const days = item.days;
    const valid = Array.isArray(days) && days.length > 0 && new Set(days).size === days.length &&
      days.every((day) => Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 7);
    if (!valid) report(`${name}.days`, "must list days from 1 (Monday) to 7 (Sunday) without repeats");
    return valid;
  });
  const dates = slots<DateSlot>("dates", (item, name) => {
    const valid = typeof item.date === "string" && DATE.test(item.date);
    if (!valid) report(`${name}.date`, "must be a date such as 2030-12-25");
    return valid;
  });
  known(given.default_preset, "timetable.default_preset", true);
  known(given.override_preset, "timetable.override_preset", true);
  const until = given.override_until;
  if (until !== "" && !(typeof until === "string" && MOMENT.test(until))) report("timetable.override_until", "must be empty or such as 2030-01-31T18:00");
  if (typeof given.change_pi !== "boolean") report("timetable.change_pi", "must be true or false");
  return {
    week, dates, default_preset: given.default_preset as string, override_preset: given.override_preset as string,
    override_until: until as string, change_pi: given.change_pi === true,
  };
}

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** The first of the highest priority that holds at this local time; an end before the start goes past midnight. */
function holding<T extends Slot>(slots: T[], on: (slot: T, date: string) => boolean, date: string, time: string): T | undefined {
  let found: T | undefined;
  for (const slot of slots) {
    if (slot.enabled === false || (found !== undefined && slot.priority <= found.priority)) continue;
    const overnight = slot.to < slot.from;
    const holds = overnight
      ? (on(slot, date) && time >= slot.from) || (on(slot, dayBefore(date)) && time < slot.to)
      : on(slot, date) && time >= slot.from && time < slot.to;
    if (holds) found = slot;
  }
  return found;
}

/** What the timetable asks for at an instant; "" as preset means the settings themselves. */
export function activeAt(table: RdsTimetable, timeZone: string, instant: number): Active {
  const local = localText(timeZone, instant);
  if (table.override_preset !== "" && local < table.override_until) return { preset: table.override_preset, reason: "override" };
  const date = local.slice(0, 10);
  const time = local.slice(11);
  const dated = holding(table.dates, (slot, day) => slot.date === day, date, time);
  if (dated !== undefined) return { preset: dated.preset, reason: "date" };
  const weekly = holding(table.week, (slot, day) => slot.days.includes(weekday(day)), date, time);
  if (weekly !== undefined) return { preset: weekly.preset, reason: "week" };
  return { preset: table.default_preset, reason: "default" };
}
