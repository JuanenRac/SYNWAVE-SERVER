// =============================================================================
// SYNWAVE - src/dabChain.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The statistics file of the DAB chain service of SYNWAVE-MUX (synwave_chain.py),
// read from this computer. Off until a file is named; this module only reads.
// Old, missing or not understood is unknown: no figure is kept to stand in for it.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import {
  BACKUP_SECONDS_MAX, CODECS, CHANNEL_MODES, INPUT_MAX, PACKET_ADDRESS_MAX, PACKETS_MAX, PSY_MODELS, SOURCE_FIELDS, type ChainCodec,
} from "./chainSources.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";

export interface DabChainConfig {
  /** Empty: there is no file and nothing is read. */
  file: string;
  /** Statistics older than this are not shown. */
  staleMs: number;
  /** Where a multiplex configuration is handed to the service (dabMultiplex.ts). Empty: nothing is ever written. */
  applyFile: string;
}

/** A larger file is not read: the service writes a few kilobytes. */
export const CHAIN_FILE_MAX = 256 * 1024;
/** How far ahead of the clock of the server the time of the file may be. */
const AHEAD_MS = 2000;
const SUBCHANNEL_MAX = 63;
const PROCESS_MAX = 65;
const STATES = ["starting", "running", "degraded", "stopped"] as const;
const PROCESS_STATES = ["running", "waiting"] as const;
const SOURCES = ["silence", "external", "file", "none"] as const;
const INPUT_STATES = ["ok", "silence", "stale", "buffering", "silent", "disabled"] as const;
const DESTINATION_KINDS = ["udp", "tcp"] as const;
const INPUT_KINDS = ["file", "sdp", "http", "https", "alsa", "rtp", "test"] as const;
const STEREO_FAULTS = ["left_silent", "right_silent", "out_of_phase"] as const;
const AUDIO_STATES = ["waiting", "starting", "ok", "silent", "no_audio"] as const;
/** destination.1 to destination.16 of synwave-muxd. */
const DESTINATION_MAX = 16;
/** The highest sample an encoder reports over ZeroMQ. */
const LEVEL_MAX = 32767;

export type ChainLink = "ok" | "stale" | "unreadable" | "invalid";

export interface ChainProcess {
  name: string;
  state: (typeof PROCESS_STATES)[number];
  restarts: number;
  stalls: number;
  last_exit: number | null;
  uptime_s: number | null;
}

export interface ChainSubchannel {
  id: number;
  source: (typeof SOURCES)[number] | null;
  bitrate_kbps: number | null;
  input_state: (typeof INPUT_STATES)[number] | null;
  underruns: number | null;
  encoder_frames: number | null;
  /** Highest sample of each channel, 0 to 32767, as a ZeroMQ encoder reports it; null from any other source. */
  level_left: number | null;
  level_right: number | null;
  /** The next four only for audio that the chain service codes itself (aac: and mp2:). */
  codec?: ChainCodec;
  input_kind?: (typeof INPUT_KINDS)[number];
  channel_mode?: string | null;
  audio?: ChainAudio;
}

export interface ChainAudio {
  state: (typeof AUDIO_STATES)[number];
  restarts: number | null;
  starved_frames: number | null;
  /** VU meters as synwave-encoderd reports them, left and right. */
  level: {
    peak_dbfs: number[]; rms_dbfs: number[]; hold_dbfs: number[]; clip: boolean[]; silent: boolean; silent_s: number;
    /** Only while the stereo alarm of the source is set. */
    stereo_fault?: (typeof STEREO_FAULTS)[number] | null;
  } | null;
  /** Only while a backup input is named: whether it is what goes out, and how often it has taken over. */
  backup?: { active: boolean; switches: number | null };
}

/** An aac: or mp2: source as it is set; `input` is null for who may only read. */
export interface ChainAudioSetting {
  subchannel: number;
  codec: ChainCodec | "packets";
  /** null for who may only read, and for a packets source, which names its inputs by address. */
  input: string | null;
  channel_mode: string | null;
  sbr: boolean;
  silence_after_s: number | null;
  tls_verify: boolean;
  chosen: boolean;
  /** The next three only from a service that writes them. */
  psy_model?: (typeof PSY_MODELS)[number];
  resample?: boolean;
  input_rate?: number;
  /** null for who may only read. */
  input_backup?: string | null;
  backup_after_s?: number;
  backup_return_s?: number;
  stereo_alarm_after_s?: number;
  packets?: { address: number; input: string | null }[];
}

