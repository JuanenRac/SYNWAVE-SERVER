// =============================================================================
// SYNWAVE - src/rds.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The RDS data of the FM signal: what is set, what the programme in force
// changes, the traffic announcement and the settings text for SYNWAVE-MUX.
// It is given the clock and the programme, and nothing else: it cannot arm,
// enable or mute the transmitter, and nothing here is sent to an encoder.
import { EWS_PTY } from "./ews.ts";
import { ApiError } from "./errors.ts";
import type { GridRds } from "./grid.ts";
import { DEFAULT_RDS2, parseRds2, rds2View, type Rds2 } from "./rds2.ts";
import { localText } from "./programme/time.ts";
import {
  AIRABLE, inForce, isSeconds, DEFAULT_SWITCHES, parseFrames, parseMessages, parseSchedule, parseSwitches, parseSequence, PS_ALIGNS, PS_MODES, PS_TEXT_MAX,
  RDS_LEVEL_MAX, RDS_LEVEL_MIN, STATION_NAME_MAX, UNSUPPORTED, type PsFrame, type RtMessage, type Scheduled,
  type Switches,
} from "./rdsModes.ts";
import { fillPlaceholders, STATION_LANGUAGES, type StationLanguage, type When } from "./rdsPlaceholders.ts";
import { activeAt, EMPTY_TIMETABLE, parseTimetable, type RdsTimetable } from "./rdsTimetable.ts";
import type { Programme } from "./programme/timetable.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const AF_MAX = 25;
export const OTHER_STATIONS_MAX = 4;
export const TRAFFIC_MINUTES_MAX = 60;
export const PRESETS_MAX = 8;

export interface OtherStation {
  pi: string;
  ps: string;
  pty: number;
  tp: boolean;
  af: number[];
}

export interface RdsSettings {
  enabled: boolean;
  /** Four hexadecimal digits, or empty while none is set. */
  pi: string;
  ps: string;
  radiotext: string;
  pty: number;
  tp: boolean;
  music: boolean;
  clock_time: boolean;
  /** Alternative frequencies in MHz. */
  af: number[];
  /** The programme in force gives the name, the radio text and the traffic announcement when it sets them. */
  follow_programme: boolean;
  other_stations: OtherStation[];
  /** How the name is shown. Only the static one (ps) is sent; see UNSUPPORTED. */
  ps_mode: (typeof PS_MODES)[number];
  ps_align: (typeof PS_ALIGNS)[number];
  /** The long name of the scroll, words and blocks modes. */
  ps_text: string;
  /** Characters moved each step when scrolling. */
  ps_step: number;
  /** Time each step or screen is shown, in seconds. */
  ps_seconds: number;
  ps_frames: PsFrame[];
  /** What {station} stands for. */
  station_name: string;
  /** Language of the day and month names and of the decimal separator. */
  station_language: StationLanguage;
  /** Shown in place of a text whose date, time or frequency is not known; empty leaves it out. */
  unknown_text: string;
  /** The frequency the placeholders show, in MHz; 0 takes the one the transmitter is set to. */
  frequency_mhz: number;
  /** The data sources these settings use; empty for every enabled one. */
  source_ids: string[];
  /** What is switched on; see DEFAULT_SWITCHES. */
  switches: Switches;
  /** Which preset is taken at each time. */
  timetable: RdsTimetable;
  rt_messages: RtMessage[];
  /** A new radio text clears the screen of the receiver (the A/B flag); SYNWAVE-MUX always does. */
  rt_clear: boolean;
  schedule: Scheduled[];
  /** Order of the groups; empty for the order of the encoder. */
  sequence: string[];
  /** Injection level of RDS as a fraction of the full composite. */
  rds_level: number;
  /** Saved sets of settings, to be applied later. */
  presets: RdsPreset[];
  /** The plan of the additional carriers of RDS2: kept and shown, sent nowhere. */
  rds2: Rds2;
}

/** A preset holds everything but the switches, the presets and the timetable, so that taking one never switches anything on. */
export type PresetSettings = Omit<RdsSettings, "enabled" | "presets" | "timetable" | "switches" | "rds2">;
export interface RdsPreset {
  name: string;
  settings: PresetSettings;
}

export interface RdsDocument {
  version: 1;
  revision: number;
  settings: RdsSettings;
}

