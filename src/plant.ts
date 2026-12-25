// =============================================================================
// SYNWAVE - src/plant.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The pretend equipment behind the readings: one amplifier module, one power
// supply, two fans, one FM channel and one DAB channel. Every figure is made up
// and every document says origin SIMULATED. A figure that is not known is null,
// never 0. A real source of readings replaces this file.
import { QUANTITIES, type Quantity } from "./catalog.ts";
import { qualityAt, type Quality } from "./contract.ts";

export interface PlantState {
  /** Number of the reading; the figures move with it, the same one giving the same figures. */
  sequence: number;
  timestamp: string | null;
  ageMs: number | null;
  freshnessMs: number;
  samplePeriodMs: number;
  faults: ReadonlySet<string>;
  /** A pretend carrier; nothing is emitted. */
  carrier: boolean;
  values: Record<string, boolean | number | string>;
  sourceId: string;
  /** The stored ceiling of the output level in dBm; null: none was set. */
  levelCeiling: number | null;
  levelCap?: number | null;
}

export type Reading = Record<string, unknown> & { metric_id: string; instance?: string; value: number | null; quality: Quality };

/** Fixed Band III blocks in kHz. */
const BLOCKS_KHZ: Record<string, number> = {
  "5A": 174928, "5B": 176640, "5C": 178352, "5D": 180064, "6A": 181936, "6B": 183648, "6C": 185360, "6D": 187072,
  "7A": 188928, "7B": 190640, "7C": 192352, "7D": 194064, "8A": 195936, "8B": 197648, "8C": 199360, "8D": 201072,
  "9A": 202928, "9B": 204640, "9C": 206352, "9D": 208064, "10A": 209936, "10B": 211648, "10C": 213360, "10D": 215072,
  "11A": 216928, "11B": 218640, "11C": 220352, "11D": 222064, "12A": 223936, "12B": 225648, "12C": 227360,
  "12D": 229072, "13A": 230784, "13B": 232496, "13C": 234208, "13D": 235776, "13E": 237488, "13F": 239200,
};

/** A small movement around a figure, the same for the same reading number. */
const wobble = (state: PlantState, amplitude: number, seed: number) => amplitude * Math.sin(state.sequence * 0.7 + seed);
const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals;

const RAILS: Record<string, [volts: number, amps: number]> = {
  compute: [5, 2.1], fpga: [12, 0.8], general: [3.3, 1.2], dac_module: [12, 0.3], safety: [5, 0.1],
};