/** One further place the EDI is sent to. The multiplexer does not write its address. */
export interface ChainDestination {
  id: number;
  kind: (typeof DESTINATION_KINDS)[number];
  enabled: boolean;
  packets: number | null;
  /** UDP only. */
  errors: number | null;
  /** TCP only. */
  connected: boolean | null;
  connections: number | null;
  discarded: number | null;
}

export interface DabChain {
  link: ChainLink;
  /** The service is software on a computer: a file that says anything else is not accepted. */
  origin: "SIMULATED";
  age_ms: number | null;
  timestamp_utc: string | null;
  state: (typeof STATES)[number] | null;
  uptime_s: number | null;
  ensemble: { eid: string | null; label: string | null; short_label: string | null } | null;
  frames: number | null;
  alarms: number | null;
  restarts: number | null;
  stalls: number | null;
  processes: ChainProcess[];
  subchannels: ChainSubchannel[];
  multiplex_updates: number | null;
  multiplex_refused: string | null;
  destinations: ChainDestination[];
  /** The network settings in use, as the service writes them; null from a service that does not. */
  network: ChainNetworkSettings | null;
  /** Not there from a service that does not write it. */
  audio_settings?: ChainAudioSetting[];
}

export interface ChainNetworkSettings {
  zmq_enabled: boolean;
  watch_multiplex: boolean;
  inputs: { subchannel: number; address: string; port: number }[];
  destinations: { id: number; kind: (typeof DESTINATION_KINDS)[number]; address: string; port: number; pft: boolean; fec: number | null; enabled: boolean }[];
}

type Env = Record<string, string | undefined>;
type Document = Record<string, unknown>;

export function dabChainConfigFrom(env: Env, channel = 1): DabChainConfig {
  const raw = env.SYNWAVE_DAB_CHAIN_STALE_MS ?? "";
  const staleMs = raw === "" ? 5000 : /^[0-9]{1,6}$/.test(raw) ? Number(raw) : NaN;
  if (!(staleMs >= 1000 && staleMs <= 180_000)) {
    throw new Error("SYNWAVE_DAB_CHAIN_STALE_MS must be a whole number from 1000 to 180000");
  }
  const suffix = channel === 1 ? "" : `_${channel}`;
  const file = env[`SYNWAVE_DAB_CHAIN_FILE${suffix}`] ?? "";
  const applyFile = env[`SYNWAVE_DAB_APPLY_FILE${suffix}`] ?? "";
  if (applyFile !== "" && (file === "" || applyFile === file)) {
    throw new Error(`SYNWAVE_DAB_APPLY_FILE${suffix} needs SYNWAVE_DAB_CHAIN_FILE${suffix}, which is another file`);
  }
  return { file, staleMs, applyFile };
}

/** How many multiplexes run at once, each with a chain service of its own (outputs.json of SYNWAVE-CORE). */
export const MULTIPLEXES = 4;

/** The chain service of each multiplex: that of channel 1 first. Two multiplexes never name the same file. */
export function dabChainsConfigFrom(env: Env): DabChainConfig[] {
  const chains = Array.from({ length: MULTIPLEXES }, (_item, index) => dabChainConfigFrom(env, index + 1));
  const files = chains.flatMap((chain) => [chain.file, chain.applyFile]).filter((file) => file !== "");
  if (new Set(files).size !== files.length) throw new Error("Each multiplex needs SYNWAVE_DAB_CHAIN_FILE and SYNWAVE_DAB_APPLY_FILE of its own");
  return chains;
}

const unknown = (link: ChainLink, age_ms: number | null = null, timestamp_utc: string | null = null): DabChain => ({
  link, origin: "SIMULATED", age_ms, timestamp_utc, state: null, uptime_s: null, ensemble: null,
  frames: null, alarms: null, restarts: null, stalls: null, processes: [], subchannels: [],
  multiplex_updates: null, multiplex_refused: null, destinations: [], network: null,
});

/** The text of a regular file of at most CHAIN_FILE_MAX bytes; null when it is larger. Throws when it cannot be read. */
export function readBounded(path: string): string | null {
  // Without blocking, so that a pipe named by mistake does not stop the server.
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(handle).isFile()) throw new Error("not a file");
    const buffer = Buffer.alloc(CHAIN_FILE_MAX + 1);
    let length = 0;
    while (length < buffer.length) {
      const got = readSync(handle, buffer, length, buffer.length - length, length);
      if (got === 0) break;
      length += got;
    }
    return length > CHAIN_FILE_MAX ? null : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(handle);
  }
}

class Invalid extends Error {}

