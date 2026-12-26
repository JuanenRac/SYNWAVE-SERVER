// =============================================================================
// SYNWAVE - src/muxStatus.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// One look at the multiplex as it runs on this computer: which stations have
// sound and how loud, how large the ETI and EDI files are and how fast they
// grow, and the processor and memory of the services. It only reads, and it says
// nothing about radio: what cannot be known is null.
import { statSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { basename, isAbsolute } from "node:path";
import { readDabChain, readDabReconfiguration, type ChainSubchannel } from "./dabChain.ts";
import { isObject } from "./schema.ts";
import { ServiceStats } from "./serviceStats.ts";
import { askStations } from "./stations.ts";
import type { System } from "./system.ts";

/** A station or a sub-channel: sound is true or false when it is measured, null when nobody says. */
export interface SoundLevel {
  sound: boolean | null;
  /** RMS of the left and the right channel in dBFS. */
  rms_dbfs: (number | null)[] | null;
}

export interface OutputFile {
  kind: "eti" | "edi";
  name: string;
  /** Null: the file is not there or cannot be read. */
  bytes: number | null;
  bytes_per_s: number | null;
  age_ms: number | null;
}

const RATE_MIN_MS = 1000;
const OUTPUTS_MAX = 16;
const decibels = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const word = (value: unknown, max = 64): string | null => (typeof value === "string" ? value.slice(0, max) : null);

export function stationSound(item: Record<string, unknown>): SoundLevel {
  const levels = isObject(item.levels) ? item.levels : null;
  const rms = levels === null ? null : [decibels(levels.rms_l), decibels(levels.rms_r)];
  if (levels !== null) return { sound: levels.silent !== true && item.on_air !== "silence", rms_dbfs: rms };
  // Without levels only silence and a station that is off are certain; an external encoder measures elsewhere.
  return { sound: item.on_air === "silence" || item.on_air === "off" ? false : null, rms_dbfs: null };
}

export function subchannelSound(item: ChainSubchannel): SoundLevel {
  const meter = item.audio?.level ?? null;
  if (meter !== null) return { sound: item.audio?.state === "ok" && !meter.silent, rms_dbfs: meter.rms_dbfs };
  if (item.level_left !== null || item.level_right !== null) {
    const dbfs = (sample: number | null) => (sample === null || sample === 0 ? null : Math.round(20 * Math.log10(sample / 32767) * 10) / 10);
    return { sound: (item.level_left ?? 0) > 0 || (item.level_right ?? 0) > 0, rms_dbfs: [dbfs(item.level_left), dbfs(item.level_right)] };
  }
  const quiet = item.source === "silence" || item.input_state === "silence" || item.input_state === "silent" || item.input_state === "disabled";
  return { sound: quiet ? false : null, rms_dbfs: null };
}

export class MuxStatus {
  private readonly system: System;
  private readonly services: ServiceStats;
  private readonly sizes = new Map<string, { at: number; bytes: number; rate: number | null }>();

  constructor(system: System) {
    this.system = system;
    this.services = new ServiceStats(system.config.serviceUnits, system.config.cgroupRoot, () => system.clock.mono());
  }

  private async stations() {
    const config = this.system.config.stations;
    const nothing = { enabled: config.url !== "", link: config.url === "" ? "off" : "unreachable", output: null, channel: null, chain_state: null, total: 0, with_sound: 0, list: [], files: [] as string[] };
    if (config.url === "") return nothing;
    let report: Record<string, unknown>;
    try {
      report = await askStations(config, "GET", "/status");
    } catch {
      return nothing;
    }
    const list = (Array.isArray(report.stations) ? report.stations.filter(isObject) : []).map((item) => ({
      id: typeof item.id === "number" ? item.id : null,
      name: word(item.name),
      enabled: item.enabled === true,
      on_air: word(item.on_air, 16),
      bitrate_kbps: decibels(item.bitrate_kbps),
      ...stationSound(item),
      alarms: (Array.isArray(item.alarms) ? item.alarms.filter(isObject) : []).map((alarm) => word(alarm.code, 32)).filter((code) => code !== null),
    }));
    const outputs = isObject(report.outputs) ? report.outputs : {};
    return {
      enabled: true, link: "ok", output: typeof report.output === "boolean" ? report.output : null, channel: word(report.channel, 8),
      chain_state: isObject(report.chain) ? word(report.chain.state, 16) : null,
      total: list.filter((item) => item.enabled).length, with_sound: list.filter((item) => item.enabled && item.sound === true).length, list,
      files: [outputs.eti_file, outputs.edi_file].filter((path): path is string => typeof path === "string"),
    };
  }

  private chains() {
    return this.system.config.dabChains.flatMap((config, index) => {
      if (config.file === "") return [];
      const chain = readDabChain(config, this.system.clock);
      const list = chain.subchannels.map((item) => ({ id: item.id, bitrate_kbps: item.bitrate_kbps, ...subchannelSound(item) }));
      return [{
        channel: index + 1, link: chain.link, state: chain.state, ensemble: chain.ensemble?.label ?? null, frames: chain.frames, alarms: chain.alarms, ...readDabReconfiguration(config, this.system.clock),
        total: list.length, with_sound: list.filter((item) => item.sound === true).length, list,
        edi_destinations: chain.destinations.filter((item) => item.enabled).map((item) => ({ id: item.id, kind: item.kind, packets: item.packets, connected: item.connected })),
      }];
    });
  }

  private file(path: string): OutputFile | null {
    const kind = /\.eti$/i.test(path) ? "eti" : /\.edi$/i.test(path) ? "edi" : null;
    // Only ETI and EDI files named by their whole path are looked at.
    if (kind === null || !isAbsolute(path)) return null;
    let bytes: number;
    let written: number;
    try {
      const found = statSync(path);
      if (!found.isFile()) throw new Error("not a file");
      bytes = found.size;
      written = found.mtimeMs;
    } catch {
      this.sizes.delete(path);
      return { kind, name: basename(path), bytes: null, bytes_per_s: null, age_ms: null };
    }
    const now = this.system.clock.mono();
    const before = this.sizes.get(path);
    let rate = before?.rate ?? null;
    // A file that shrank was started again: there is no rate until the next reading.
    if (before === undefined || bytes < before.bytes) this.sizes.set(path, { at: now, bytes, rate: (rate = null) });
    else if (now - before.at >= RATE_MIN_MS) this.sizes.set(path, { at: now, bytes, rate: (rate = Math.round(((bytes - before.bytes) * 1000) / (now - before.at))) });
    return { kind, name: basename(path), bytes, bytes_per_s: rate, age_ms: Math.max(0, Math.round(Date.now() - written)) };
  }

  async view() {
    const { files, ...stations } = await this.stations();
    const paths = [...new Set([...files, ...this.system.config.outputFiles])].slice(0, OUTPUTS_MAX);
    return {
      origin: "SIMULATED" as const,
      measured_at: this.system.clock.wall().toISOString(),
      stations,
      chains: this.chains(),
      outputs: paths.map((path) => this.file(path)).filter((item) => item !== null),
      services: this.services.read(),
      host: { cpus: cpus().length, load_1m: Math.round(loadavg()[0]! * 100) / 100, memory_free_bytes: freemem(), memory_total_bytes: totalmem() },
    };
  }
}