export const DEFAULT_RDS: RdsSettings = {
  enabled: false, pi: "", ps: "", radiotext: "", pty: 0, tp: false, music: true, clock_time: false, af: [], follow_programme: true,
  other_stations: [], ps_mode: "static", ps_align: "left", ps_text: "", ps_step: 1, ps_seconds: 2, ps_frames: [], station_name: "", station_language: "en", unknown_text: "", frequency_mhz: 0, source_ids: [], timetable: EMPTY_TIMETABLE, switches: DEFAULT_SWITCHES,
  rt_messages: [], rt_clear: true, schedule: [], sequence: [], rds_level: 0.03, presets: [], rds2: DEFAULT_RDS2,
};

export interface Problem {
  field: string;
  problem: string;
}

const SAME: Record<string, string> = {
  "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...",
  "\u00df": "ss", "\u00e6": "ae", "\u00c6": "AE", "\u00f8": "o", "\u00d8": "O", "\u0153": "oe", "\u0152": "OE",
};

/** A text of the programme as RDS can carry it: accents are dropped and what has no equivalent becomes "?". */
export function airable(text: string, max: number): string {
  const plain = [...text.normalize("NFD").replace(/\p{M}/gu, "")].map((c) => SAME[c] ?? (AIRABLE.test(c) ? c : "?")).join("");
  return plain.slice(0, max).trim();
}

const FIELDS = Object.keys(DEFAULT_RDS);
const STATION_FIELDS = ["pi", "ps", "pty", "tp", "af"];

const isPi = (value: unknown): value is string => typeof value === "string" && /^[0-9A-Fa-f]{4}$/.test(value) && value !== "0000";

const isFrequencies = (value: unknown): value is number[] => Array.isArray(value) && value.length <= AF_MAX &&
  value.every((mhz) => typeof mhz === "number" && mhz >= 87.6 && mhz <= 107.9 && Math.abs(mhz * 10 - Math.round(mhz * 10)) < 1e-6) &&
  new Set(value).size === value.length;

/** The settings of the first contract; the others may be left out, and then keep what they were. */
const REQUIRED = ["enabled", "pi", "ps", "radiotext", "pty", "tp", "music", "clock_time", "af", "follow_programme", "other_stations"];