const object = (value: unknown): Document => {
  if (!isObject(value)) throw new Invalid();
  return value;
};
const list = (value: unknown, max: number): Document[] => {
  if (!Array.isArray(value) || value.length > max) throw new Invalid();
  return value.map(object);
};
const count = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Invalid();
  return value;
};
/** A figure that may not be there; one of another kind spoils the file. */
const optional = <T>(value: unknown, read: (given: unknown) => T): T | null => (value === null || value === undefined ? null : read(value));
const seconds = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Invalid();
  return value;
};
const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T => {
  if (!allowed.includes(value as T)) throw new Invalid();
  return value as T;
};
const text = (value: unknown, max: number): string => {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Invalid();
  return value;
};
const ident = (value: unknown): number => {
  const id = count(value);
  if (id > SUBCHANNEL_MAX) throw new Invalid();
  return id;
};

const flag = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw new Invalid();
  return value;
};
const level = (value: unknown): number => {
  const sample = count(value);
  if (sample > LEVEL_MAX) throw new Invalid();
  return sample;
};
/** The reason of the multiplexer, shortened and without control characters; empty is none. */
const reason = (value: unknown): string | null => {
  if (typeof value !== "string") throw new Invalid();
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200) || null;
};

const destination = (item: Document): ChainDestination => ({
  id: count(item.destination),
  kind: oneOf(DESTINATION_KINDS, item.kind),
  enabled: flag(item.enabled),
  packets: optional(item.packets, count),
  errors: optional(item.errors, count),
  connected: optional(item.connected, flag),
  connections: optional(item.connections, count),
  discarded: optional(item.discarded, count),
});

const network = (document: Document): ChainNetworkSettings => ({
  zmq_enabled: flag(document.zmq_enabled),
  watch_multiplex: flag(document.watch_multiplex),
  inputs: list(document.inputs, SUBCHANNEL_MAX + 1).map((item) => ({ subchannel: ident(item.subchannel), address: text(item.address, 64), port: count(item.port) })),
  destinations: list(document.destinations, DESTINATION_MAX).map((item) => ({
    id: count(item.id), kind: oneOf(DESTINATION_KINDS, item.kind), address: text(item.address, 64), port: count(item.port),
    pft: flag(item.pft), fec: optional(item.fec, count), enabled: flag(item.enabled),
  })),
});

const decibels = (value: unknown): number[] => {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) throw new Invalid();
  return [...value as number[]];
};
const audio = (item: Document): ChainAudio => ({
  state: oneOf(AUDIO_STATES, item.state),
  restarts: optional(item.restarts, count),
  starved_frames: optional(item.starved_frames, count),
  level: optional(item.level, (given) => {
    const meter = object(given);
    if (!Array.isArray(meter.clip) || meter.clip.length !== 2) throw new Invalid();
    return {
      peak_dbfs: decibels(meter.peak_dbfs), rms_dbfs: decibels(meter.rms_dbfs), hold_dbfs: decibels(meter.hold_dbfs),
      clip: meter.clip.map(flag), silent: flag(meter.silent), silent_s: count(meter.silent_s),
      ...(meter.stereo_fault === undefined ? {} : { stereo_fault: optional(meter.stereo_fault, (value) => oneOf(STEREO_FAULTS, value)) }),
    };
  }),
  ...(item.backup === undefined || item.backup === null ? {} : {
    backup: { active: flag(object(item.backup).active), switches: optional(object(item.backup).switches, count) },
  }),
});
const mode = (codec: ChainCodec, value: unknown): string => oneOf(CHANNEL_MODES[codec] as readonly string[], value);
const seconds3600 = (value: unknown): number => {
  const found = count(value);
  if (found > BACKUP_SECONDS_MAX) throw new Invalid();
  return found;
};
const packetsSetting = (item: Document): ChainAudioSetting => ({
  subchannel: ident(item.subchannel), codec: "packets", input: null, channel_mode: null, sbr: false, silence_after_s: null,
  tls_verify: false, chosen: flag(item.chosen),
  packets: list(item.packets, PACKETS_MAX).map((entry) => {
    const address = count(entry.address);
    if (address < 1 || address > PACKET_ADDRESS_MAX) throw new Invalid();
    return { address, input: text(entry.input, INPUT_MAX + 256) };
  }),
});
const audioSetting = (item: Document): ChainAudioSetting => {
  if (item.codec === "packets") return packetsSetting(item);
  const codec = oneOf(CODECS, item.codec);
  return {
    subchannel: ident(item.subchannel), codec, input: text(item.input, INPUT_MAX + 256),
    channel_mode: optional(item.channel_mode, (value) => mode(codec, value)), sbr: flag(item.sbr),
    silence_after_s: optional(item.silence_after_s, count), tls_verify: flag(item.tls_verify), chosen: flag(item.chosen),
    ...(item.psy_model === undefined || item.psy_model === null ? {} : { psy_model: oneOf(PSY_MODELS, item.psy_model) }),
    ...(item.resample === undefined || item.resample === null ? {} : { resample: flag(item.resample) }),
    ...(item.input_rate === undefined || item.input_rate === null ? {} : { input_rate: count(item.input_rate) }),
    ...(item.input_backup === undefined || item.input_backup === null ? {} : { input_backup: text(item.input_backup, INPUT_MAX + 256) }),
    ...(item.backup_after_s === undefined || item.backup_after_s === null ? {} : { backup_after_s: seconds3600(item.backup_after_s) }),
    ...(item.backup_return_s === undefined || item.backup_return_s === null ? {} : { backup_return_s: seconds3600(item.backup_return_s) }),
    ...(item.stereo_alarm_after_s === undefined || item.stereo_alarm_after_s === null
      ? {} : { stereo_alarm_after_s: seconds3600(item.stereo_alarm_after_s) }),
  };
};

