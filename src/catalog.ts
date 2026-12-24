// =============================================================================
// SYNWAVE - src/catalog.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The catalogs of SYNWAVE-CORE (schemas/catalog): the quantities that are read
// and the settings that can be written. Copied by tools/sync_contracts.py.
import faults from "../schemas/catalog/faults.json" with { type: "json" };
import quantities from "../schemas/catalog/quantities.json" with { type: "json" };
import settings from "../schemas/catalog/settings.json" with { type: "json" };

export interface Quantity {
  id: string;
  group: string;
  unit: string;
  type: string;
  decimals?: number;
  range: { min: number; max: number } | null;
  instance: { dimension: string; max?: number; names?: string[] } | null;
  source: string;
  limits: Record<"low_alarm" | "low_warning" | "high_warning" | "high_alarm", number | null>;
  hysteresis: number;
  raise_delay_ms: number;
  clear_delay_ms: number;
  alarm_severity: string;
}

export interface SettingSpec {
  id: string;
  type: "boolean" | "integer" | "number" | "string" | "enum";
  min: number | null;
  max: number | null;
  step: number | null;
  values: (string | number)[] | null;
  max_length: number | null;
  default: boolean | number | string;
  permission: string;
  apply: "live" | "live_gap" | "rf_off";
  instance: { dimension: string; max: number } | null;
}

/** One entry of the numbered catalog of faults. */
export interface FaultSpec {
  number: number;
  code: string;
  severity: string;
  latched: boolean;
  /** Name in each of the eight languages. */
  names?: Record<string, string>;
}

export const FAULT_SPECS = new Map((faults.faults as unknown as FaultSpec[]).map((fault) => [fault.code, fault]));

export const quantityCatalog = quantities;
export const QUANTITIES = quantities.quantities as unknown as Quantity[];
export const settingsCatalog = settings;
export const SETTING_SPECS = settings.settings as unknown as SettingSpec[];

/** The keys of one entry of the settings catalog, one for each instance. */
export function keysOf(spec: SettingSpec): string[] {
  const { instance } = spec;
  if (instance === null) return [spec.id];
  return Array.from({ length: instance.max }, (_item, index) => spec.id.replace(`{${instance.dimension}}`, String(index + 1)));
}

/** The factory configuration: every setting of every channel. */
export function factoryValues(): Record<string, boolean | number | string> {
  return Object.fromEntries(SETTING_SPECS.flatMap((spec) => keysOf(spec).map((key) => [key, spec.default])));
}