/** The figure of one quantity of one instance; null when there is none to give. */
function figure(state: PlantState, id: string, instance: string): number | null {
  const { faults, carrier, values } = state;
  const psuOk = !faults.has("psu_failure");
  const forward = carrier && psuOk ? 300 + wobble(state, 2, 1) : 0;
  const reflected = forward === 0 ? 0 : faults.has("high_vswr") ? 90 + wobble(state, 1, 2) : 3 + wobble(state, 0.2, 2);
  const drainVoltage = psuOk ? 48 + wobble(state, 0.05, 3) : 0;
  const drainCurrent = !psuOk ? 0 : carrier ? 9 + wobble(state, 0.1, 4) : 0.2;
  const hot = faults.has("over_temperature");
  const running = instance === "1" && faults.has("fan_failure") ? 0 : 1;
  const referenceLost = faults.has("reference_lost");
  const supplyPower = 24 * 1.6;
  const psuPower = drainVoltage * drainCurrent;
  // The figures of a channel follow its own settings; the instance of the other quantities names no channel.
  const channel = /^[1-8]$/.test(instance) ? instance : "1";
  const fmFrequency = Number(values[`fm.${channel}.frequency_hz`]);
  switch (id) {
    case "pa.forward_power": return forward;
    case "pa.reflected_power": return reflected;
    case "pa.vswr": {
      if (forward <= 0) return null;
      const gamma = Math.sqrt(reflected / forward);
      return (1 + gamma) / (1 - gamma);
    }
    case "pa.drain_voltage": return drainVoltage;
    case "pa.drain_current": return drainCurrent;
    case "pa.dc_power": return psuPower;
    case "pa.efficiency": return forward > 0 ? (forward / psuPower) * 100 : null;
    case "pa.input_level": return carrier ? 0 + wobble(state, 0.1, 5) : null;
    case "pa.module_temperature": return (hot ? 92 : 38) + wobble(state, 0.4, 6);
    case "pa.heatsink_temperature": return (hot ? 83 : 35) + wobble(state, 0.3, 7);
    case "psu.input_voltage": return 230 + wobble(state, 1, 8);
    case "psu.output_voltage": return drainVoltage;
    case "psu.output_current": return drainCurrent;
    case "psu.output_power": return psuPower;
    case "psu.temperature": return 34 + wobble(state, 0.3, 9);
    case "psu.dc_ok": return psuOk ? 1 : 0;
    case "supply.input_voltage": return 24 + wobble(state, 0.05, 10);
    case "supply.input_current": return 1.6 + wobble(state, 0.02, 11);
    case "supply.input_power": return supplyPower;
    case "supply.total_power": return supplyPower + psuPower / 0.92;
    case "supply.energy": return ((supplyPower + psuPower / 0.92) * state.sequence * state.samplePeriodMs) / 3.6e9;
    // Nothing sheds loads here: none is switched off.
    case "supply.load_shed": return 0;
    case "supply.rail_voltage": return RAILS[instance]?.[0] ?? null;
    case "supply.rail_current": return RAILS[instance]?.[1] ?? null;
    case "supply.rail_power": return RAILS[instance] === undefined ? null : RAILS[instance][0] * RAILS[instance][1];
    case "thermal.board_temperature": return 36 + wobble(state, 0.3, 12);
    case "thermal.compute_temperature": return 52 + wobble(state, 0.8, 13);
    case "thermal.fpga_temperature": return 55 + wobble(state, 0.5, 14);
    case "thermal.dac_temperature": return 38 + wobble(state, 0.3, 15);
    case "thermal.clock_temperature": return 37 + wobble(state, 0.1, 16);
    case "thermal.heatsink_base_temperature": return (hot ? 76 : 32) + wobble(state, 0.2, 29);
    case "thermal.inlet_temperature": return 24 + wobble(state, 0.2, 17);
    case "thermal.outlet_temperature": return 31 + wobble(state, 0.3, 18);
    case "fans.speed": return running * (2400 + wobble(state, 30, 19));
    case "fans.command": return 45;
    case "fans.current": return running * 0.18;
    // Made-up hours that fans already had, plus the time of this run while they turn.
    case "fans.running_hours": return 1200 + (running * state.sequence * state.samplePeriodMs) / 3.6e6;
    case "frequency.carrier": return Number.isFinite(fmFrequency) ? fmFrequency : null;
    case "frequency.carrier_error": return carrier ? wobble(state, 8, 20) : null;
    case "frequency.output_level": return carrier ? Math.min(Number(values[`fm.${channel}.level_db`]), state.levelCap ?? 0) : null;
    // What was stored through the API; nothing applies it to a level.
    case "frequency.level_ceiling": return state.levelCeiling;
    case "frequency.reference_source": return referenceLost ? 0 : 1;
    case "frequency.reference_locked": return referenceLost ? 0 : 1;
    case "frequency.reference_error": return referenceLost ? null : wobble(state, 0.4, 21);
    case "frequency.holdover_age": return referenceLost ? state.sequence * (state.samplePeriodMs / 1000) : 0;
    case "frequency.gnss_satellites": return referenceLost ? 0 : 11;
    case "system.uptime": return Math.round(process.uptime());
    case "system.cpu_load": return 18 + wobble(state, 4, 22);
    case "system.storage_free": return 64;
    case "fm.deviation_peak": return 68000 + wobble(state, 1500, 23);
    case "fm.pilot_deviation": return values[`fm.${channel}.stereo`] === true ? Number(values[`fm.${channel}.pilot_deviation_hz`]) + wobble(state, 20, 24) : 0;
    case "fm.rds_deviation": return values[`fm.${channel}.rds_enabled`] === true ? Number(values[`fm.${channel}.rds_deviation_hz`]) : 0;
    case "fm.mpx_power": return -1.5 + wobble(state, 0.2, 25);
    case "fm.audio_level_left": return -18 + wobble(state, 1.5, 26);
    case "fm.audio_level_right": return -18.5 + wobble(state, 1.5, 27);
    case "dab.capacity_used": return SUBCHANNELS.reduce((total, item) => total + item.size_cu, 0);
    case "dab.lost_frames": return 0;
    case "dab.edi_lost_packets": return values[`dab.${channel}.edi_enabled`] === true ? 0 : null;
    case "dab.mer": return carrier ? 33 + wobble(state, 0.5, 28) : null;
    default: return null;
  }
}

