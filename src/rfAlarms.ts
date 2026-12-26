// =============================================================================
// SYNWAVE - src/rfAlarms.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits of what SYNWAVE-RF-ANALYZER measures: each check has its switch and
// its limit, kept in rf_alarms.json of the data folder, and raises its own alarm
// of the fault catalog. They are warnings: nothing of the transmitter is moved.
// Two different measurements in a row that agree change a verdict; a missing
// value, an old one or no answer changes nothing.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const MASK_LIMITS = ["critical_area", "other_cases"] as const;
export type MaskLimits = (typeof MASK_LIMITS)[number];

/** The parts of a report the analyzer can switch off; its own setting is in force until one is chosen here. */
export const ANALYZER_FEATURES = ["dab_tii", "dab_constellation", "dab_impulse_response", "dab_mask", "dab_mask_trace", "fm_mask", "fm_figures", "fm_itu", "fm_history"] as const;

type Document = Record<string, unknown>;
type Parameter = number | string | string[];
export interface CheckSettings {
  enabled: boolean;
  [name: string]: boolean | Parameter;
}

interface Measured {
  /** Whether the limit is passed; null when this measurement does not say. */
  exceeded: boolean | null;
  value: Parameter | null;
  /** What goes into the activation condition of the alarm. */
  detail: string;
}

interface Check {
  code: string;
  unit: string | null;
  defaults: CheckSettings;
  /** [lowest, highest] of each numeric limit. */
  ranges: Record<string, [number, number]>;
  measure: (dab: Document, fm: Document, settings: CheckSettings) => Measured;
}

const object = (value: unknown): Document => (isObject(value) ? value : {});
const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const nothing: Measured = { exceeded: null, value: null, detail: "" };

function judged(value: number | null, exceeded: (value: number) => boolean, detail: (value: number) => string): Measured {
  return value === null ? nothing : { exceeded: exceeded(value), value, detail: detail(value) };
}

/** The reports of a measurement, each only when it was read. */
const read = (document: Document): Document => (document.status === "ok" ? document : {});

const TII_ID = /^([0-9]|[1-6][0-9]):([0-9]|1[0-9]|2[0-3])$/;

export const CHECKS: Record<string, Check> = {
  dab_mask: {
    code: "DAB_MASK_EXCEEDED", unit: "dB", defaults: { enabled: true, mask: "other_cases" }, ranges: {},
    measure: (dab, _fm, settings) => {
      const report = object(read(dab).mask);
      const mask = report.status === "ok" ? object(object(report.masks)[settings.mask as string]) : {};
      if (typeof mask.passed !== "boolean") return nothing;
      return { exceeded: !mask.passed, value: number(mask.worst_margin_db), detail: `mask ${settings.mask as string}: margin ${mask.worst_margin_db} dB at ${mask.worst_offset_hz} Hz` };
    },
  },
  fm_mask: {
    code: "RF_FM_MASK_EXCEEDED", unit: "dB", defaults: { enabled: true }, ranges: {},
    measure: (_dab, fm) => {
      const mask = object(read(fm).mask);
      if (typeof mask.passed !== "boolean") return nothing;
      return { exceeded: !mask.passed, value: number(mask.worst_margin_db), detail: `FM mask: margin ${mask.worst_margin_db} dB` };
    },
  },
  mer: {
    code: "RF_MER_LOW", unit: "dB", defaults: { enabled: true, min_db: 15 }, ranges: { min_db: [0, 60] },
    measure: (dab, _fm, s) => judged(number(read(dab).mer_db), (v) => v < (s.min_db as number), (v) => `MER ${v} dB, at least ${s.min_db as number} dB`),
  },
  echo: {
    code: "RF_ECHO_OUTSIDE_GUARD", unit: "dB", defaults: { enabled: true, max_db: -15 }, ranges: { max_db: [-50, 0] },
    measure: (dab, _fm, s) => judged(number(object(read(dab).impulse_response).outside_guard_db), (v) => v > (s.max_db as number),
      (v) => `echo of ${v} dB beyond the guard interval, at most ${s.max_db as number} dB`),
  },
  deviation: {
    code: "RF_DEVIATION_HIGH", unit: "Hz", defaults: { enabled: true, max_hz: 77_000 }, ranges: { max_hz: [10_000, 150_000] },
    measure: (_dab, fm, s) => judged(number(read(fm).peak_deviation_hz), (v) => v > (s.max_hz as number),
      (v) => `peak deviation ${Math.round(v)} Hz, at most ${s.max_hz as number} Hz`),
  },
  pilot: {
    // A station in mono has no pilot: its operator switches this check off.
    code: "RF_PILOT_OUT_OF_RANGE", unit: "Hz", defaults: { enabled: true, min_hz: 6000, max_hz: 7500 },
    ranges: { min_hz: [0, 20_000], max_hz: [0, 20_000] },
    measure: (_dab, fm, s) => judged(number(read(fm).pilot_deviation_hz), (v) => v < (s.min_hz as number) || v > (s.max_hz as number),
      (v) => `pilot deviation ${Math.round(v)} Hz, from ${s.min_hz as number} to ${s.max_hz as number} Hz`),
  },
  frequency: {
    // The error of the crystal of an uncalibrated receiver is part of the figure.
    code: "RF_FREQUENCY_ERROR_HIGH", unit: "Hz", defaults: { enabled: true, max_hz: 500 }, ranges: { max_hz: [10, 100_000] },
    measure: (dab, fm, s) => {
      const value = number(object(read(dab).sync).frequency_offset_hz) ?? number(read(fm).carrier_offset_hz);
      return judged(value, (v) => Math.abs(v) > (s.max_hz as number), (v) => `frequency off by ${Math.round(v)} Hz, at most ${s.max_hz as number} Hz`);
    },
  },
  tii: {
    // Until a list of expected transmitters is written there is nothing to compare with, and nothing is raised.
    code: "RF_TII_MISMATCH", unit: null, defaults: { enabled: true, expected: [] }, ranges: {},
    measure: (dab, _fm, s) => {
      const found = object(read(dab).tii).transmitters;
      const expected = [...(s.expected as string[])].sort();
      if (!Array.isArray(found) || expected.length === 0) return nothing;
      const seen = found.map(object).map((item) => `${item.main_id ?? "?"}:${item.sub_id}`).sort();
      return { exceeded: seen.join() !== expected.join(), value: seen, detail: `transmitters ${seen.join(" ") || "none"}, expected ${expected.join(" ")}` };
    },
  },
};