/** The whole of the settings, or the list of what is wrong with them. */
export function parseRdsSettings(given: unknown, base: RdsSettings = DEFAULT_RDS): { settings: RdsSettings } | { problems: Problem[] } {
  const problems: Problem[] = [];
  const report = (field: string, problem: string) => {
    if (problems.length < 20) problems.push({ field, problem });
  };
  if (!isObject(given)) return { problems: [{ field: "settings", problem: "must be an object" }] };
  const value: Record<string, unknown> = { ...Object.fromEntries(Object.entries(base).filter(([key]) => !REQUIRED.includes(key))), ...given };
  for (const key of Object.keys(value)) if (!FIELDS.includes(key)) report(key.slice(0, 80), "is not a setting of RDS");

  const flag = (source: Record<string, unknown>, key: string, name = key) => {
    if (typeof source[key] !== "boolean") report(name, "must be true or false");
    return source[key] === true;
  };
  const text = (source: Record<string, unknown>, key: string, max: number, name = key) => {
    const item = source[key];
    if (typeof item !== "string" || item.length > max || !AIRABLE.test(item)) {
      report(name, `must be at most ${max} characters of ASCII, without $ ^ \` ~`);
      return "";
    }
    return item.trim();
  };
  const type = (source: Record<string, unknown>, name = "pty") => {
    const item = source.pty;
    if (!(typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 31)) report(name, "must be a whole number from 0 to 31");
    return item as number;
  };
  const frequencies = (source: Record<string, unknown>, name = "af"): number[] => {
    if (!isFrequencies(source.af)) {
      report(name, `must list at most ${AF_MAX} frequencies from 87.6 to 107.9 MHz in steps of 0.1, without repeats`);
      return [];
    }
    return [...source.af];
  };

  const { pi, other_stations: others } = value;
  if (pi !== "" && !isPi(pi)) report("pi", "must be empty or four hexadecimal digits, not 0000");
  const own = isPi(pi) ? pi.toUpperCase() : "";
  const seen = new Set<string>();
  const stations: OtherStation[] = [];
  if (!Array.isArray(others) || others.length > OTHER_STATIONS_MAX) report("other_stations", `must list at most ${OTHER_STATIONS_MAX} stations`);
  else {
    others.forEach((item: unknown, index) => {
      const name = `other_stations[${index}]`;
      if (!isObject(item)) return report(name, "must be an object");
      for (const key of Object.keys(item)) if (!STATION_FIELDS.includes(key)) report(`${name}.${key.slice(0, 40)}`, "is not a field of a station");
      const code = isPi(item.pi) ? item.pi.toUpperCase() : "";
      if (code === "" || code === own || seen.has(code)) report(`${name}.pi`, "must be four hexadecimal digits, not 0000, not the own PI and not repeated");
      seen.add(code);
      stations.push({
        pi: code, ps: text(item, "ps", 8, `${name}.ps`), pty: type(item, `${name}.pty`), tp: flag(item, "tp", `${name}.tp`),
        af: frequencies(item, `${name}.af`),
      });
    });
  }
  const choice = <T extends string>(key: string, choices: readonly T[]): T => {
    if (!(choices as readonly unknown[]).includes(value[key])) report(key, `must be one of ${choices.join(", ")}`);
    return value[key] as T;
  };
  const step = value.ps_step;
  if (!(typeof step === "number" && Number.isInteger(step) && step >= 1 && step <= 8)) report("ps_step", "must be a whole number from 1 to 8");
  if (!isSeconds(value.ps_seconds, 0.5, 30)) report("ps_seconds", "must be from 0.5 to 30 seconds in steps of 0.1");
  const level = value.rds_level;
  if (!(typeof level === "number" && level >= RDS_LEVEL_MIN && level <= RDS_LEVEL_MAX)) {
    report("rds_level", `must be from ${RDS_LEVEL_MIN} to ${RDS_LEVEL_MAX}`);
  }
  if (typeof value.rt_clear !== "boolean") report("rt_clear", "must be true or false");
  const tuned = value.frequency_mhz;
  if (tuned !== 0 && !isFrequencies([tuned])) report("frequency_mhz", "must be 0 or from 87.6 to 107.9 MHz in steps of 0.1");
  const chosen = value.source_ids;
  if (!Array.isArray(chosen) || chosen.length > 8 || !chosen.every((id) => typeof id === "string" && /^[a-z0-9-]{1,32}$/.test(id))) {
    report("source_ids", "must list the names of data sources");
  }
  const presets: RdsPreset[] = [];
  if (!Array.isArray(value.presets) || value.presets.length > PRESETS_MAX) report("presets", `must list at most ${PRESETS_MAX} presets`);
  else {
    const names = new Set<string>();
    value.presets.forEach((item: unknown, index) => {
      const name = `presets[${index}]`;
      if (!isObject(item) || !isObject(item.settings) || Object.keys(item).some((key) => key !== "name" && key !== "settings")) {
        return report(name, "must hold a name and settings");
      }
      const label = text(item, "name", 32, `${name}.name`);
      if (label === "" || names.has(label)) report(`${name}.name`, "must be given and not repeated");
      names.add(label);
      if ("enabled" in item.settings || "presets" in item.settings || "timetable" in item.settings || "switches" in item.settings) {
        return report(`${name}.settings`, "holds neither switches, presets nor a timetable");
      }
      // The plan of RDS2 is of the station: a client that copies the whole settings into a preset has it left out.
      const inside = parseRdsSettings({ ...item.settings, enabled: false, presets: [], rds2: DEFAULT_RDS2 });
      if ("problems" in inside) return inside.problems.forEach((found) => report(`${name}.${found.field}`, found.problem));
      const { enabled: _enabled, presets: _presets, timetable: _timetable, switches: _switches, rds2: _rds2, ...kept } = inside.settings;
      presets.push({ name: label, settings: kept });
    });
  }
  const settings: RdsSettings = {
    ps_mode: choice("ps_mode", PS_MODES), ps_align: choice("ps_align", PS_ALIGNS), ps_text: text(value, "ps_text", PS_TEXT_MAX),
    ps_step: step as number, ps_seconds: value.ps_seconds as number, ps_frames: parseFrames(value.ps_frames, report, text),
    station_name: text(value, "station_name", STATION_NAME_MAX), station_language: choice("station_language", STATION_LANGUAGES),
    unknown_text: text(value, "unknown_text", 8), frequency_mhz: tuned as number, source_ids: Array.isArray(chosen) ? [...(chosen as string[])] : [],
    switches: parseSwitches(value.switches, report), timetable: parseTimetable(value.timetable, presets.map((preset) => preset.name), report), rt_messages: parseMessages(value.rt_messages, report, text),
    rt_clear: value.rt_clear === true, schedule: parseSchedule(value.schedule, report, text),
    sequence: parseSequence(value.sequence, Array.isArray(others) && others.length > 0, report), rds_level: level as number, presets,
    rds2: parseRds2(value.rds2, report),
    enabled: flag(value, "enabled"), pi: own, ps: text(value, "ps", 8), radiotext: text(value, "radiotext", 64), pty: type(value),
    tp: flag(value, "tp"), music: flag(value, "music"), clock_time: flag(value, "clock_time"), af: frequencies(value),
    follow_programme: flag(value, "follow_programme"), other_stations: stations,
  };
  if (value.enabled === true && pi === "") report("pi", "is needed to switch RDS on");
  return problems.length > 0 ? { problems } : { settings };
}

