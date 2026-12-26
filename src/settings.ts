// =============================================================================
// SYNWAVE - src/settings.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The check of a change of settings (schemas/catalog/settings.json), the same as
// in SYNWAVE-CORE: catalog/settings-cases.json holds cases every implementation
// reproduces. A change is checked as a whole: one wrong setting and nothing is
// applied. No setting turns RF on.
import { factoryValues, keysOf, QUANTITIES, SETTING_SPECS, settingsCatalog, type Quantity, type SettingSpec } from "./catalog.ts";
import type { Role } from "./contract.ts";
import { isObject } from "./schema.ts";
import type { Action, Permissions } from "./security.ts";
import type { Settings } from "./simulator.ts";
import { withOverrides } from "./watch.ts";

/** Most settings one change may carry. */
export const CHANGES_MAX = 64;

export interface SettingError {
  setting: string;
  code: "INVALID_SCHEMA" | "PERMISSION_DENIED" | "INVALID_STATE" | "RF_PLAN_CONFLICT" | "MODE_NOT_SUPPORTED";
  reason: string;
}

type Spec = Pick<SettingSpec, "type" | "min" | "max" | "step" | "values" | "max_length" | "permission" | "apply">;

const INDEX = new Map(SETTING_SPECS.flatMap((spec) => keysOf(spec).map((key) => [key, spec] as const)));
const ALARM = settingsCatalog.alarm_limits;
const FACTORY = factoryValues();

/** The quantity and field of an alarm limit key, `alarm.<quantity>.<field>`. */
function alarmKey(key: string): Quantity | null {
  const dot = key.lastIndexOf(".");
  if (!key.startsWith("alarm.") || !ALARM.fields.includes(key.slice(dot + 1))) return null;
  return QUANTITIES.find((quantity) => quantity.id === key.slice("alarm.".length, dot)) ?? null;
}

/** The rules of one key: an entry of the catalog, or those made up for an alarm limit. */
export function specOf(key: string): Spec | null {
  const found = INDEX.get(key);
  if (found !== undefined) return found;
  if (alarmKey(key) === null) return null;
  return { type: "number", permission: ALARM.permission, apply: ALARM.apply as Spec["apply"], min: null, max: null, step: null, values: null, max_length: null };
}

function valueProblem(spec: Spec, value: unknown): string | null {
  switch (spec.type) {
    case "boolean": return typeof value === "boolean" ? null : "not true or false";
    case "string":
      if (typeof value !== "string") return "not a text";
      return [...value].length <= (spec.max_length as number) ? null : `longer than ${spec.max_length}`;
    case "enum": return (spec.values as unknown[]).includes(value) ? null : "not one of the values";
    default: {
      if (typeof value !== "number" || !Number.isFinite(value)) return "not a number";
      if (spec.type === "integer" && !Number.isInteger(value)) return "not a whole number";
      if (spec.min !== null && value < spec.min) return `below ${spec.min}`;
      if (spec.max !== null && value > spec.max) return `above ${spec.max}`;
      if (spec.step) {
        const steps = (value - (spec.min ?? 0)) / spec.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) return `not a step of ${spec.step}`;
      }
      return null;
    }
  }
}

function formatProblem(key: string, value: string): string | null {
  if (key.endsWith(".rds_pi") && !/^[0-9A-Fa-f]{4}$/.test(value)) return "not four hexadecimal digits";
  if (key.endsWith(".rds_af_mhz") && value !== "") {
    for (const part of value.split(",")) {
      const number = part.trim() === "" ? Number.NaN : Number(part);
      if (Number.isNaN(number)) return "not a list of frequencies";
      if (!(number >= 87.6 && number <= 107.9)) return "an alternative frequency is between 87.6 and 107.9 MHz";
    }
  }
  return null;
}

/** Two channels in use may not have the same frequency or block. */
function planConflicts(values: Settings, changed: ReadonlySet<string>): [string, string][] {
  const found: [string, string][] = [];
  for (const [band, leaf] of [["fm", "frequency_hz"], ["dab", "block"]] as const) {
    const used = new Map<unknown, string>();
    for (let channel = 1; channel <= 8; channel += 1) {
      if (values[`${band}.${channel}.enabled`] !== true) continue;
      const key = `${band}.${channel}.${leaf}`;
      const value = values[key];
      const other = used.get(value);
      if (other !== undefined && (changed.has(key) || changed.has(other) || changed.has(`${band}.${channel}.enabled`))) {
        found.push([key, `the same as ${other}`]);
      }
      if (other === undefined) used.set(value, key);
    }
  }
  return found;
}

export interface Check {
  /** The configuration in force; what it lacks is the factory value. */
  current: Settings;
  roles: readonly Role[];
  /** True only when RF is confirmed off; null means unknown and blocks. */
  rfOff: boolean | null;
  permissions: Permissions;
}

/** Every reason to refuse the change; empty when it may be applied. */
export function checkChanges(changes: Record<string, unknown>, { current, roles, rfOff, permissions }: Check): SettingError[] {
  const found: SettingError[] = [];
  const refuse = (setting: string, code: SettingError["code"], reason: string) => found.push({ setting, code, reason });
  for (const [key, value] of Object.entries(changes)) {
    const spec = specOf(key);
    if (spec === null) {
      refuse(key, "INVALID_SCHEMA", "no such setting");
      continue;
    }
    if (!roles.some((role) => permissions[spec.permission as Action]?.includes(role))) {
      refuse(key, "PERMISSION_DENIED", `needs the permission ${spec.permission}`);
      continue;
    }
    const problem = valueProblem(spec, value) ?? (typeof value === "string" ? formatProblem(key, value) : null);
    if (problem !== null) refuse(key, "INVALID_SCHEMA", problem);
    else if (spec.apply === "rf_off" && rfOff !== true) refuse(key, "INVALID_STATE", "only with RF off");
  }
  const wrong = new Set(found.map((item) => item.setting));
  const values: Settings = { ...FACTORY, ...current };
  for (const [key, value] of Object.entries(changes)) if (!wrong.has(key)) values[key] = value as Settings[string];
  for (const key of Object.keys(changes)) {
    const quantity = wrong.has(key) ? null : alarmKey(key);
    if (quantity === null) continue;
    try {
      withOverrides(quantity, values);
    } catch (error) {
      refuse(key, "INVALID_SCHEMA", (error as Error).message);
    }
  }
  for (const [key, reason] of planConflicts(values, new Set(Object.keys(changes)))) refuse(key, "RF_PLAN_CONFLICT", reason);
  return found;
}

/** Settings read from a file or a backup: those of the catalog with a primitive value; null when it is not such a list. */
export function writtenSettings(value: unknown): Settings | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(([, item]) => typeof item === "boolean" || typeof item === "string" || (typeof item === "number" && Number.isFinite(item)))) return null;
  return Object.fromEntries(entries.filter(([key]) => specOf(key) !== null)) as Settings;
}