function figures(document: Document): Omit<DabChain, "link" | "origin" | "age_ms" | "timestamp_utc"> {
  const processes = list(document.processes, PROCESS_MAX).map((item): ChainProcess => ({
    name: text(item.name, 32),
    state: oneOf(PROCESS_STATES, item.state),
    restarts: count(item.restarts),
    stalls: count(item.stalls),
    last_exit: optional(item.last_exit, (code) => {
      if (!Number.isSafeInteger(code)) throw new Invalid();
      return code as number;
    }),
    uptime_s: optional(item.uptime_s, seconds),
  }));

  const subchannels = new Map<number, ChainSubchannel>();
  const subchannel = (id: number): ChainSubchannel => {
    let found = subchannels.get(id);
    if (found === undefined) {
      found = { id, source: null, bitrate_kbps: null, input_state: null, underruns: null, encoder_frames: null, level_left: null, level_right: null };
      subchannels.set(id, found);
    }
    return found;
  };
  for (const item of list(document.sources, SUBCHANNEL_MAX + 1)) {
    const found = subchannel(ident(item.subchannel));
    found.source = oneOf(SOURCES, item.source);
    found.bitrate_kbps = optional(item.bitrate_kbps, count);
    if (item.codec !== undefined) {
      const codec = oneOf(CODECS, item.codec);
      found.codec = codec;
      found.input_kind = oneOf(INPUT_KINDS, item.input);
      found.channel_mode = optional(item.channel_mode, (value) => mode(codec, value));
      found.audio = audio(object(item.audio));
    }
  }
  // null: the multiplexer has not written its state, or is not running.
  const mux = optional(document.mux, object);
  for (const item of mux === null ? [] : list(mux.inputs, SUBCHANNEL_MAX + 1)) {
    const found = subchannel(ident(item.subchannel));
    found.input_state = oneOf(INPUT_STATES, item.state);
    found.underruns = count(item.underruns);
    found.level_left = optional(item.level_left, level);
    found.level_right = optional(item.level_right, level);
  }
  for (const item of list(document.encoders, SUBCHANNEL_MAX + 1)) {
    const found = subchannel(ident(item.subchannel));
    const status = optional(item.status, object);
    found.encoder_frames = status === null ? null : count(status.frames);
  }

  // Not written by an older service.
  const ensemble = optional(document.ensemble, object);
  const label = (value: unknown) => optional(value, (given) => text(given, 64));
  return {
    state: oneOf(STATES, document.state),
    uptime_s: seconds(document.uptime_s),
    ensemble: ensemble === null ? null : { eid: label(ensemble.eid), label: label(ensemble.label), short_label: label(ensemble.short_label) },
    frames: mux === null ? null : count(mux.frames),
    alarms: mux === null ? null : count(mux.alarms),
    restarts: processes.reduce((total, item) => total + item.restarts, 0),
    stalls: processes.reduce((total, item) => total + item.stalls, 0),
    processes,
    subchannels: [...subchannels.values()].sort((a, b) => a.id - b.id),
    multiplex_updates: mux === null ? null : optional(mux.multiplex_updates, count),
    multiplex_refused: mux === null ? null : optional(mux.multiplex_refused, reason),
    destinations: mux === null || mux.destinations === undefined ? [] : list(mux.destinations, DESTINATION_MAX).map(destination),
    network: optional(document.network, (value) => network(object(value))),
    ...(document.audio_settings === undefined ? {} : { audio_settings: list(document.audio_settings, SUBCHANNEL_MAX + 1).map(audioSetting) }),
  };
}