/** A saved document that is not understood is refused whole. */
export function parseRdsDocument(value: unknown): RdsDocument {
  if (!isObject(value) || value.version !== 1 || typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new Error("the saved RDS settings are not understood");
  }
  const parsed = parseRdsSettings(value.settings);
  if ("problems" in parsed) throw new Error("the saved RDS settings are not understood");
  return { version: 1, revision: value.revision, settings: parsed.settings };
}

export interface Effective {
  ps: string;
  radiotext: string;
  ta: boolean;
  ta_source: "manual" | "programme" | "none";
  /** Fields of the programme that could not be taken as written. */
  altered: string[];
  /** What a timed message gives at this moment. */
  scheduled?: ("ps" | "radiotext")[];
  /** What a data source gives at this moment. */
  sourced?: ("ps" | "radiotext")[];
}

interface Announcement {
  actor: string;
  until: number;
}

export class RdsService {
  revision = 0;
  settings: RdsSettings = structuredClone(DEFAULT_RDS);
  saveFailed = false;
  /** True when there was a saved document and it could not be used; the file is kept aside. */
  readonly loadFailed: boolean = false;
  /** Traffic announcements switched on by hand, by PI ("" is the own station). They are not kept over a restart. */
  private readonly traffic = new Map<string, Announcement>();
  private readonly clock: Clock;
  private readonly file: JsonFile | null;
  private readonly programme: () => { programme: Programme; time_zone: string };
  private readonly external: (when: When) => { ps?: string; radiotext?: string };
  private readonly equipment: () => { synced: boolean; frequency: number | null };
  private readonly warning: () => string | null;
  private readonly grid: () => GridRds;

