// =============================================================================
// SYNWAVE - src/report.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The figures of one month, made from what the server keeps: the history of the
// readings, the alarms and the audit. Where something is not kept any more the
// report says from when it has it, and it never fills a gap.
import { ApiError } from "./errors.ts";
import type { System } from "./system.ts";

const MONTH = /^(20\d\d)-(0[1-9]|1[0-2])$/;

const count = (items: string[]) => {
  const total: Record<string, number> = {};
  for (const item of items) total[item] = (total[item] ?? 0) + 1;
  return total;
};

export function monthlyReport(system: System, month: string | null) {
  const now = system.clock.wall();
  const wanted = month ?? now.toISOString().slice(0, 7);
  const found = MONTH.exec(wanted);
  if (found === null) throw new ApiError("INVALID_SCHEMA", "month is a UTC month such as 2030-01.");
  const from = Date.UTC(Number(found[1]), Number(found[2]) - 1, 1);
  const end = Date.UTC(Number(found[1]), Number(found[2]), 1);
  const interval = system.config.historyIntervalMs;
  let samples = 0;
  let onAir = 0;
  let first: number | null = null;
  let last: number | null = null;
  const gaps: number[] = [];
  let origin: string | null = null;
  for (const line of system.history.lines({ from, to: end - 1 })) {
    samples += 1;
    origin = line.origin;
    first ??= line.t;
    if (last !== null && line.t - last > 3 * interval) gaps.push(line.t - last);
    last = line.t;
    if ([...line.values].some(([key, value]) => key.split("#")[0] === "pa.forward_power" && value !== null && value > 0)) onAir += 1;
  }
  const inMonth = (time: string) => Date.parse(time) >= from && Date.parse(time) < end;
  const alarms = [...system.alarms.values()].filter((alarm) => inMonth(alarm.started_at));
  const hours = (lines: number) => Math.round((lines * interval) / 36_000) / 100;
  return {
    month: wanted,
    from: new Date(from).toISOString(),
    to: new Date(end).toISOString(),
    complete: end <= now.getTime(),
    simulated: true,
    readings: {
      origin,
      samples,
      first_at: first === null ? null : new Date(first).toISOString(),
      last_at: last === null ? null : new Date(last).toISOString(),
      recorded_hours: hours(samples),
      // Without a single reading nothing is known, which is not the same as no time on air.
      on_air_hours: samples === 0 ? null : hours(onAir),
      interruptions: samples === 0 ? null : gaps.length,
      interrupted_hours: samples === 0 ? null : Math.round(gaps.reduce((total, gap) => total + gap, 0) / 36_000) / 100,
    },
    alarms: {
      raised: alarms.length,
      by_severity: count(alarms.map((alarm) => alarm.severity)),
      by_code: count(alarms.map((alarm) => alarm.code)),
      unacknowledged: alarms.filter((alarm) => alarm.acknowledged_by === undefined).length,
    },
    audit: {
      // Only the latest entries are kept: what is older than this is not counted.
      since: system.audit[0]?.timestamp_utc ?? null,
      mute_requests: system.audit.filter((entry) => entry.action === "rf.inhibit" && inMonth(entry.timestamp_utc)).length,
    },
  };
}
