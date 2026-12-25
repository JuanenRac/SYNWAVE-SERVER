// =============================================================================
// SYNWAVE - src/levels.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The levels for level meters, gathered often enough to move smoothly: the
// streaming stations (measured audio, asked of their service), the sub-channels
// of the DAB chain and the pretend FM transmitter (marked as simulated). Nothing
// is kept to stand in for a source that stopped answering.
import { readDabChain } from "./dabChain.ts";
import { isObject } from "./schema.ts";
import { askStations } from "./stations.ts";
import type { System } from "./system.ts";

export const METER_KINDS = ["station", "chain", "fm_audio", "mpx"] as const;
export type MeterKind = (typeof METER_KINDS)[number];

export interface Meter {
  /** Stable: `station:3`, `chain:1:0`, `fm:1:audio`, `fm:1:mpx`. */
  id: string;
  kind: MeterKind;
  label: string | null;
  simulated: boolean;
  /** How often the source itself measures anew; a client smooths between these. */
  source_interval_ms: number;
  /** Left and right in dBFS; null without a measurement (and for `mpx`). */
  peak_dbfs?: (number | null)[] | null;
  rms_dbfs?: (number | null)[] | null;
  hold_dbfs?: (number | null)[] | null;
  clip?: boolean[] | null;
  silent?: boolean | null;
  /** `mpx` only. */
  deviation_peak_hz?: number;
  deviation_limit_hz?: number;
  power_dbr?: number;
}

export interface LevelFrame {
  seq: number;
  at: string;
  meters: Meter[];
}

/** The most frequent a source is asked, whatever the clients ask for. */
const STATION_MIN_MS = 30;
const STATION_STALE_MS = 1000;
const NAMES_MS = 5000;
const CHAIN_MS = 200;
const DEVIATION_LIMIT_HZ = 75_000;
/** The highest peak of the pretend audio, so that a meter keeps headroom. */
export const SIMULATED_PEAK_MAX_DBFS = -9;

const decibels = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const round = (value: number) => Math.round(value * 10) / 10;
/** A movement like that of programme audio, from the time alone: for the pretend transmitter only. */
const movement = (ms: number, seed: number) => {
  const t = ms / 1000 + seed * 1.7;
  return 3 * Math.sin(t * 7.1) * Math.sin(t * 1.9) + 2 * Math.sin(t * 13.3 + seed) + 1.5 * Math.sin(t * 2.6);
};

export class Levels {
  private readonly system: System;
  private seq = 0;
  private stations: { at: number; meters: Meter[] } | null = null;
  private stationsAsked = -Infinity;
  private asking = false;
  private names = new Map<number, string>();
  private namesAsked = -Infinity;
  private chain: { at: number; meters: Meter[] } | null = null;

  constructor(system: System) {
    this.system = system;
  }

  /** What is known now. It never waits: a source that is being asked shows its last answer, for a second at most. */
  frame(): LevelFrame {
    void this.ask();
    const now = this.system.clock.mono();
    const fresh = this.stations !== null && now - this.stations.at <= STATION_STALE_MS ? this.stations.meters : [];
    return { seq: ++this.seq, at: this.system.clock.wall().toISOString(), meters: [...fresh, ...this.chainMeters(now), ...this.fmMeters(now)] };
  }

  /** Asks the station service, one question at a time. Its switch for levels turns this off. */
  async ask(): Promise<void> {
    const config = this.system.config.stations;
    const now = this.system.clock.mono();
    if (config.url === "" || this.asking || now - this.stationsAsked < STATION_MIN_MS) return;
    if (!this.system.stationSwitches.view().levels) {
      this.stations = null;
      return;
    }
    this.asking = true;
    this.stationsAsked = now;
    try {
      if (now - this.namesAsked >= NAMES_MS) {
        this.namesAsked = now;
        const status = await askStations(config, "GET", "/status");
        this.names = new Map((Array.isArray(status.stations) ? status.stations.filter(isObject) : [])
          .map((item) => [item.id as number, String(item.name ?? "").slice(0, 64)]));
      }
      const report = await askStations(config, "GET", "/levels");
      const meters = (Array.isArray(report.stations) ? report.stations.filter(isObject) : []).map((item): Meter => {
        const levels = isObject(item.levels) ? item.levels : null;
        const pair = (name: string) => (levels === null ? null : [decibels(levels[`${name}_l`]), decibels(levels[`${name}_r`])]);
        return {
          id: `station:${String(item.id)}`, kind: "station", label: this.names.get(item.id as number) ?? null, simulated: false, source_interval_ms: 24,
          peak_dbfs: pair("peak"), rms_dbfs: pair("rms"), hold_dbfs: pair("hold"),
          clip: levels === null ? null : [levels.clip_l === true, levels.clip_r === true],
          silent: levels === null ? (item.on_air === "silence" ? true : null) : levels.silent === true,
        };
      });
      this.stations = { at: this.system.clock.mono(), meters };
    } catch {
      // What was last read goes stale by itself.
    } finally {
      this.asking = false;
    }
  }

  private chainMeters(now: number): Meter[] {
    if (this.chain !== null && now - this.chain.at < CHAIN_MS) return this.chain.meters;
    const meters = this.system.config.dabChains.flatMap((config, index) => {
      if (config.file === "") return [];
      return readDabChain(config, this.system.clock).subchannels.flatMap((item): Meter[] => {
        const level = item.audio?.level ?? null;
        if (level === null) return [];
        return [{
          id: `chain:${index + 1}:${item.id}`, kind: "chain", label: null, simulated: true, source_interval_ms: 500,
          peak_dbfs: level.peak_dbfs, rms_dbfs: level.rms_dbfs, hold_dbfs: level.hold_dbfs, clip: level.clip, silent: level.silent,
        }];
      });
    });
    this.chain = { at: now, meters };
    return meters;
  }

  private fmMeters(now: number): Meter[] {
    return this.system.simulator.fm().flatMap((item, index): Meter[] => {
      const input = isObject(item.input) ? item.input : null;
      const mpx = isObject(item.mpx) ? item.mpx : null;
      if (input === null || mpx === null) return [];
      const channel = typeof item.channel === "number" ? item.channel : index + 1;
      const label = typeof item.frequency_hz === "number" ? `FM ${(item.frequency_hz / 1e6).toFixed(1)} MHz` : `FM ${channel}`;
      const common = { label, simulated: true };
      const sides = [decibels(input.level_left_dbfs), decibels(input.level_right_dbfs)];
      const rms = sides.map((value, side) => (value === null ? null : round(value + 0.5 * movement(now, channel * 2 + side))));
      const peak = rms.map((value, side) => (value === null ? null :
        Math.min(SIMULATED_PEAK_MAX_DBFS, round(value + 4 + 0.3 * Math.abs(movement(now * 2.3, channel * 2 + side))))));
      return [
        {
          ...common, id: `fm:${channel}:audio`, kind: "fm_audio", source_interval_ms: 33,
          peak_dbfs: peak, rms_dbfs: rms, hold_dbfs: null, clip: peak.map((value) => value === null ? false : value >= 0), silent: input.silence === true,
        },
        {
          ...common, id: `fm:${channel}:mpx`, kind: "mpx", source_interval_ms: 33,
          deviation_peak_hz: Math.round(Number(mpx.deviation_peak_hz ?? 0) + 900 * movement(now, channel)),
          deviation_limit_hz: DEVIATION_LIMIT_HZ, power_dbr: round(Number(mpx.power_dbr ?? 0) + movement(now / 4, channel) / 20),
        },
      ];
    });
  }
}