export interface RfDocument {
  version: 1;
  checks: Record<string, CheckSettings>;
  features: Record<string, boolean>;
}

function bad(detail: string): ApiError {
  return new ApiError("INVALID_SCHEMA", detail);
}

function parameterOf(check: Check, name: string, value: unknown): boolean | Parameter {
  if (name === "enabled" && typeof value === "boolean") return value;
  const range = check.ranges[name];
  if (range !== undefined && typeof value === "number" && value >= range[0] && value <= range[1]) return value;
  if (name === "mask" && name in check.defaults && (MASK_LIMITS as readonly unknown[]).includes(value)) return value as string;
  if (name === "expected" && name in check.defaults && Array.isArray(value) && value.length <= 16 &&
    value.every((item) => typeof item === "string" && TII_ID.test(item))) return [...new Set(value as string[])];
  throw bad(`${name} is not a setting of this check, or is out of its range.`);
}

/** `checks` and `features` of a body or a document, each value checked; what is not named is left out. */
export function parseChanges(value: unknown): { checks: Record<string, Partial<CheckSettings>>; features: Record<string, boolean> } {
  if (!isObject(value)) throw bad("An object with checks or features.");
  const checks: Record<string, Partial<CheckSettings>> = {};
  for (const [id, changes] of Object.entries(object(value.checks))) {
    const check = Object.hasOwn(CHECKS, id) ? CHECKS[id] : undefined;
    if (check === undefined || !isObject(changes)) throw bad(`checks holds some of ${Object.keys(CHECKS).join(", ")}.`);
    checks[id] = Object.fromEntries(Object.entries(changes).map(([name, item]) => [name, parameterOf(check, name, item)]));
  }
  const features = object(value.features);
  if (!Object.entries(features).every(([name, on]) => (ANALYZER_FEATURES as readonly string[]).includes(name) && typeof on === "boolean")) {
    throw bad(`features holds true or false for some of ${ANALYZER_FEATURES.join(", ")}.`);
  }
  return { checks, features: features as Record<string, boolean> };
}

export function parseRfDocument(value: unknown): RfDocument {
  if (!isObject(value) || value.version !== 1 || !isObject(value.checks) || !isObject(value.features)) throw new Error("the RF alarm settings are not understood");
  const parsed = parseChanges(value);
  return { version: 1, checks: parsed.checks as Record<string, CheckSettings>, features: parsed.features };
}

interface State {
  exceeded: boolean | null;
  agreeing: number;
  last: boolean;
  measured: Measured;
  simulated: boolean | null;
  measuredAt: string | null;
}

