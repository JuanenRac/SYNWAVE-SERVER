// =============================================================================
// SYNWAVE - src/processor.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The audio processor, FM and DAB apart, one unit for each channel of a band. The stages and settings are those of the
// catalog (schemas/catalog/processor.json): the FM processor of SYNWAVE-BROADCAST and the DAB loudness leveller of
// SYNWAVE-MUX. Here they act on a simulated signal, and everything read from here says so: nothing reaches synwave-fm,
// the multiplexer or a transmitter. Every unit is off as shipped. Kept in processor.json of the data folder.
import catalog from "../schemas/catalog/processor.json" with { type: "json" };
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const PROCESSOR_CATALOG = catalog;
export type Band = "fm" | "dab";
export type Value = number | boolean | string | number[];
export type Values = Record<string, Value>;

export interface Param {
  key: string;
  type: string;
  min?: number;
  max?: number;
  choices?: string[];
  default: number | string | number[];
  unit: string;
  count: number;
}

export interface Stage {
  id: string;
  switch: string | null;
  params: Param[];
}

export interface Preset {
  id: string;
  band: Band;
  name: string;
  values: Values;
}

export interface Unit {
  id: string;
  band: Band;
  channel: number;
  on: boolean;
  bypass: boolean;
  values: Values;
}

interface Kept {
  on?: boolean;
  bypass?: boolean;
  values?: Values;
}

export type ProcessorDocument = { version: 1; units: Record<string, Kept>; presets: Preset[]; next: number };

export const stagesOf = (band: Band): Stage[] => catalog.bands[band].stages as Stage[];

const UNIT_ID = /^(fm|dab):([1-8])$/;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const invalid = (field: string) => new ApiError("INVALID_SCHEMA", `The value of ${field} is not valid.`, { field });

export function unitIdOf(value: unknown): { id: string; band: Band; channel: number } | null {
  const found = typeof value === "string" ? UNIT_ID.exec(value) : null;
  return found === null ? null : { id: found[0], band: found[1] as Band, channel: Number(found[2]) };
}

/** Every setting of a band with its factory value: a switch starts off. */
export function defaults(band: Band): Values {
  const out: Values = {};
  for (const stage of stagesOf(band)) {
    if (stage.switch !== null) out[stage.switch] = false;
    for (const param of stage.params) out[param.key] = Array.isArray(param.default) ? [...param.default] : param.default;
  }
  return out;
}

/** The named settings, each inside its range; an unknown name or a value out of range refuses all of them. */
export function checkValues(band: Band, values: unknown): Values {
  if (!isObject(values)) throw invalid("values");
  const params = new Map(stagesOf(band).flatMap((stage) => stage.params.map((param) => [param.key, param] as const)));
  const switches = new Set(stagesOf(band).map((stage) => stage.switch).filter(Boolean));
  const out: Values = {};
  for (const [key, value] of Object.entries(values)) {
    if (switches.has(key)) {
      if (typeof value !== "boolean") throw invalid(key);
      out[key] = value;
      continue;
    }
    const param = Object.hasOwn(values, key) ? params.get(key) : undefined;
    if (param === undefined) throw invalid(key);
    const inside = (one: unknown) => finite(one) && one >= param.min! && one <= param.max!;
    if (param.type === "choice") {
      if (typeof value !== "string" || !param.choices!.includes(value)) throw invalid(key);
      out[key] = value;
    } else if (param.count > 1) {
      if (!Array.isArray(value) || value.length !== param.count || !value.every(inside)) throw invalid(key);
      // the crossovers rise from the lowest
      if (key === "multiband_crossovers_hz" && value.some((one, index) => index > 0 && (one as number) <= (value[index - 1] as number))) throw invalid(key);
      out[key] = [...(value as number[])];
    } else {
      if (!inside(value)) throw invalid(key);
      out[key] = value as number;
    }
  }
  return out;
}

export const factoryPresets = (): (Preset & { names: Record<string, string> })[] => catalog.factory_presets.map((preset) => ({
  id: preset.id, band: preset.band as Band, name: preset.names.en, names: preset.names, values: preset.values as unknown as Values,
}));

/** The lines of the configuration file of synwave-fm that give these settings; a stage that is off keeps only its switch. */
export function configLines(values: Values): string[] {
  const text = (value: Value) => (Array.isArray(value) ? value.join(", ") : typeof value === "boolean" ? (value ? "on" : "off") : String(value));
  return stagesOf("fm").flatMap((stage) => {
    if (stage.id === "low_cut") return [`low_cut_hz = ${values.low_cut === true ? text(values.low_cut_hz!) : "off"}`];
    const head = stage.switch === null ? [] : [`${stage.switch} = ${text(values[stage.switch]!)}`];
    const on = stage.switch === null || values[stage.switch] === true;
    return [...head, ...(on ? stage.params.map((param) => `${param.key} = ${text(values[param.key]!)}`) : [])];
  });
}