/** The instances reported: the pretend equipment has one of each, two fans, the named rails and the channels in use. */
export function reportedInstances(quantity: Quantity, state?: PlantState): string[] {
  const spec = quantity.instance;
  if (spec === null) return [""];
  if (spec.names !== undefined) return spec.names;
  if (spec.dimension === "channel" && state !== undefined) {
    if (quantity.id.startsWith("fm.")) return channels(state, "fm").map(String);
    if (quantity.id.startsWith("dab.")) return channels(state, "dab").map(String);
    return channels(state, "fm").map(String);
  }
  return spec.dimension === "fan" ? ["1", "2"] : ["1"];
}

export function readingsOf(state: PlantState): Reading[] {
  return QUANTITIES.flatMap((quantity) => reportedInstances(quantity, state).map((instance) => {
    let value = figure(state, quantity.id, instance);
    let reported: Quality = value === null ? "UNAVAILABLE" : "VALID";
    if (value !== null && quantity.range !== null && (value < quantity.range.min || value > quantity.range.max)) {
      value = null;
      reported = "OUT_OF_RANGE";
    }
    if (quantity.id === "pa.module_temperature" && state.faults.has("sensor_fault")) reported = "SENSOR_FAULT";
    const quality = reported === "VALID" ? qualityAt(state.ageMs, state.freshnessMs, reported) : reported;
    const reading: Reading = {
      schema_version: "0.2",
      metric_id: quantity.id,
      source_id: state.sourceId,
      origin: "SIMULATED",
      ...(instance === "" ? {} : { instance }),
      // A faulty or missing reading carries no value; a stale one keeps the last value, marked as stale.
      value: (quality === "VALID" || quality === "STALE") && value !== null ? round(value, quantity.decimals ?? 2) : null,
      unit: quantity.unit,
      quality,
      sample_period_ms: state.samplePeriodMs,
    };
    if (state.ageMs !== null && state.timestamp !== null) {
      reading.timestamp = state.timestamp;
      reading.sequence = state.sequence;
      reading.age_ms = state.ageMs;
    }
    return reading;
  }));
}

/** The head every snapshot has. Without a reading yet there is nothing to date it with. */
function head(state: PlantState, channel: number) {
  const quality: Quality = state.ageMs === null ? "UNAVAILABLE" : qualityAt(state.ageMs, state.freshnessMs, "VALID");
  return {
    schema_version: "1.0", origin: "SIMULATED", source_id: state.sourceId, timestamp: state.timestamp ?? new Date(0).toISOString(),
    sequence: state.sequence, quality, channel,
  };
}

/** The channels shown: those switched on, or the first one when none is. */
function channels(state: PlantState, band: "fm" | "dab"): number[] {
  const on = [1, 2, 3, 4, 5, 6, 7, 8].filter((channel) => state.values[`${band}.${channel}.enabled`] === true);
  return on.length > 0 ? on : [1];
}

/** A made-up multiplex signal: audio, pilot, stereo difference and RDS, in dB from 0 to 60 kHz. */
function spectrum(state: PlantState, stereo: boolean, rds: boolean) {
  const levels = Array.from({ length: 121 }, (_item, index) => {
    const hz = index * 500;
    let level = -70;
    if (hz > 0 && hz <= 15000) level = -12 - hz / 1000 + wobble(state, 2, index);
    else if (stereo && hz === 19000) level = -20;
    else if (stereo && hz >= 23000 && hz <= 53000 && hz !== 38000) level = -28 - Math.abs(hz - 38000) / 1500 + wobble(state, 2, index);
    else if (rds && Math.abs(hz - 57000) <= 1500) level = -38 - Math.abs(hz - 57000) / 500;
    return round(level, 1);
  });
  return { start_hz: 0, step_hz: 500, level_db: levels };
}

