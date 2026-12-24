// =============================================================================
// SYNWAVE - src/metrics.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The figures of the server in the text format of Prometheus. Only figures: no
// name of a user, no address and no secret.
import type { BackupSchedule } from "./backupSchedule.ts";
import { VERSION } from "./status.ts";
import type { System } from "./system.ts";

const label = (value: string) => value.replace(/[\\"\n]/g, "_");

export function metricsText(system: System, backups: BackupSchedule): string {
  const lines: string[] = [];
  const gauge = (name: string, help: string, samples: [Record<string, string>, number][]) => {
    if (samples.length === 0) return;
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, value] of samples) {
      const text = Object.entries(labels).map(([key, item]) => `${key}="${label(item)}"`).join(",");
      lines.push(`${name}${text === "" ? "" : `{${text}}`} ${value}`);
    }
  };
  const active = [...system.alarms.values()].filter((alarm) => alarm.active);
  gauge("synwave_info", "Version of the server; simulated says that no figure comes from hardware.", [[{ version: VERSION, simulated: "true" }, 1]]);
  gauge("synwave_health", "Health of the subsystem, one for the state in force.", [[{ state: system.simulator.health() }, 1]]);
  gauge("synwave_alarms_active", "Active alarms by severity.",
    (["WARNING", "ERROR", "CRITICAL"] as const).map((severity) => [{ severity }, active.filter((alarm) => alarm.severity === severity).length]));
  // A reading that is not VALID is left out, so that an old one is never drawn as measured.
  gauge("synwave_reading", "Readings in force.", system.simulator.telemetry().flatMap((reading): [Record<string, string>, number][] =>
    reading.quality !== "VALID" || typeof reading.value !== "number" ? [] : [[{
      metric: reading.metric_id, instance: String(reading.instance ?? ""), unit: String(reading.unit ?? ""), origin: String(reading.origin ?? "SIMULATED"),
    }, reading.value]]));
  gauge("synwave_config_generation", "Generation of the configuration in force.", [[{}, system.generation]]);
  gauge("synwave_state_save_failed", "1 when the disk does not take the state.", [[{}, system.saveFailed ? 1 : 0]]);
  const backup = backups.view();
  if (backup.enabled) {
    gauge("synwave_backup_failed", "1 when the last scheduled backup could not be made.", [[{}, backup.error === null ? 0 : 1]]);
    if (backup.last_success !== null) {
      gauge("synwave_backup_last_success_seconds", "Time of the newest scheduled backup.", [[{}, Date.parse(backup.last_success) / 1000]]);
    }
  }
  return `${lines.join("\n")}\n`;
}
