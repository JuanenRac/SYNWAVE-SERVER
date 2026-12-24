// =============================================================================
// SYNWAVE - src/state.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What outlives a restart, and what a backup carries: the configuration in
// force, the alarms (latched faults included), the audit and the last request
// to mute. Events, open transactions and command results belong to one boot.
import { isObject } from "./schema.ts";
import { writtenSettings } from "./settings.ts";
import type { Settings } from "./simulator.ts";
import type { Alarm, AuditEntry, MuteStatus } from "./system.ts";

export const CEILING_MIN_DBM = -100;
export const CEILING_MAX_DBM = 40;

export interface LevelCeiling {
  level_dbm: number;
  set_by: string;
  set_at: string;
}

export interface SavedState {
  version: 1;
  generation: number;
  settings: Settings;
  alarms: Alarm[];
  audit: AuditEntry[];
  mute: { status: MuteStatus; requestedAt: string; deadline: string; mismatch: boolean } | null;
  /** When the time reference was lost; absent in a state saved before it was kept. */
  reference_lost_at?: string | null;
  /** The stored ceiling of the output level; absent or null: none was set. */
  level_ceiling?: LevelCeiling | null;
  /** The settings of the catalog that were written, and those before the last change. Absent in an older state. */
  values?: Settings;
  previous_values?: Settings | null;
}

const texts = (value: Record<string, unknown>, keys: string[]) => keys.every((key) => typeof value[key] === "string");

export function validSettings(value: unknown): value is Settings {
  return isObject(value) && Object.keys(value).length <= 64 && Object.entries(value).every(([key, item]) =>
    /^[a-z][a-z0-9_.]{0,63}$/.test(key) && (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item)) ||
      (typeof item === "string" && item.length <= 256)));
}

/** A saved state that is not understood is refused whole. */
export function parseState(value: unknown): SavedState {
  const bad = () => new Error("the saved state is not understood");
  if (!isObject(value) || value.version !== 1) throw bad();
  const { generation, settings, alarms, audit, mute } = value;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0 || !validSettings(settings)) throw bad();
  if (!Array.isArray(alarms) || !alarms.every((alarm) => isObject(alarm) &&
    texts(alarm, ["alarm_id", "code", "severity", "source", "started_at", "updated_at"]) &&
    typeof alarm.active === "boolean" && typeof alarm.latched === "boolean")) throw bad();
  if (!Array.isArray(audit) || !audit.every((entry) => isObject(entry) &&
    texts(entry, ["timestamp_utc", "actor", "role", "action", "target", "outcome"]))) throw bad();
  if (mute !== null && !(isObject(mute) && ["REQUESTED", "CONFIRMED", "UNCONFIRMED"].includes(mute.status as string) &&
    texts(mute, ["requestedAt", "deadline"]) && typeof mute.mismatch === "boolean")) throw bad();
  const lostAt = value.reference_lost_at ?? null;
  if (lostAt !== null && !(typeof lostAt === "string" && Number.isFinite(Date.parse(lostAt)))) throw bad();
  const ceiling = value.level_ceiling ?? null;
  if (ceiling !== null && !(isObject(ceiling) && texts(ceiling, ["set_by", "set_at"]) && typeof ceiling.level_dbm === "number" &&
    ceiling.level_dbm >= CEILING_MIN_DBM && ceiling.level_dbm <= CEILING_MAX_DBM)) throw bad();
  if (value.values !== undefined && writtenSettings(value.values) === null) throw bad();
  if (value.previous_values != null && writtenSettings(value.previous_values) === null) throw bad();
  return value as unknown as SavedState;
}