export function fmOf(state: PlantState): Record<string, unknown>[] {
  return channels(state, "fm").map((channel) => {
    const value = (name: string) => state.values[`fm.${channel}.${name}`];
    const stereo = value("stereo") === true;
    const rds = value("rds_enabled") === true;
    const text = (name: string) => (rds ? String(value(name)) : null);
    const flag = (name: string) => (rds ? value(name) === true : null);
    const left = round(-18 + wobble(state, 1.5, 26 + channel - 1), 1);
    const right = round(-18.5 + wobble(state, 1.5, 27 + channel - 1), 1);
    const alternatives = String(value("rds_af_mhz")).split(",").map((item) => Math.round(Number(item) * 10) * 100_000)
      .filter((hz) => hz >= 87_500_000 && hz <= 108_000_000);
    return {
      ...head(state, channel),
      frequency_hz: Number(value("frequency_hz")),
      on_air: state.carrier && state.ageMs !== null,
      input: {
        source: String(value("source")) || "simulated-tone", level_left_dbfs: left, level_right_dbfs: right,
        peak_left_dbfs: round(left + 6, 1), peak_right_dbfs: round(right + 6, 1), silence: false,
      },
      processing: { preemphasis_us: Number(value("preemphasis_us")), stereo, limiter: value("limiter") === true },
      mpx: {
        deviation_peak_hz: Math.round(68000 + wobble(state, 1500, 23)), power_dbr: round(-1.5 + wobble(state, 0.2, 25), 1),
        pilot_deviation_hz: stereo ? Number(value("pilot_deviation_hz")) : 0, pilot_frequency_hz: stereo ? 19000 : null,
        rds_deviation_hz: rds ? Number(value("rds_deviation_hz")) : 0, spectrum: spectrum(state, stereo, rds),
      },
      rds: {
        enabled: rds, pi: text("rds_pi"), ps: text("rds_ps"), rt: text("rds_rt"), pty: rds ? Number(value("rds_pty")) : null,
        tp: flag("rds_tp"), ta: flag("rds_ta"), ms: flag("rds_ms"), ct: rds ? state.timestamp : null,
        af_hz: rds ? alternatives : [], groups_per_second: rds ? 11.4 : null, block_error_rate: null,
      },
    };
  });
}

const SUBCHANNELS = [
  { id: 0, start_cu: 0, size_cu: 96, bitrate_kbps: 128, protection: { profile: "EEP_A", level: 3 } },
  { id: 1, start_cu: 96, size_cu: 72, bitrate_kbps: 96, protection: { profile: "EEP_A", level: 3 } },
];

export function dabOf(state: PlantState): Record<string, unknown>[] {
  return channels(state, "dab").map((channel) => {
    const value = (name: string) => state.values[`dab.${channel}.${name}`];
    const block = String(value("block"));
    const khz = BLOCKS_KHZ[block];
    const frames = Math.floor((state.sequence * state.samplePeriodMs) / 24);
    const eti = value("eti_output") === true;
    const edi = value("edi_enabled") === true;
    const tist = value("tist_enabled") === true;
    const level = (seed: number) => round(-14 + wobble(state, 3, seed), 1);
    return {
      ...head(state, channel),
      block,
      frequency_hz: khz === undefined ? null : khz * 1000,
      on_air: state.carrier && state.ageMs !== null,
      ensemble: {
        eid: (0x4fff - channel + 1).toString(16).toUpperCase(), ecc: "E1",
        label: channel === 1 ? "Simulated" : `Simulated ${channel}`, short_label: channel === 1 ? "Sim" : `Sim${channel}`, mode: 1,
      },
      capacity: { total_cu: 864, used_cu: SUBCHANNELS.reduce((total, item) => total + item.size_cu, 0) },
      subchannels: SUBCHANNELS,
      services: SUBCHANNELS.map((item, index) => ({
        sid: `4FF${index + 1}`, label: `Simulated ${index + 1}`, short_label: `Sim${index + 1}`, kind: "AUDIO", codec: "DAB_PLUS",
        subchannel_ids: [item.id], programme_type: 10, language: 9,
        audio: { level_left_dbfs: level(30 + index), level_right_dbfs: level(32 + index), silence: false },
        dls: `Simulated service ${index + 1}`, slideshow: false,
      })),
      fic: { fibs: frames * 3, crc_errors: 0 },
      msc: { frames, rs_corrected: 0, rs_uncorrected: 0, au_crc_errors: 0 },
      eti: {
        active: eti, frames: eti ? frames : null, frame_bytes: eti ? 6144 : null, fct: eti ? frames % 250 : null,
        fp: eti ? frames % 8 : null, crc_errors: eti ? 0 : null, lost_frames: eti ? 0 : null,
      },
      edi: {
        active: edi, transport: edi ? String(value("edi_transport")) : null,
        destination: edi ? `${String(value("edi_destination"))}:${Number(value("edi_port"))}` : null,
        pft: edi ? value("edi_pft") === true : null, fec: edi ? Number(value("edi_fec")) : null,
        packets: edi ? frames : null, lost_packets: edi ? 0 : null, bits_per_second: edi ? 2_100_000 : null,
      },
      tist: { present: tist, ticks: tist ? (frames * 393_216) % 16_777_215 : null, offset_ms: tist ? Number(value("tist_offset_ms")) : null },
      errors: { input_underruns: 0, input_losses: 0, late_frames: 0 },
    };
  });
}
