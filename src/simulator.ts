// =============================================================================
// SYNWAVE - src/simulator.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A pretend subsystem, so that the server can be exercised without hardware.
// Its values are made up: nothing here says how a real exciter behaves.
import { factoryValues } from "./catalog.ts";
import { healthAt, muteConfirmation, type Health, type ReferenceSource } from "./contract.ts";
import { dabOf, fmOf, readingsOf, type PlantState, type Reading } from "./plant.ts";

export const FAULTS = [
  "link_lost", "sensor_fault", "critical_fault", "partial_commit", "readback_mismatch", "mute_lost", "mute_command_lost",
  "rf_permit_stuck", "armed", "incompatible_hardware",
  "unknown_hardware", "reference_lost", "local_only", "over_temperature", "fan_failure", "psu_failure", "high_vswr",
] as const;
export type Fault = (typeof FAULTS)[number];

export interface Clock {
  /** Milliseconds that only move forward, for ages. */
  mono(): number;
  /** The date and time, for timestamps. */
  wall(): Date;
}

export const systemClock: Clock = { mono: () => performance.now(), wall: () => new Date() };

export const SOURCE_ID = "simulator";

export type Settings = Record<string, string | number | boolean>;

export class Simulator {
  readonly faults = new Set<Fault>();
  private readonly clock: Clock;
  private readonly freshnessMs: number;
  private readonly samplePeriodMs: number;
  private sampledAt: number | null = null;
  private sampledWall: Date | null = null;
  private sequence = 0;
  private settings: Settings = {};
  /** The configuration the simulated readings follow: the factory values until something is written. */
  values: Settings = factoryValues();
  /** Whether a pretend carrier is shown (SYNWAVE_SIM_CARRIER); nothing is emitted. */
  private readonly carrier: boolean;
  /** Off while a request to mute is in force, so that the figures agree with the answer. */
  carrierAllowed: () => boolean = () => true;
  /** What another source says in place of some pretend readings (the supervisor). */
  overlay: (readings: Reading[]) => Reading[] = (readings) => readings;

  constructor(clock: Clock, freshnessMs: number, samplePeriodMs: number, carrier = false) {
    this.carrier = carrier;
    this.clock = clock;
    this.freshnessMs = freshnessMs;
    this.samplePeriodMs = samplePeriodMs;
  }

  /** Kept by the system; only reported here. */
  levelCeiling: number | null = null;
  /** The most the output level may be now, from the licensed limit and the timetable; null for no cap. */
  levelCap: number | null = null;

  /** Takes one reading; with the link lost the last one just gets older. */
  sample(): void {
    if (this.faults.has("link_lost")) return;
    this.sampledAt = this.clock.mono();
    this.sampledWall = this.clock.wall();
    this.sequence += 1;
  }

  /** How many readings have been taken; a later number is a newer reading. */
  readingNumber(): number {
    return this.sequence;
  }

  ageMs(): number | null {
    return this.sampledAt === null ? null : Math.max(0, Math.round(this.clock.mono() - this.sampledAt));
  }

  health(): Health {
    const reported: Health = this.faults.has("critical_fault") ? "CRITICAL" : this.faults.has("sensor_fault") ? "DEGRADED" : "ONLINE";
    return healthAt(this.ageMs(), this.freshnessMs, reported);
  }

  private plant(): PlantState {
    const age = this.ageMs();
    const carrier = this.carrier && this.carrierAllowed();
    return {
      sequence: this.sequence, timestamp: this.sampledWall?.toISOString() ?? null, ageMs: age, freshnessMs: this.freshnessMs,
      samplePeriodMs: this.samplePeriodMs, faults: this.faults, carrier, values: this.values, sourceId: SOURCE_ID, levelCeiling: this.levelCeiling, levelCap: this.levelCap,
    };
  }

  /** The readings of every quantity of the catalog, one document each. All say they are simulated. */
  telemetry(): Reading[] {
    return this.overlay(readingsOf(this.plant()));
  }

  fm(): Record<string, unknown>[] {
    return fmOf(this.plant());
  }

  dab(): Record<string, unknown>[] {
    return dabOf(this.plant());
  }

  /** A condition read from the subsystem now: null when the last reading is too old to trust. */
  private fresh(value: boolean | null): boolean | null {
    const age = this.ageMs();
    return age === null || age > this.freshnessMs ? null : value;
  }

  /** The three readings of a mute. The pretend subsystem rests muted; each fault turns one of them against it. */
  muteReadings() {
    return {
      command_mute: this.fresh(!this.faults.has("mute_command_lost")),
      rf_permit: this.fresh(this.faults.has("rf_permit_stuck")),
      rf_silent: this.fresh(!this.faults.has("mute_lost")),
    };
  }

  /** The time reference in use; the pretend subsystem has a GNSS one. null: the last reading is too old to trust. */
  referenceSource(): ReferenceSource | null {
    const age = this.ageMs();
    return age === null || age > this.freshnessMs ? null : this.faults.has("reference_lost") ? "NONE" : "GNSS";
  }

  /** The tuning of the oven oscillator of the pretend unit: the share of its range already used and how fast it drifts. */
  oscillator = { used_percent: 58, percent_per_day: 0.01 };

  /** null: the last reading is too old to trust. */
  ocxo(): { used_percent: number; percent_per_day: number } | null {
    const age = this.ageMs();
    return age === null || age > this.freshnessMs ? null : this.oscillator;
  }

  /** The local only lock as the unit reads it; null when it cannot be read. */
  localOnly(): boolean | null {
    return this.fresh(this.faults.has("local_only"));
  }

  /** The pretend readings need no order: they follow the request in the same reading. */
  orderMute(): void {}

  mark(): number {
    return this.sequence;
  }

  /** True only when the three readings agree on silence (see muteConfirmation). */
  muteConfirmed(): boolean | null {
    const { command_mute, rf_permit, rf_silent } = this.muteReadings();
    return muteConfirmation(command_mute, rf_permit, rf_silent);
  }

  disarmed(): boolean | null {
    return this.fresh(!this.faults.has("armed"));
  }

  hardwareCompatible(): boolean | null {
    return this.fresh(this.faults.has("unknown_hardware") ? null : !this.faults.has("incompatible_hardware"));
  }

  /** Applies a configuration; a partial commit leaves only part of it in place. */
  apply(settings: Settings): void {
    const entries = Object.entries(settings);
    this.settings = Object.fromEntries(this.faults.has("partial_commit") ? entries.slice(0, Math.floor(entries.length / 2)) : entries);
  }

  /** Puts back settings known to have been in force. Unlike a new change it is not cut short by a partial commit. */
  restore(settings: Settings): void {
    this.settings = { ...settings };
  }

  readback(): Settings | null {
    if (this.faults.has("link_lost")) return null;
    return this.faults.has("readback_mismatch") ? { ...this.settings, sim_unexpected: true } : { ...this.settings };
  }
}
