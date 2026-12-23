// =============================================================================
// SYNWAVE - src/contract.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The rules of SYNWAVE-CORE in TypeScript. SYNWAVE-CORE is the reference:
// tests/contract.test.ts compares these values with schemas/conformance/model.json.

export const QUALITIES = ["VALID", "STALE", "INVALID", "UNAVAILABLE", "SENSOR_FAULT", "OUT_OF_RANGE", "SATURATED"] as const;
export type Quality = (typeof QUALITIES)[number];

export const HEALTHS = ["UNKNOWN", "STARTING", "ONLINE", "DEGRADED", "WARNING", "ERROR", "CRITICAL", "MAINTENANCE", "OFFLINE"] as const;
export type Health = (typeof HEALTHS)[number];

export const ROLES = ["viewer", "operator", "engineer", "administrator", "service", "auditor"] as const;
export type Role = (typeof ROLES)[number];

export const SEVERITIES = ["INFO", "WARNING", "ERROR", "CRITICAL"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The codes of the hardware and software contract (ABI). The API has its own catalogue in errors.ts. */
export const ABI_ERRORS = [
  "BAD_VERSION", "BAD_LENGTH", "BAD_CRC", "BAD_SCHEMA", "OUT_OF_RANGE", "STALE_CONTEXT", "TXN_CONFLICT", "TXN_EXPIRED", "SUBSYSTEM_BUSY",
  "PREPARE_FAILED", "COMMIT_FAILED", "READBACK_MISMATCH", "CLOCK_UNLOCKED", "HW_PROFILE_MISMATCH", "INTERLOCK_ACTIVE", "FAULT_LATCHED",
  "PERMISSION_DENIED", "INTERNAL_ERROR",
] as const;
export type AbiError = (typeof ABI_ERRORS)[number];

export const CONFIG_STATES = [
  "CREATED", "STAGED", "VALIDATED", "PREPARED", "COMMITTED", "COMPLETE", "REJECTED", "ABORTED", "EXPIRED", "ROLLBACK_REQUIRED",
] as const;
export type ConfigState = (typeof CONFIG_STATES)[number];

const ENDED_BEFORE_COMMIT: ConfigState[] = ["REJECTED", "ABORTED", "EXPIRED"];

export const CONFIG_TRANSITIONS: Partial<Record<ConfigState, ConfigState[]>> = {
  CREATED: ["STAGED", ...ENDED_BEFORE_COMMIT],
  STAGED: ["VALIDATED", ...ENDED_BEFORE_COMMIT],
  VALIDATED: ["PREPARED", ...ENDED_BEFORE_COMMIT],
  // A commit that applied only part of the change cannot just be rejected.
  PREPARED: ["COMMITTED", "ROLLBACK_REQUIRED", ...ENDED_BEFORE_COMMIT],
  COMMITTED: ["COMPLETE", "ROLLBACK_REQUIRED"],
};

export const UNCOMMITTED: ConfigState[] = ["CREATED", "STAGED", "VALIDATED", "PREPARED"];

export function canMoveConfig(current: ConfigState, next: ConfigState): boolean {
  return CONFIG_TRANSITIONS[current]?.includes(next) ?? false;
}

export const TRANSMITTER_STATES = [
  "STOPPED", "VALIDATING", "PREPARING", "READY_MUTED", "TX_ACTIVE", "STOPPING", "FAULT_MUTED", "RECOVERY_REQUIRED",
] as const;
export type TransmitterState = (typeof TRANSMITTER_STATES)[number];

export const TRANSMITTER_TRANSITIONS: Record<TransmitterState, TransmitterState[]> = {
  STOPPED: ["VALIDATING", "FAULT_MUTED"],
  VALIDATING: ["PREPARING", "STOPPED", "FAULT_MUTED"],
  PREPARING: ["READY_MUTED", "STOPPED", "FAULT_MUTED"],
  READY_MUTED: ["TX_ACTIVE", "STOPPING", "STOPPED", "FAULT_MUTED"],
  TX_ACTIVE: ["STOPPING", "FAULT_MUTED"],
  STOPPING: ["STOPPED", "FAULT_MUTED"],
  FAULT_MUTED: ["RECOVERY_REQUIRED"],
  RECOVERY_REQUIRED: ["VALIDATING", "STOPPED", "FAULT_MUTED"],
};

export const PROFILE_STATES = ["DRAFT", "VALIDATING", "VALIDATED", "REJECTED", "SUPERSEDED", "ARCHIVED"] as const;
export type ProfileState = (typeof PROFILE_STATES)[number];

export const PROFILE_TRANSITIONS: Record<ProfileState, ProfileState[]> = {
  DRAFT: ["VALIDATING", "ARCHIVED"],
  VALIDATING: ["VALIDATED", "REJECTED"],
  VALIDATED: ["VALIDATING", "SUPERSEDED", "ARCHIVED"],
  REJECTED: ["SUPERSEDED", "ARCHIVED"],
  SUPERSEDED: ["ARCHIVED"],
  ARCHIVED: [],
};

export const RULE_RESULTS = ["PASS", "WARNING", "BLOCK", "NOT_APPLICABLE", "NOT_EVALUATED"] as const;
export type RuleResult = (typeof RULE_RESULTS)[number];

/** True when a report has rules, none blocks and none is left without evaluation. */
export function passes(results: RuleResult[]): boolean {
  return results.length > 0 && !results.some((result) => result === "BLOCK" || result === "NOT_EVALUATED");
}

export const RF_CONDITIONS = ["MUTED", "ACTIVE", "FAULT-MUTED", "UNKNOWN"] as const;
export type RfCondition = (typeof RF_CONDITIONS)[number];

/** What to show, from the state and the physical mute feedback; a missing or contradicting reading is unknown. */
export function rfCondition(state: TransmitterState | null, muteFeedback: boolean | null): RfCondition {
  if (state === null || muteFeedback === null) return "UNKNOWN";
  if (!muteFeedback) return state === "TX_ACTIVE" ? "ACTIVE" : "UNKNOWN";
  if (state === "TX_ACTIVE") return "UNKNOWN";
  return state === "FAULT_MUTED" ? "FAULT-MUTED" : "MUTED";
}

/**
 * Whether a mute is confirmed by its three readings: the mute command held by the FPGA, the permit feedback of the inhibit
 * circuit (true while it still permits RF) and the RF detector after the switch (true when it measures silence). True only
 * when the three agree; false when a reading that exists contradicts the mute; null when one is missing and none does.
 */
export function muteConfirmation(commandMute: boolean | null, rfPermit: boolean | null, rfSilent: boolean | null): boolean | null {
  const readings = [commandMute, rfPermit === null ? null : !rfPermit, rfSilent];
  if (readings.includes(false)) return false;
  return readings.every((reading) => reading === true) ? true : null;
}

export const TX_CONDITIONS = [
  "TX_REQUEST", "SYSTEM_READY", "CONFIG_VALID", "SIGNAL_READY", "FPGA_READY", "DAC_READY", "CLOCKS_VALID", "REFERENCE_OK", "PA_READY", "COOLING_OK", "RF_PATH_VALID",
  "WATCHDOG_OK", "INTERLOCK_OK", "NO_LATCHED_FAULT",
] as const;
export type TxCondition = (typeof TX_CONDITIONS)[number];

export interface Signal {
  value: boolean | null;
  ageMs: number | null;
  limitMs: number;
}

function holds(signal: Signal | undefined): boolean {
  return signal !== undefined && signal.value === true && signal.ageMs !== null && signal.ageMs >= 0 && signal.ageMs <= signal.limitMs;
}

/**
 * The conditions that are false, stale or missing. Only an empty result permits, as far as software can tell. While emitting,
 * SIGNAL_READY is not asked for: it counts to arm and to start and does not cut an emission.
 */
export function txBlockers(signals: Partial<Record<TxCondition, Signal>>, emitting = false): TxCondition[] {
  return TX_CONDITIONS.filter((condition) => !(emitting && condition === "SIGNAL_READY") && !holds(signals[condition]));
}

/** The quality of a reading now: missing is unavailable, older than the limit is stale, never assumed good. */
export function qualityAt(ageMs: number | null, limitMs: number, reported: Quality = "VALID"): Quality {
  if (ageMs === null || ageMs < 0) return "UNAVAILABLE";
  return reported === "VALID" && ageMs > limitMs ? "STALE" : reported;
}

/** The state of a subsystem now: without fresh telemetry it is unknown, whatever it said last. */
export function healthAt(ageMs: number | null, limitMs: number, reported: Health): Health {
  return ageMs === null || ageMs < 0 || ageMs > limitMs ? "UNKNOWN" : reported;
}

export const COMMIT_GUARDS = [
  "VALIDATED_AND_PREPARED", "NOT_EXPIRED", "SAME_BOOT", "BASE_GENERATION", "TARGET_GENERATION", "SAME_DIGEST", "MUTE_CONFIRMED", "DISARMED",
  "HARDWARE_COMPATIBLE", "NO_LATCHED_FAULT",
] as const;
export type CommitGuard = (typeof COMMIT_GUARDS)[number];

export interface Transaction {
  txn_id: string;
  boot_id: string;
  base_generation: number;
  target_generation: number;
  payload_digest: string;
  state: ConfigState;
  deadline?: string;
  error_code?: AbiError | null;
}

export interface CommitContext {
  bootId: string;
  activeGeneration: number;
  stagedDigest: string | null;
  expired: boolean | null;
  muteConfirmed: boolean | null;
  disarmed: boolean | null;
  hardwareCompatible: boolean | null;
  latchedFault: boolean | null;
}

/** The guards that do not hold; an empty result allows the commit. null means unknown or stale and always blocks. */
export function commitBlockers(txn: Transaction, context: CommitContext): CommitGuard[] {
  const held: Record<CommitGuard, boolean> = {
    VALIDATED_AND_PREPARED: txn.state === "PREPARED",
    NOT_EXPIRED: context.expired === false,
    SAME_BOOT: txn.boot_id === context.bootId,
    BASE_GENERATION: txn.base_generation === context.activeGeneration,
    TARGET_GENERATION: txn.target_generation === txn.base_generation + 1,
    SAME_DIGEST: context.stagedDigest === txn.payload_digest,
    MUTE_CONFIRMED: context.muteConfirmed === true,
    DISARMED: context.disarmed === true,
    HARDWARE_COMPATIBLE: context.hardwareCompatible === true,
    NO_LATCHED_FAULT: context.latchedFault === false,
  };
  return COMMIT_GUARDS.filter((guard) => !held[guard]);
}

export const REFERENCE_SOURCES = ["GNSS", "EXTERNAL_10MHZ", "EXTERNAL_1PPS", "NONE"] as const;
export type ReferenceSource = (typeof REFERENCE_SOURCES)[number];

export const STOP_CAUSES = ["REFERENCE_REQUIRED", "HOLDOVER_LIMIT", "STANDBY_TAKEOVER", "STANDBY_RETURN"] as const;
export type StopCause = (typeof STOP_CAUSES)[number];

export const REFUSALS = [
  "NOT_ENABLED", "LOCAL_ONLY", "UPDATED", "LATCHED_FAULT", "REFERENCE", "TOO_OFTEN", "PEER_PRESENT", "STALE_COPY", "NOT_STABLE",
] as const;
export type Refusal = (typeof REFUSALS)[number];

/** How many events were lost before this one; null when only a full snapshot can tell (first contact or reboot). */
export function eventsMissed(lastBoot: string | null, lastSequence: number | null, bootId: string, sequence: number): number | null {
  if (lastSequence === null || lastBoot !== bootId) return null;
  return Math.max(0, sequence - lastSequence - 1);
}

/** The canonical states of SYNWAVE-CORE (canonical.py); tests/transmitter-state.test.ts compares them with its cases. */
export const CANONICAL_STATES = [
  "BOOT_SAFE", "DISCOVERY", "SELF_TEST", "DISARMED_READY", "CONFIG_STAGING", "CONFIG_VALIDATING", "CONFIG_PREPARING", "CONFIG_COMMITTING",
  "ARM_PENDING", "ARMED_MUTED", "TX_ACTIVE", "FAULT_LATCHED", "RECOVERY_CHECK",
] as const;
export type CanonicalState = (typeof CANONICAL_STATES)[number];

/**
 * The canonical reading of an operating state. A unit that reads as armed is never shown as disarmed, and without a fresh
 * reading a stopped one is only being looked for.
 */
export function canonicalState(state: TransmitterState, disarmed: boolean | null): CanonicalState {
  switch (state) {
    case "FAULT_MUTED": return "FAULT_LATCHED";
    case "RECOVERY_REQUIRED": return "RECOVERY_CHECK";
    case "TX_ACTIVE":
    case "STOPPING": return "TX_ACTIVE";
    case "VALIDATING": return "CONFIG_VALIDATING";
    case "PREPARING": return "CONFIG_PREPARING";
    default: return disarmed === true ? "DISARMED_READY" : disarmed === false ? "ARMED_MUTED" : "DISCOVERY";
  }
}