type Loaded = { link: "ok"; document: Document; age_ms: number; timestamp_utc: string } | { link: Exclude<ChainLink, "ok">; age_ms: number | null; timestamp_utc: string | null };

/** The statistics file as it is now, checked as far as who wrote it and when. */
function load(config: DabChainConfig, clock: Clock): Loaded {
  const not = (link: Exclude<ChainLink, "ok">, age_ms: number | null = null, timestamp_utc: string | null = null): Loaded => ({ link, age_ms, timestamp_utc });
  let raw: string | null;
  try {
    raw = readBounded(config.file);
  } catch {
    return not("unreadable");
  }
  if (raw === null) return not("invalid");
  try {
    const document = object(JSON.parse(raw));
    if (document.service !== "synwave-chain" || document.origin !== "SIMULATED") return not("invalid");
    if (typeof document.schema_version !== "string" || !/^1\.[0-9]{1,4}$/.test(document.schema_version)) return not("invalid");
    const written = text(document.timestamp, 40);
    const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|\+00:00)$/.test(written) ? Date.parse(written) : NaN;
    if (Number.isNaN(at)) return not("invalid");
    const age = clock.wall().getTime() - at;
    // A time well ahead of this clock says nothing about how old the file is.
    if (age < -AHEAD_MS) return not("invalid");
    const age_ms = Math.max(0, Math.round(age));
    const timestamp_utc = new Date(at).toISOString();
    if (age_ms > config.staleMs) return not("stale", age_ms, timestamp_utc);
    return { link: "ok", document, age_ms, timestamp_utc };
  } catch {
    return not("invalid");
  }
}

/** Reads the file anew at every call, so what is shown is what the file says now. */
export function readDabChain(config: DabChainConfig, clock: Clock): DabChain {
  const found = load(config, clock);
  if (found.link !== "ok") return unknown(found.link, found.age_ms, found.timestamp_utc);
  try {
    return { link: "ok", origin: "SIMULATED", age_ms: found.age_ms, timestamp_utc: found.timestamp_utc, ...figures(found.document) };
  } catch {
    return unknown("invalid");
  }
}

const APPLY_STATES = ["idle", "applying", "applied", "rejected", "rolled_back"] as const;

export interface ChainApply {
  request_id: string | null;
  action: "apply" | "revert" | null;
  state: (typeof APPLY_STATES)[number];
  detail: string;
  revision: string | null;
  can_revert: boolean;
  takes_network: boolean;
  takes_sources: boolean;
  /** The optional fields of a source this service takes. */
  source_fields: string[];
}

/** What the service says about configurations handed to it; null when it takes none or nothing can be known. */
export function readDabApply(config: DabChainConfig, clock: Clock): { link: ChainLink; apply: ChainApply | null } {
  const found = load(config, clock);
  if (found.link !== "ok") return { link: found.link, apply: null };
  try {
    const given = object(found.document.apply);
    const apply: ChainApply = {
      request_id: optional(given.request_id, (value) => text(value, 64)),
      action: optional(given.action, (value) => oneOf(["apply", "revert"] as const, value)),
      state: oneOf(APPLY_STATES, given.state),
      detail: text(given.detail, 200),
      revision: optional(given.revision, (value) => text(value, 64)),
      can_revert: given.can_revert === true,
      takes_network: given.takes_network === true,
      takes_sources: given.takes_sources === true,
      source_fields: Array.isArray(given.source_fields) ? SOURCE_FIELDS.filter((name) => (given.source_fields as unknown[]).includes(name)) : [],
    };
    return { link: "ok", apply };
  } catch {
    return { link: "ok", apply: null };
  }
}

/** Whether the multiplexer is changing its organisation while running (`reconfiguration`), as it says itself. */
export function readDabReconfiguration(config: DabChainConfig, clock: Clock): { reconfiguring: boolean | null; reconfigurations: number | null } {
  const found = load(config, clock);
  const mux = found.link === "ok" && isObject(found.document.mux) ? found.document.mux : {};
  return {
    reconfiguring: typeof mux.reconfiguring === "boolean" ? mux.reconfiguring : null,
    reconfigurations: typeof mux.reconfigurations === "number" && Number.isSafeInteger(mux.reconfigurations) && mux.reconfigurations >= 0 ? mux.reconfigurations : null,
  };
}
