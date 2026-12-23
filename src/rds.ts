// =============================================================================
// SYNWAVE - src/rds.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The RDS data of the FM signal: what is set, what the programme in force
// changes, the traffic announcement and the settings text for SYNWAVE-MUX.
// It is given the clock and the programme, and nothing else: it cannot arm,
// enable or mute the transmitter, and nothing here is sent to an encoder.
import { ApiError } from "./errors.ts";
import { localText } from "./programme/time.ts";
import type { Programme } from "./programme/timetable.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const AF_MAX = 25;
export const OTHER_STATIONS_MAX = 4;
export const TRAFFIC_MINUTES_MAX = 60;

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
}

export interface RdsDocument {
  version: 1;
  revision: number;
  settings: RdsSettings;
}

export const DEFAULT_RDS: RdsSettings = {
  enabled: false, pi: "", ps: "", radiotext: "", pty: 0, tp: false, music: true, clock_time: false, af: [], follow_programme: true,
  other_stations: [],
};

export interface Problem {
  field: string;
  problem: string;
}

/** Printable ASCII that is the same in the character table of RDS: without $ ^ ` ~. */
const AIRABLE = /^[ -#%-\]_a-z{|}]*$/;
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

/** The whole of the settings, or the list of what is wrong with them. */
export function parseRdsSettings(value: unknown): { settings: RdsSettings } | { problems: Problem[] } {
  const problems: Problem[] = [];
  const report = (field: string, problem: string) => {
    if (problems.length < 20) problems.push({ field, problem });
  };
  if (!isObject(value)) return { problems: [{ field: "settings", problem: "must be an object" }] };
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
  const settings: RdsSettings = {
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

  constructor(clock: Clock, dataDir: string, programme: () => { programme: Programme; time_zone: string }) {
    this.clock = clock;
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

  private effective(programme: Programme): Effective {
    const { settings } = this;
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
    return {
      ps: taken("short_label", settings.ps, 8), radiotext: taken("radiotext", settings.radiotext, 64), ta,
      ta_source: !ta ? "none" : manual ? "manual" : "programme", altered,
    };
  }

  /** The settings text that SYNWAVE-MUX reads (docs/examples/mux.conf there). */
  private encoderSettings(effective: Effective, timeZone: string): string {
    const { settings } = this;
    const now = Math.floor(this.clock.wall().getTime() / 60_000) * 60_000;
    const offset = Math.round((Date.parse(`${localText(timeZone, now)}:00Z`) - now) / 1_800_000);
    const list = (af: number[]) => af.map((mhz) => mhz.toFixed(1)).join(",");
    const lines = [
      `rds_enabled = ${settings.enabled}`,
      ...(settings.pi === "" ? [] : [`rds_pi = ${settings.pi}`]),
      `rds_ps = ${effective.ps}`,
      `rds_radiotext = ${effective.radiotext}`,
      `rds_pty = ${settings.pty}`,
      `rds_tp = ${settings.tp}`,
      `rds_ta = ${effective.ta}`,
      `rds_music = ${settings.music}`,
      `rds_af = ${list(settings.af)}`,
      `rds_ct = ${settings.clock_time}`,
      `rds_ct_offset = ${offset}`,
      ...settings.other_stations.flatMap((station, index) => {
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
    const effective = this.effective(programme);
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
    };
  }

  /** Replaces all the settings; they have to be built on the revision in force. */
  replace(baseRevision: unknown, value: unknown) {
    if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_revision must be a whole number.");
    }
    const parsed = parseRdsSettings(value);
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