  constructor(clock: Clock, dataDir: string, programme: () => { programme: Programme; time_zone: string },
    external: (when: When) => { ps?: string; radiotext?: string } = () => ({}),
    equipment: () => { synced: boolean; frequency: number | null } = () => ({ synced: true, frequency: null }),
    warning: () => string | null = () => null, grid: () => GridRds = () => ({})) {
    this.warning = warning;
    this.grid = grid;
    this.equipment = equipment;
    this.clock = clock;
    this.external = external;
    this.programme = programme;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "rds.json");
    if (this.file !== null) {
      try {
        const saved = this.file.read();
        if (saved !== null) {
          const document = parseRdsDocument(saved);
          this.revision = document.revision;
          this.settings = document.settings;
        }
      } catch (error) {
        console.error("the saved RDS settings cannot be used:", (error as Error).message);
        this.file.setAside(clock.wall().getTime());
        this.loadFailed = true;
      }
    }
  }

  document(): RdsDocument {
    return { version: 1, revision: this.revision, settings: this.settings };
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.document());
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the RDS settings cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }

  private announcement(key: string): Announcement | undefined {
    const found = this.traffic.get(key);
    if (found !== undefined && this.clock.wall().getTime() >= found.until) {
      this.traffic.delete(key);
      return undefined;
    }
    return found;
  }

  /** The settings in force: the saved ones, with the preset the grid or the timetable asks for over them. */
  private inUse(timeZone: string): { settings: RdsSettings; active: ReturnType<typeof activeAt> } {
    const { settings } = this;
    const own = settings.switches.timetable
      ? activeAt(settings.timetable, timeZone, this.clock.wall().getTime()) : { preset: "", reason: "default" as const };
    // The grid goes before the timetable, but not before a manual override of it, and only with a preset that exists.
    const given = this.grid().preset;
    const active = given !== undefined && own.reason !== "override" && settings.presets.some((item) => item.name === given.preset) ? given : own;
    const preset = settings.presets.find((item) => item.name === active.preset);
    if (preset === undefined) return { settings, active };
    const pi = settings.timetable.change_pi && preset.settings.pi !== "" ? preset.settings.pi : settings.pi;
    // The switches are those of the station: a preset brings content, it does not switch anything on.
    return { settings: { ...settings, ...preset.settings, pi, switches: settings.switches }, active };
  }

  /** What the placeholders stand for now. */
  when(timeZone: string): When {
    const { station_name: station, station_language: language, frequency_mhz: manual, source_ids: sources } = this.inUse(timeZone).settings;
    const { synced, frequency } = this.equipment();
    return { station, timeZone, instant: this.clock.wall().getTime(), language, synced, frequency: manual || frequency, sources };
  }

  private effective(programme: Programme, timeZone: string): Effective {
    const { settings } = this.inUse(timeZone);
    const altered: string[] = [];
    const taken = (field: "short_label" | "radiotext", own: string, max: number) => {
      const given = programme[field];
      // An empty radio text of the programme clears it; an empty name does not exist.
      if (!settings.follow_programme || given === undefined) return own;
      const result = airable(given, max);
      if (result !== given) altered.push(field);
      return result;
    };
    const manual = this.announcement("") !== undefined;
    const announced = settings.follow_programme && (programme.announcements?.includes("road_traffic") ?? false);
    const ta = settings.tp && (manual || announced);
    const now = this.clock.wall().getTime();
    const scheduled: ("ps" | "radiotext")[] = [];
    const when = this.when(timeZone);
    const given = settings.switches.sources ? this.external(when) : {};
    const sourced: ("ps" | "radiotext")[] = [];
    // A timed text of the grid or a timed message in force goes first, then a data source, the programme and the fixed text.
    const grid = this.grid();
    const shown = (target: "ps" | "radiotext", field: "short_label" | "radiotext", max: number) => {
      const slot = grid[target];
      const timed = slot !== undefined ? { text: slot } : settings.switches.schedule ? inForce(settings.schedule, target, timeZone, now) : undefined;
      if (timed !== undefined) scheduled.push(target);
      // What comes from outside is ready to show; no placeholder is read in it.
      const outside = timed === undefined ? given[target] : undefined;
      if (outside !== undefined) {
        sourced.push(target);
        return outside;
      }
      const own = timed?.text ?? settings[target];
      const chosen = timed === undefined ? taken(field, own, max) : own;
      return airable(settings.switches.placeholders ? fillPlaceholders(chosen, when) ?? settings.unknown_text : chosen, max);
    };
    const ps = shown("ps", "short_label", 8);
    // The text of an emergency warning goes before every other source of the radio text.
    const warned = this.warning();
    const radiotext = warned === null ? shown("radiotext", "radiotext", 64) : airable(warned, 64);
    return {
      ps, radiotext, ta, ta_source: !ta ? "none" : manual ? "manual" : "programme", altered,
      ...(scheduled.length > 0 ? { scheduled } : {}),
      ...(sourced.length > 0 ? { sourced } : {}),
    };
  }

  /** The settings text that SYNWAVE-MUX reads (docs/examples/mux.conf there). */
  private encoderSettings(effective: Effective, timeZone: string): string {
    const { settings } = this.inUse(timeZone);
    const now = Math.floor(this.clock.wall().getTime() / 60_000) * 60_000;
    const offset = Math.round((Date.parse(`${localText(timeZone, now)}:00Z`) - now) / 1_800_000);
    const list = (af: number[]) => af.map((mhz) => mhz.toFixed(1)).join(",");
    const lines = [
      `rds_enabled = ${settings.enabled}`,
      ...(settings.pi === "" ? [] : [`rds_pi = ${settings.pi}`]),
      `rds_ps = ${effective.ps}`,
      `rds_radiotext = ${effective.radiotext}`,
      `rds_pty = ${this.warning() === null ? settings.pty : EWS_PTY}`,
      `rds_tp = ${settings.tp || this.warning() !== null}`,
      `rds_ta = ${effective.ta || this.warning() !== null}`,
      `rds_music = ${settings.music}`,
      `rds_af = ${list(settings.switches.af ? settings.af : [])}`,
      `rds_ct = ${settings.clock_time}`,
      `rds_ct_offset = ${offset}`,
      `rds_level = ${settings.rds_level}`,
      ...(!settings.switches.sequence || settings.sequence.length === 0 ? [] : [`rds_sequence = ${settings.sequence.join(",")}`]),
      ...(settings.switches.other_stations ? settings.other_stations : []).flatMap((station, index) => {
        const key = `rds_eon${index + 1}`;
        return [
          `${key}_pi = ${station.pi}`, `${key}_ps = ${station.ps}`, `${key}_pty = ${station.pty}`, `${key}_tp = ${station.tp}`,
          `${key}_ta = ${station.tp && this.announcement(station.pi) !== undefined}`, `${key}_af = ${list(station.af)}`,
        ];
      }),
    ];
    return `${lines.join("\n")}\n`;
  }

  view() {
    const { programme, time_zone } = this.programme();
    const effective = this.effective(programme, time_zone);
    const announcements = [...this.traffic.keys()].flatMap((key) => {
      const found = this.announcement(key);
      return found === undefined ? [] : [{ station: key === "" ? null : key, actor: found.actor, until: new Date(found.until).toISOString() }];
    });
    return {
      revision: this.revision,
      settings: this.settings,
      effective,
      announcements,
      encoder_settings: this.encoderSettings(effective, time_zone),
      /** Nothing takes these settings to an encoder yet. */
      encoder_connected: false,
      /** What can be set up here but SYNWAVE-MUX cannot send yet. */
      unsupported: [...UNSUPPORTED],
      /** The additional carriers of RDS2, in simulation only. */
      rds2: rds2View(this.settings.rds2),
      /** What the placeholders are filled from. */
      clock: { now: this.clock.wall().toISOString(), time_zone, synchronised: this.equipment().synced },
      frequency_mhz: this.when(time_zone).frequency,
      active: this.inUse(time_zone).active,
    };
  }

  /** Replaces all the settings; they have to be built on the revision in force. */
  replace(baseRevision: unknown, value: unknown) {
    if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_revision must be a whole number.");
    }
    const parsed = parseRdsSettings(value, this.settings);
    if ("problems" in parsed) throw new ApiError("INVALID_SCHEMA", "The RDS settings are not valid.", { problems: parsed.problems });
    if (baseRevision !== this.revision) throw new ApiError("STALE_REVISION", "The request was built on older RDS settings.");
    this.take(parsed.settings);
    this.revision += 1;
    this.save();
    return this.view();
  }

  /** An announcement ends with its station: one that is gone or carries no traffic any more has none. */
  private take(settings: RdsSettings): void {
    this.settings = settings;
    const carrying = new Set([...(settings.tp ? [""] : []), ...settings.other_stations.filter((item) => item.tp).map((item) => item.pi)]);
    for (const key of this.traffic.keys()) if (!carrying.has(key)) this.traffic.delete(key);
  }

  /** Switches the traffic announcement of the own station, or of another one, on or off. On, it always ends by itself. */
  announce(actor: string, on: unknown, minutes: unknown, station: unknown) {
    if (typeof on !== "boolean") throw new ApiError("INVALID_SCHEMA", "on must be true or false.");
    if (station !== undefined && !isPi(station)) throw new ApiError("INVALID_SCHEMA", "station must be the PI of another station.");
    if (on && !(typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= TRAFFIC_MINUTES_MAX)) {
      throw new ApiError("INVALID_SCHEMA", `minutes must be a whole number from 1 to ${TRAFFIC_MINUTES_MAX}.`);
    }
    const key = typeof station === "string" ? station.toUpperCase() : "";
    if (!on) this.traffic.delete(key);
    else {
      const carries = key === "" ? this.settings.tp : this.settings.other_stations.some((item) => item.pi === key && item.tp);
      if (!carries) throw new ApiError("INVALID_STATE", "That station is not set as one that carries traffic announcements.");
      this.traffic.set(key, { actor, until: this.clock.wall().getTime() + (minutes as number) * 60_000 });
    }
    return this.view();
  }

  /** Takes the settings of a backup, as a new revision; no announcement is brought back. */
  restore(document: RdsDocument): void {
    this.traffic.clear();
    this.settings = document.settings;
    this.revision = Math.max(this.revision, document.revision) + 1;
    this.save();
  }
}
