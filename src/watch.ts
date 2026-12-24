// =============================================================================
// SYNWAVE - src/watch.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits of the quantities (schemas/catalog/quantities.json) and the way they
// are watched, the same as in SYNWAVE-CORE: catalog/alarm-cases.json holds cases
// every implementation reproduces. The limits are provisional monitoring
// defaults and protect nothing: the hardware protection is independent.
import { FAULT_SPECS, type Quantity } from "./catalog.ts";
import type { Severity } from "./contract.ts";

export const LEVELS = ["low_alarm", "low_warning", "high_warning", "high_alarm"] as const;
export type Level = (typeof LEVELS)[number];
const TUNABLE = ["hysteresis", "raise_delay_ms", "clear_delay_ms"] as const;

export type Watched = Pick<Quantity, "limits" | "hysteresis" | "raise_delay_ms" | "clear_delay_ms">;

/** The quantity with the limits, hysteresis or delays of this installation (`alarm.<quantity>.<field>`); throws when they make no sense. */
export function withOverrides(quantity: Quantity, values: Readonly<Record<string, unknown>>): Quantity {
  const prefix = `alarm.${quantity.id}.`;
  const out: Quantity = { ...quantity, limits: { ...quantity.limits } };
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if ((LEVELS as readonly string[]).includes(name)) {
      if (value !== null && !(typeof value === "number" && Number.isFinite(value))) throw new Error(`${name} is not a number`);
      out.limits[name as Level] = value as number | null;
    } else if ((TUNABLE as readonly string[]).includes(name)) {
      if (!(typeof value === "number" && Number.isFinite(value) && value >= 0)) throw new Error(`${name} is not zero or more`);
      out[name as (typeof TUNABLE)[number]] = value;
    } else throw new Error(`${name} cannot be changed`);
  }
  const ordered = LEVELS.map((level) => out.limits[level]).filter((limit): limit is number => limit !== null);
  if (ordered.some((limit, index) => index > 0 && limit < (ordered[index - 1] as number))) throw new Error("the limits are not in order");
  return out;
}

export function severityOf(quantity: Pick<Quantity, "alarm_severity">, level: Level): Severity {
  return level.endsWith("warning") ? "WARNING" : quantity.alarm_severity as Severity;
}

/** The fault of catalog/faults.json that a quantity past a warning or an alarm limit is; others have no entry there. */
const FAULT_OF: Record<string, { warning?: string; alarm?: string }> = {
  "pa.reflected_power": { alarm: "PA_REFLECTED_POWER_HIGH" },
  "pa.vswr": { alarm: "PA_VSWR_HIGH" },
  "pa.drain_current": { alarm: "PA_OVERCURRENT" },
  "pa.module_temperature": { warning: "PA_TEMPERATURE_HIGH", alarm: "PA_OVERTEMPERATURE" },
  "pa.heatsink_temperature": { warning: "PA_TEMPERATURE_HIGH", alarm: "PA_OVERTEMPERATURE" },
  "psu.dc_ok": { alarm: "PSU_OUTPUT_FAULT" },
  "psu.temperature": { alarm: "PSU_OVERTEMPERATURE" },
  "supply.input_voltage": { alarm: "SUPPLY_INPUT_OUT_OF_RANGE" },
  "supply.rail_voltage": { alarm: "SUPPLY_RAIL_OUT_OF_RANGE" },
  "fans.speed": { alarm: "FAN_FAILED" },
  "frequency.reference_locked": { warning: "REFERENCE_LOST" },
  "frequency.holdover_age": { alarm: "CLOCK_HOLDOVER_LIMIT" },
  "fm.audio_level_left": { warning: "AUDIO_SILENCE" },
  "fm.audio_level_right": { warning: "AUDIO_SILENCE" },
  "dab.lost_frames": { warning: "DAB_FRAMES_LOST" },
  "dab.edi_lost_packets": { warning: "EDI_PACKETS_LOST" },
  "system.storage_free": { warning: "STORAGE_LOW", alarm: "STORAGE_LOW" },
};

/** Code, severity and latching of the alarm of a level: those of the catalog of faults, or `LIMIT_<level>` with those of the quantity. */
export function alarmOf(quantity: Pick<Quantity, "id" | "group" | "alarm_severity">, level: Level) {
  const kind = level.endsWith("alarm") ? "alarm" : "warning";
  const equipment = quantity.group === "thermal" ? { warning: "EQUIPMENT_TEMPERATURE_HIGH", alarm: "EQUIPMENT_OVERTEMPERATURE" } : undefined;
  const fault = FAULT_SPECS.get((FAULT_OF[quantity.id] ?? equipment)?.[kind] ?? "");
  if (fault !== undefined) return { code: fault.code, severity: fault.severity as Severity, latched: fault.latched };
  const severity = severityOf(quantity, level);
  return { code: `LIMIT_${level.toUpperCase()}`, severity, latched: severity === "CRITICAL" };
}

const rank = (level: Level | null) => (level === null ? 0 : level.endsWith("alarm") ? 2 : 1);
const side = (level: Level) => level.slice(0, 3);

/**
 * Watches one quantity (one instance). Raising and clearing each wait for their delay; a reading that is not valid changes
 * nothing, so it never clears an alarm.
 */
export class LimitMonitor {
  quantity: Watched;
  level: Level | null;
  private readonly above = new Map<number, number>();
  private lowerSince: number | null = null;

  constructor(quantity: Watched, level: Level | null = null) {
    this.quantity = quantity;
    this.level = level;
  }

  private wanted(value: number): Level | null {
    let found: Level | null = null;
    for (const level of LEVELS) {
      const limit = this.quantity.limits[level];
      if (limit === null) continue;
      const held = this.level !== null && side(level) === side(this.level) && rank(level) <= rank(this.level);
      const margin = held ? this.quantity.hysteresis : 0;
      const breached = level.startsWith("low") ? value < limit + margin : value > limit - margin;
      if (breached && rank(level) > rank(found)) found = level;
    }
    return found;
  }

  /** The level that holds after this reading. */
  update(value: number | null, nowMs: number): Level | null {
    if (value === null) {
      this.above.clear();
      this.lowerSince = null;
      return this.level;
    }
    const wanted = this.wanted(value);
    for (const step of [1, 2]) {
      if (rank(wanted) >= step) {
        if (!this.above.has(step)) this.above.set(step, nowMs);
      } else this.above.delete(step);
    }
    const crossed = wanted !== null && this.level !== null && side(wanted) !== side(this.level);
    if (rank(wanted) > rank(this.level) || crossed) {
      this.lowerSince = null;
      const due = Math.max(0, ...[...this.above].filter(([, since]) => nowMs - since >= this.quantity.raise_delay_ms).map(([step]) => step));
      if (due > 0 && wanted !== null && (due > rank(this.level) || crossed)) {
        const name = due === 2 ? "alarm" : "warning";
        const level = LEVELS.find((item) => item.startsWith(side(wanted)) && item.endsWith(name)) as Level;
        this.level = this.quantity.limits[level] === null ? wanted : level;
      }
    } else if (wanted === this.level) {
      this.lowerSince = null;
    } else {
      this.lowerSince ??= nowMs;
      if (nowMs - this.lowerSince >= this.quantity.clear_delay_ms) {
        this.level = wanted;
        this.lowerSince = null;
      }
    }
    return this.level;
  }
}