export function parseProcessorDocument(value: unknown): ProcessorDocument {
  const refuse = () => new Error("the audio processor file is not understood");
  if (!isObject(value) || value.version !== 1 || !isObject(value.units) || !Array.isArray(value.presets) || !finite(value.next)) throw refuse();
  for (const [id, unit] of Object.entries(value.units)) {
    const known = unitIdOf(id);
    if (known === null || !isObject(unit)) throw refuse();
    checkValues(known.band, unit.values ?? {});
  }
  for (const preset of value.presets) {
    if (!isObject(preset) || (preset.band !== "fm" && preset.band !== "dab") || typeof preset.id !== "string" || typeof preset.name !== "string") throw refuse();
    checkValues(preset.band, preset.values);
  }
  return value as unknown as ProcessorDocument;
}

export class ProcessorStore {
  private readonly file: JsonFile | null;
  private units: Record<string, Kept> = {};
  private saved: Preset[] = [];
  private next = 1;
  loadFailed = false;
  saveFailed = false;

  constructor(dataDir: string, stamp: () => number) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "processor.json");
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) this.load(parseProcessorDocument(document));
    } catch (error) {
      console.error("the audio processor file cannot be used:", (error as Error).message);
      this.file?.setAside(stamp());
      this.loadFailed = true;
    }
  }

  unit(id: string): Unit {
    const known = unitIdOf(id);
    if (known === null) throw new ApiError("NOT_FOUND");
    const kept = this.units[id] ?? {};
    return { ...known, on: kept.on === true, bypass: kept.bypass === true, values: { ...defaults(known.band), ...kept.values } };
  }

  presets(): (Preset & { names?: Record<string, string> })[] {
    return [...factoryPresets(), ...this.saved];
  }

  /** Changes what is named: the preset first (all its settings, the rest to the factory), then single values. */
  change(id: string, changes: unknown): Unit {
    const unit = this.unit(id);
    if (!isObject(changes) || Object.keys(changes).length === 0 || Object.keys(changes).some((key) => !["on", "bypass", "preset", "values"].includes(key))) {
      throw new ApiError("INVALID_SCHEMA", "The change names on, bypass, preset or values.");
    }
    for (const name of ["on", "bypass"] as const) {
      if (changes[name] !== undefined && typeof changes[name] !== "boolean") throw invalid(name);
    }
    let values = unit.values;
    if (changes.preset !== undefined) {
      const preset = this.presets().find((one) => one.id === changes.preset && one.band === unit.band);
      if (preset === undefined) throw new ApiError("NOT_FOUND", "There is no such preset for this band.", { reason: "no_preset" });
      values = { ...defaults(unit.band), ...preset.values };
    }
    if (changes.values !== undefined) values = { ...values, ...checkValues(unit.band, changes.values) };
    this.units[id] = {
      on: (changes.on as boolean | undefined) ?? unit.on, bypass: (changes.bypass as boolean | undefined) ?? unit.bypass, values,
    };
    this.save();
    return this.unit(id);
  }

  /** A preset with the name of a saved one of the same band replaces it. */
  savePreset(body: unknown): Preset {
    if (!isObject(body) || Object.keys(body).some((key) => !["band", "name", "values"].includes(key))) throw new ApiError("INVALID_SCHEMA");
    const { band, name } = body;
    if (band !== "fm" && band !== "dab") throw invalid("band");
    const trimmed = typeof name === "string" ? name.trim() : "";
    // eslint-disable-next-line no-control-regex
    if (trimmed === "" || trimmed.length > catalog.preset_name_max || /[\u0000-\u001f\u007f]/.test(trimmed)) throw invalid("name");
    const values = { ...defaults(band), ...checkValues(band, body.values) };
    const same = this.saved.find((one) => one.band === band && one.name === trimmed);
    if (same === undefined && this.saved.length >= catalog.presets_max) {
      throw new ApiError("RESOURCE_EXHAUSTED", "No room for more presets.", { reason: "presets_full" });
    }
    const preset: Preset = { id: same?.id ?? `user:${this.next++}`, band, name: trimmed, values };
    this.saved = same === undefined ? [...this.saved, preset] : this.saved.map((one) => (one === same ? preset : one));
    this.save();
    return preset;
  }

  deletePreset(id: string): void {
    if (!this.saved.some((one) => one.id === id)) throw new ApiError("NOT_FOUND");
    this.saved = this.saved.filter((one) => one.id !== id);
    this.save();
  }

  document(): ProcessorDocument {
    return { version: 1, units: { ...this.units }, presets: [...this.saved], next: this.next };
  }

  restore(document: ProcessorDocument): void {
    this.load(document);
    this.save();
  }

  private load(document: ProcessorDocument): void {
    this.units = { ...document.units };
    this.saved = [...document.presets];
    this.next = document.next;
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the audio processor cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }
}

