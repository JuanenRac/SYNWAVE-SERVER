// =============================================================================
// SYNWAVE - src/contract.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The rules of SYNWAVE-CORE in TypeScript. SYNWAVE-CORE is the reference: the lists of states, codes and permissions are
// its generated file shared.ts, copied as it is; tests/contract.test.ts compares them with schemas/conformance/model.json.

import {
  CANONICAL_STATES, COMMIT_GUARDS, CONFIG_TRANSITIONS, PROFILE_TRANSITIONS, RF_CONDITIONS, TRANSMITTER_TRANSITIONS, TX_CONDITIONS,
  type AbiError, type CanonicalState, type CommitGuard, type ConfigState, type Health, type ProfileState, type Quality,
  type RfCondition, type RuleResult, type TransmitterState, type TxCondition,
} from "./shared.ts";

export * from "./shared.ts";

export const UNCOMMITTED: ConfigState[] = ["CREATED", "STAGED", "VALIDATED", "PREPARED"];

export function canMoveConfig(current: ConfigState, next: ConfigState): boolean {
  return CONFIG_TRANSITIONS[current].includes(next);
}

/** True when a report has rules, none blocks and none is left without evaluation. */
export function passes(results: RuleResult[]): boolean {
  return results.length > 0 && !results.some((result) => result === "BLOCK" || result === "NOT_EVALUATED");
}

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

/** How many events were lost before this one; null when only a full snapshot can tell (first contact or reboot). */
export function eventsMissed(lastBoot: string | null, lastSequence: number | null, bootId: string, sequence: number): number | null {
  if (lastSequence === null || lastBoot !== bootId) return null;
  return Math.max(0, sequence - lastSequence - 1);
}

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
