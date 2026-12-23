// =============================================================================
// SYNWAVE - src/simulator.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// A pretend subsystem, so that the server can be exercised without hardware.
// Its values are made up: nothing here says how a real exciter behaves.
import { healthAt, muteConfirmation, qualityAt, type Health, type Quality, type ReferenceSource } from "./contract.ts";

export const FAULTS = [
  "link_lost", "sensor_fault", "critical_fault", "partial_commit", "readback_mismatch", "mute_lost", "mute_command_lost",
  "rf_permit_stuck", "armed", "incompatible_hardware",
  "unknown_hardware", "reference_lost", "local_only",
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

const METRICS = [
  { id: "sim.exciter.temperature", unit: "degC", value: 41.5 },
  { id: "sim.supply.voltage", unit: "V", value: 12 },
  { id: "sim.fan.speed", unit: "rpm", value: 2400 },
];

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

  constructor(clock: Clock, freshnessMs: number, samplePeriodMs: number) {
    this.clock = clock;
    this.freshnessMs = freshnessMs;
    this.samplePeriodMs = samplePeriodMs;
  }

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

  telemetry(): Record<string, unknown>[] {
    const age = this.ageMs();
    return METRICS.map((metric, index) => {
      const reported: Quality = index === 0 && this.faults.has("sensor_fault") ? "SENSOR_FAULT" : "VALID";
      const quality = qualityAt(age, this.freshnessMs, reported);
      const reading: Record<string, unknown> = {
        schema_version: "0.1",
        metric_id: metric.id,
        source_id: SOURCE_ID,
        // A faulty or missing reading carries no value; a stale one keeps the last value, marked as stale.
        value: quality === "VALID" || quality === "STALE" ? metric.value : null,
        unit: metric.unit,
        quality,
        sample_period_ms: this.samplePeriodMs,
      };
      if (age !== null && this.sampledWall !== null) {
        reading.timestamp = this.sampledWall.toISOString();
        reading.sequence = this.sequence;
        reading.age_ms = age;
      }
      return reading;
    });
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

  /** The local only lock as the unit reads it; null when it cannot be read. */
  localOnly(): boolean | null {
    return this.fresh(this.faults.has("local_only"));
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