// ---- the simulated signal ------------------------------------------------------------------------------------------

export interface Frame {
  unit: string;
  seq: number;
  at: string;
  simulated: true;
  on: boolean;
  bypass: boolean;
  /** Stages processing now. */
  active: string[];
  input: { peak_dbfs: number[]; rms_dbfs: number[] };
  output: { peak_dbfs: number[]; rms_dbfs: number[] };
  loudness: { momentary_lufs: number; short_lufs: number; integrated_lufs: number };
  reduction: {
    agc_gain_db: number | null;
    band_reduction_db: number[] | null;
    limiter_reduction_db: number | null;
    leveller_gain_db: number | null;
  };
  spectrum: { bands_hz: number[]; input_db: number[]; output_db: number[] };
  mpx: { deviation_peak_hz: number; limit_hz: number; pilot_hz: number; power_dbr: number } | null;
}

const BANDS_HZ = catalog.spectrum_bands_hz;
/** The level of each octave of the pretend programme against its total. */
const TILT_DB = [-11, -7, -5, -6, -7, -9, -12, -15, -18, -23];
const DEVIATION_LIMIT_HZ = 75_000;
const PILOT_HZ = 6750;
const RDS_HZ = 2000;
const DAB_TARGET_LUFS = -23;
const DAB_CEILING_DB = -2;

const round = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mean = (values: number[]) => values.reduce((sum, one) => sum + one, 0) / values.length;
/** A movement like that of programme audio, from the time alone. */
const movement = (ms: number, seed: number) => {
  const t = ms / 1000 + seed * 1.7;
  return 3 * Math.sin(t * 7.1) * Math.sin(t * 1.9) + 2 * Math.sin(t * 13.3 + seed) + 1.5 * Math.sin(t * 0.6);
};
/** RMS of one side of the pretend programme; each channel and band has its own. */
const programme = (ms: number, unit: Unit, side: number) =>
  -20 - (unit.channel % 4) + (unit.band === "dab" ? -2 : 0) + movement(ms, unit.channel * 3 + (unit.band === "dab" ? 40 : 0) + side * 0.15);

