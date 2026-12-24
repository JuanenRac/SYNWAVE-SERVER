// =============================================================================
// SYNWAVE - src/preflight.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The check before putting the unit to work: what holds, what blocks and what
// nobody can tell yet. It only reads; this server cannot arm, and says so.
import { passes } from "./contract.ts";
import type { RuleResult, TxCondition } from "./contract.ts";
import { TX_CONDITIONS } from "./shared.ts";
import type { BackupSchedule } from "./backupSchedule.ts";
import type { System } from "./system.ts";

interface Check {
  id: string;
  group: "transmitter" | "server";
  result: RuleResult;
}

/** The only condition of the transmitter that the simulator reports. */
const READ: readonly TxCondition[] = ["NO_LATCHED_FAULT"];

export function preflight(system: System, backups: BackupSchedule) {
  const view = system.transmitterView();
  const checks: Check[] = TX_CONDITIONS.map((condition) => ({
    id: condition, group: "transmitter",
    result: !view.blockers.includes(condition) ? "PASS" : READ.includes(condition) ? "BLOCK" : "NOT_EVALUATED",
  }));
  const add = (id: string, result: RuleResult) => checks.push({ id, group: "server", result });
  const active = [...system.alarms.values()].filter((alarm) => alarm.active);
  const backup = backups.view();
  add("TELEMETRY_FRESH", system.simulator.health() === "UNKNOWN" ? "BLOCK" : "PASS");
  add("NO_CRITICAL_ALARM", active.some((alarm) => alarm.severity === "CRITICAL") ? "BLOCK" : "PASS");
  add("NO_OTHER_ALARM", active.some((alarm) => alarm.severity !== "CRITICAL") ? "WARNING" : "PASS");
  add("STATE_SAVED", system.activeAlarm("STATE_NOT_SAVED") !== undefined || system.saveFailed ? "BLOCK" : "PASS");
  add("REFERENCE_PRESENT", system.referenceLostAt === null ? "PASS" : "WARNING");
  add("LOCAL_LOCK_OPEN", view.local_only.locked ? "BLOCK" : "PASS");
  const programs = system.inputs.view().programs;
  add("EMERGENCY_FILES", programs.length === 0 ? "NOT_APPLICABLE" : programs.every((program) => program.emergency_file) ? "PASS" : "WARNING");
  add("SCHEDULED_BACKUP", !backup.enabled ? "NOT_APPLICABLE" : backup.last_success !== null && backup.error === null ? "PASS" : "WARNING");
  return {
    checks,
    ready: passes(checks.map((check) => check.result).filter((result) => result !== "NOT_APPLICABLE")),
    // Passing every check would still not arm: there is no such order.
    can_arm: false,
    simulated: true,
  };
}