const AGREE = 2;
const fresh = (): State => ({ exceeded: null, agreeing: 0, last: false, measured: nothing, simulated: null, measuredAt: null });

export class RfAlarms {
  private readonly file: JsonFile | null;
  private chosen: RfDocument = { version: 1, checks: {}, features: {} };
  private readonly states = new Map<string, State>(Object.keys(CHECKS).map((id) => [id, fresh()]));
  private counted: number | null = null;
  loadFailed = false;
  saveFailed = false;

  constructor(private readonly clock: Clock, dataDir: string, private readonly mask: MaskLimits) {
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "rf_alarms.json");
    try {
      const document = this.file?.read() ?? null;
      if (document !== null) this.chosen = parseRfDocument(document);
    } catch (error) {
      console.error("the RF alarm settings cannot be used:", (error as Error).message);
      this.file?.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  settings(id: string): CheckSettings {
    const check = CHECKS[id] as Check;
    return { ...check.defaults, ...(id === "dab_mask" ? { mask: this.mask } : {}), ...this.chosen.checks[id] };
  }

  get features(): Record<string, boolean> {
    return this.chosen.features;
  }

  write(changes: unknown): void {
    const { checks, features } = parseChanges(changes);
    if (Object.keys(checks).length === 0 && Object.keys(features).length === 0) throw bad("Nothing to change.");
    const next: RfDocument = { version: 1, checks: { ...this.chosen.checks }, features: { ...this.chosen.features, ...features } };
    for (const [id, change] of Object.entries(checks)) {
      const merged = { ...this.settings(id), ...change } as CheckSettings;
      if (typeof merged.min_hz === "number" && merged.min_hz > (merged.max_hz as number)) throw bad("min_hz is above max_hz.");
      next.checks[id] = { ...next.checks[id], ...change } as CheckSettings;
      // A new limit is judged by new measurements.
      this.states.set(id, fresh());
    }
    this.chosen = next;
    this.save();
  }

  /** A gap: measurements on both sides of it are not "in a row". */
  gap(): void {
    for (const state of this.states.values()) state.agreeing = 0;
  }

  judge(dab: Document, fm: Document): void {
    const head = dab;
    if (head.state !== "ok" || head.stale === true || head.sequence === this.counted) return;
    this.counted = head.sequence as number;
    for (const [id, check] of Object.entries(CHECKS)) {
      const settings = this.settings(id);
      if (!settings.enabled) continue;
      const state = this.states.get(id) as State;
      const measured = check.measure(object(dab.dab), object(fm.fm), settings);
      if (measured.exceeded === null) {
        state.agreeing = 0;
        continue;
      }
      state.agreeing = measured.exceeded === state.last ? state.agreeing + 1 : 1;
      state.last = measured.exceeded;
      if (state.agreeing >= AGREE) state.exceeded = measured.exceeded;
      state.measured = measured;
      state.simulated = typeof head.simulated === "boolean" ? head.simulated : null;
      state.measuredAt = this.clock.wall().toISOString();
    }
  }

  /** false for a check switched off; null while no measurement has decided it. */
  exceeded(id: string): boolean | null {
    return this.settings(id).enabled && !this.nothingToCompare(id) ? (this.states.get(id) as State).exceeded : false;
  }

  /** TII without a list of expected transmitters: no verdict, and a warning raised before the list was emptied ends. */
  private nothingToCompare(id: string): boolean {
    return id === "tii" && (this.settings(id).expected as string[]).length === 0;
  }

  condition(id: string): string {
    const state = this.states.get(id) as State;
    const origin = state.simulated === true ? "simulated signal" : state.simulated === false ? "receiver, uncalibrated" : "origin unknown";
    return `${state.measured.detail} (${origin})`;
  }

  last(id: string) {
    const state = this.states.get(id) as State;
    return { value: state.measured.value, simulated: state.simulated, measured_at: state.measuredAt };
  }

  view() {
    return Object.entries(CHECKS).map(([id, check]) => {
      const settings = this.settings(id);
      const exceeded = this.exceeded(id);
      return {
        id, code: check.code, unit: check.unit, settings,
        state: !settings.enabled ? "off" : exceeded === null || this.nothingToCompare(id) ? "unknown" : exceeded ? "exceeded" : "ok",
        ...this.last(id),
      };
    });
  }

  document(): RfDocument {
    return { version: 1, checks: { ...this.chosen.checks }, features: { ...this.chosen.features } };
  }

  restore(document: RfDocument): void {
    this.chosen = document;
    for (const id of Object.keys(CHECKS)) this.states.set(id, fresh());
    this.save();
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the RF alarm settings cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }
}