export function frame(unit: Unit, ms: number, seq: number, at: string): Frame {
  const rms = [programme(ms, unit, 0), programme(ms, unit, 1)];
  const crest = 9 + 2 * Math.abs(Math.sin(ms / 370 + unit.channel));
  const peak = rms.map((value) => Math.min(-0.3, value + crest));
  const spectrum = BANDS_HZ.map((_hz, index) => (rms[0]! + rms[1]!) / 2 + TILT_DB[index]! + movement(ms * 1.3, index + unit.channel * 11) * 0.8);
  const active = unit.on && !unit.bypass;
  const values = unit.values;
  let outRms = [...rms];
  let outPeak = [...peak];
  const outSpectrum = [...spectrum];
  const reduction: Frame["reduction"] = { agc_gain_db: null, band_reduction_db: null, limiter_reduction_db: null, leveller_gain_db: null };
  const stages: string[] = [];
  const gain = (db: number) => {
    outRms = outRms.map((value) => value + db);
    outPeak = outPeak.map((value) => value + db);
    outSpectrum.forEach((value, index) => (outSpectrum[index] = value + db));
  };
  const loudness = (rmsOf: (at: number) => number) => {
    const past = [0, 500, 1000, 1500, 2000, 2500].map((back) => rmsOf(ms - back));
    return { momentary: rmsOf(ms) - 0.7, short: mean(past) - 0.7 };
  };
  const inLoudness = loudness((time) => mean([programme(time, unit, 0), programme(time, unit, 1)]));
  const integratedIn = -20 - (unit.channel % 4) + (unit.band === "dab" ? -2 : 0) - 0.7;

  if (active && unit.band === "fm") {
    if (values.low_cut === true) {
      stages.push("low_cut");
      BANDS_HZ.forEach((hz, index) => (outSpectrum[index] = outSpectrum[index]! - Math.max(0, 12 * Math.log2((values.low_cut_hz as number) / hz))));
    }
    if (values.agc === true) {
      stages.push("agc");
      const level = mean(rms);
      const range = values.agc_range_db as number;
      const applied = level < (values.agc_gate_db as number) ? 0 : clamp((values.agc_target_db as number) - level, -range, range);
      reduction.agc_gain_db = round(applied);
      gain(applied);
    }
    if (values.multiband === true) {
      stages.push("multiband");
      const crossovers = values.multiband_crossovers_hz as number[];
      const bandOf = (hz: number) => crossovers.filter((edge) => hz >= edge).length;
      const level = mean(outRms);
      const threshold = values.multiband_threshold_db as number[];
      const ratio = values.multiband_ratio as number[];
      const makeup = values.multiband_gain_db as number[];
      const tilt = [-3, -2, -4, -7, -12];
      const reduced = threshold.map((edge, band) => {
        const inBand = level + tilt[band]! + movement(ms * 1.7, band + unit.channel) * 0.7;
        return Math.max(0, inBand - edge) * (1 - 1 / ratio[band]!);
      });
      const offsets = reduced.map((db, band) => makeup[band]! - db);
      reduction.band_reduction_db = reduced.map(round);
      BANDS_HZ.forEach((hz, index) => (outSpectrum[index] = outSpectrum[index]! + offsets[bandOf(hz)]!));
      const overall = mean(offsets);
      outRms = outRms.map((value) => value + overall);
      // a compressor narrows the distance from the level to the peaks
      outPeak = outPeak.map((value) => value + overall - Math.min(3, mean(reduced) * 0.4));
    }
    const drive = values.drive_db as number;
    if (drive !== 0) {
      stages.push("drive");
      gain(drive);
    }
    if (values.preemphasis_us !== "off") {
      stages.push("preemphasis");
      const tau = Number(values.preemphasis_us) * 1e-6;
      BANDS_HZ.forEach((hz, index) => (outSpectrum[index] = outSpectrum[index]! + 10 * Math.log10(1 + (2 * Math.PI * hz * tau) ** 2)));
      outPeak = outPeak.map((value) => value + Number(values.preemphasis_us) / 30);
    }
    if (values.limiter === true) {
      stages.push("limiter");
      const over = Math.max(0, Math.max(...outPeak));
      reduction.limiter_reduction_db = round(over);
      outPeak = outPeak.map((value) => Math.min(0, value));
      outRms = outRms.map((value) => value - over * 0.4);
    }
  } else if (active) {
    stages.push("loudness", "slow_gain", "silence_duck", "true_peak");
    const applied = clamp(DAB_TARGET_LUFS - inLoudness.short, -30, 30);
    reduction.leveller_gain_db = round(applied);
    gain(applied);
    const over = Math.max(0, Math.max(...outPeak) - DAB_CEILING_DB);
    reduction.limiter_reduction_db = round(over);
    outPeak = outPeak.map((value) => Math.min(DAB_CEILING_DB, value));
    outRms = outRms.map((value) => value - over * 0.3);
  }

  const change = mean(outRms) - mean(rms);
  const side = (list: number[]) => list.map(round);
  let mpx: Frame["mpx"] = null;
  if (unit.band === "fm") {
    const audio = (DEVIATION_LIMIT_HZ - PILOT_HZ - RDS_HZ) * 10 ** (Math.max(...outPeak) / 20);
    mpx = { deviation_peak_hz: Math.round(audio + PILOT_HZ + RDS_HZ), limit_hz: DEVIATION_LIMIT_HZ, pilot_hz: PILOT_HZ, power_dbr: round(mean(outRms) + 17) };
  }
  return {
    unit: unit.id, seq, at, simulated: true, on: unit.on, bypass: unit.bypass, active: stages,
    input: { peak_dbfs: side(peak), rms_dbfs: side(rms) },
    output: { peak_dbfs: side(outPeak), rms_dbfs: side(outRms) },
    loudness: {
      momentary_lufs: round(inLoudness.momentary + change), short_lufs: round(inLoudness.short + change),
      integrated_lufs: round(active && unit.band === "dab" ? DAB_TARGET_LUFS : integratedIn + change),
    },
    reduction,
    spectrum: { bands_hz: [...BANDS_HZ], input_db: side(spectrum), output_db: side(outSpectrum) },
    mpx,
  };
}
