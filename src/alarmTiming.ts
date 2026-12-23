// =============================================================================
// SYNWAVE - src/alarmTiming.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// How long a cause has to last before its alarm is raised, and how long it has
// to be gone before the alarm is closed. Only the alarms that do not protect
// the RF can wait: a critical or a latched one is never in this list. No figure
// is kept in the repository; without a file nothing waits.

export const DELAYABLE_ALARMS = ["SIM_SENSOR_FAULT", "TELEMETRY_STALE", "STATE_NOT_SAVED", "NOTIFY_CHANNEL_FAILED"] as const;

export const DELAY_MAX_MS = 3_600_000;

export interface AlarmDelay {
  raise_ms: number;
  clear_ms: number;
}

export type AlarmDelays = Record<string, AlarmDelay>;

/** A file that is not understood is refused whole, so that nothing goes on with half of it. */
export function parseAlarmDelays(value: unknown): AlarmDelays {
  const bad = (what: string) => new Error(`the alarm delays file ${what}`);
  const object = (item: unknown): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item);
  if (!object(value)) throw bad("is not understood");
  const delays: AlarmDelays = {};
  for (const [code, entry] of Object.entries(value)) {
    if (!(DELAYABLE_ALARMS as readonly string[]).includes(code)) throw bad("names an alarm that cannot wait");
    if (!object(entry) || Object.keys(entry).some((key) => key !== "raise_ms" && key !== "clear_ms")) throw bad(`has a ${code} that is not understood`);
    const { raise_ms = 0, clear_ms = 0 } = entry;
    for (const figure of [raise_ms, clear_ms]) {
      if (typeof figure !== "number" || !Number.isInteger(figure) || figure < 0 || figure > DELAY_MAX_MS) {
        throw bad(`has a ${code} that is not valid: whole milliseconds from 0 to ${DELAY_MAX_MS}`);
      }
    }
    delays[code] = { raise_ms: raise_ms as number, clear_ms: clear_ms as number };
  }
  return delays;
}
