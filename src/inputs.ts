// =============================================================================
// SYNWAVE - src/inputs.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The programs of the unit (FM stations and DAB ensembles), the content streams
// that feed them, the emergency file of each one and the network input modules.
// It is a model: no stream is opened, no file is read and nothing is played.
// It is given a clock, pretend inputs and a way to announce events, and nothing
// else: it cannot arm, enable or mute the transmitter.
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const PROGRAMS_MAX = 16;
export const STREAMS_MAX = 32;
export const PROGRAM_KINDS = ["fm", "dab"] as const;
export const STREAM_KINDS = ["rtp", "aes67", "srt", "icecast", "mpx", "edi", "eti"] as const;
export const SELECTIONS = ["auto", "primary", "backup", "emergency"] as const;
export const MODULE_TYPES = ["mpx", "aes3", "analog"] as const;

export type ProgramKind = (typeof PROGRAM_KINDS)[number];
export type StreamKind = (typeof STREAM_KINDS)[number];
export type Selection = (typeof SELECTIONS)[number];
export type ModuleType = (typeof MODULE_TYPES)[number];

/** What each kind of program can be fed with and what its emergency file may be. */
const FEEDS: Record<ProgramKind, readonly StreamKind[]> = { fm: ["rtp", "aes67", "srt", "icecast", "mpx"], dab: ["edi", "eti"] };
const FILE_FORMATS: Record<ProgramKind, readonly string[]> = { fm: ["wav", "flac"], dab: ["eti"] };

export interface Program {
  id: string;
  name: string;
  kind: ProgramKind;
  /** Identifiers of streams; null while none is set. */
  primary: string | null;
  backup: string | null;
}

export interface Stream {
  id: string;
  name: string;
  kind: StreamKind;
  address: string;
  port: number | null;
  /** The network input module that sends it, or null for a stream from elsewhere. */
  module_id: string | null;
}

/** What is said about the file; the file itself is not kept by this server. */
export interface EmergencyFile {
  name: string;
  format: string;
  duration_s: number;
  size_bytes: number;
  sha256: string;
}

export interface InputModule {
  id: string;
  type: ModuleType;
  serial: string;
  fingerprint: string;
}

export interface InputsDocument {
  version: 1;
  revision: number;
  programs: Program[];
  streams: Stream[];
  selections: Record<string, Selection>;
  emergency: Record<string, EmergencyFile>;
  authorized: InputModule[];
}

export interface Problem {
  field: string;
  problem: string;
}

/** What the pretend inputs say; a test changes it. Real receivers do not exist yet. */
export class SimulatedInputs {
  /** Streams that are not arriving. */
  readonly lost = new Set<string>();
  /** The modules that announce themselves on the network. */
  modules: InputModule[] = [
    { id: "module-mpx", type: "mpx", serial: "SIM-MPX-1", fingerprint: "1".repeat(64) },
    { id: "module-aes3", type: "aes3", serial: "SIM-AES3-1", fingerprint: "2".repeat(64) },
    { id: "module-analog", type: "analog", serial: "SIM-ANALOG-1", fingerprint: "3".repeat(64) },
  ];
}

type Announce = (type: "INPUTS_CHANGED" | "PROGRAM_SOURCE_CHANGED", payload: Record<string, unknown>) => void;

const ID = /^[A-Za-z0-9._-]{1,64}$/;
/** Printable ASCII. */
const TEXT = /^[ -~]{1,64}$/;
/** A host name or an address, never a URL with a user in it. */
const HOST = /^[A-Za-z0-9._:\-[\]]{1,128}$/;

type Report = (field: string, problem: string) => void;

function collector(): { problems: Problem[]; report: Report } {
  const problems: Problem[] = [];
  return {
    problems,
    report: (field, problem) => {
      if (problems.length < 20) problems.push({ field, problem });
    },
  };
}

function known(value: Record<string, unknown>, fields: readonly string[], where: string, report: Report): void {
  for (const key of Object.keys(value)) if (!fields.includes(key)) report(`${where}.${key.slice(0, 64)}`, "is not a field");
}

/** A list of at most `max` objects with different identifiers, each read by `read`. */
function listOf<T extends { id: string }>(value: unknown, name: string, max: number, fields: readonly string[], report: Report,
  read: (item: Record<string, unknown>, where: string) => T): T[] {
  if (!Array.isArray(value) || value.length > max) {
    report(name, `must be a list of at most ${max}`);
    return [];
  }
  const seen = new Set<string>();
  return value.flatMap((item: unknown, index) => {
    const where = `${name}[${index}]`;
    if (!isObject(item)) {
      report(where, "must be an object");
      return [];
    }
    known(item, fields, where, report);
    if (typeof item.id !== "string" || !ID.test(item.id)) report(`${where}.id`, "must be 1 to 64 letters, digits, dots, hyphens or underscores");
    else if (seen.has(item.id)) report(`${where}.id`, "is used twice");
    else seen.add(item.id);
    if (typeof item.name !== "string" || !TEXT.test(item.name)) report(`${where}.name`, "must be 1 to 64 characters of ASCII");
    return [read(item, where)];
  });
}

export function parsePrograms(value: unknown, report: Report): Program[] {
  return listOf<Program>(value, "programs", PROGRAMS_MAX, ["id", "name", "kind", "primary", "backup"], report, (item, where) => {
    if (!PROGRAM_KINDS.includes(item.kind as ProgramKind)) report(`${where}.kind`, `must be one of ${PROGRAM_KINDS.join(", ")}`);
    const source = (key: "primary" | "backup") => {
      const id = item[key];
      if (id === null || id === undefined) return null;
      if (typeof id !== "string" || !ID.test(id)) report(`${where}.${key}`, "must be the identifier of a stream or null");
      return id as string;
    };
    const primary = source("primary");
    const backup = source("backup");
    if (primary !== null && primary === backup) report(`${where}.backup`, "must be another stream than the primary one");
    return { id: item.id as string, name: item.name as string, kind: item.kind as ProgramKind, primary, backup };
  });
}

export function parseStreams(value: unknown, report: Report): Stream[] {
  return listOf<Stream>(value, "streams", STREAMS_MAX, ["id", "name", "kind", "address", "port", "module_id"], report, (item, where) => {
    if (!STREAM_KINDS.includes(item.kind as StreamKind)) report(`${where}.kind`, `must be one of ${STREAM_KINDS.join(", ")}`);
    if (typeof item.address !== "string" || !HOST.test(item.address)) report(`${where}.address`, "must be a host name or an address");
    const port = item.port ?? null;
    if (port !== null && !(typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535)) {
      report(`${where}.port`, "must be a whole number from 1 to 65535 or null");
    }
    const module = item.module_id ?? null;
    if (module !== null && (typeof module !== "string" || !ID.test(module))) report(`${where}.module_id`, "must be the identifier of a module or null");
    return {
      id: item.id as string, name: item.name as string, kind: item.kind as StreamKind, address: item.address as string,
      port: port as number | null, module_id: module as string | null,
    };
  });
}

/** Each source of each program has to be a stream of a kind that can feed it. */
function checkSources(programs: Program[], streams: Stream[], report: Report): void {
  const byId = new Map(streams.map((stream) => [stream.id, stream]));
  for (const program of programs) {
    for (const key of ["primary", "backup"] as const) {
      const id = program[key];
      if (id === null) continue;
      const stream = byId.get(id);
      if (stream === undefined) report(`${program.id}.${key}`, "names a stream that is not there");
      else if (!FEEDS[program.kind]?.includes(stream.kind)) report(`${program.id}.${key}`, `a ${stream.kind} stream cannot feed a ${program.kind} program`);
    }
  }
}

function parseEmergencyFile(value: unknown, kind: ProgramKind, report: Report): EmergencyFile {
  const file = isObject(value) ? value : {};
  if (!isObject(value)) report("file", "must be an object or null");
  known(file, ["name", "format", "duration_s", "size_bytes", "sha256"], "file", report);
  if (typeof file.name !== "string" || !TEXT.test(file.name)) report("file.name", "must be 1 to 64 characters of ASCII");
  if (typeof file.format !== "string" || !FILE_FORMATS[kind].includes(file.format)) {
    report("file.format", `for a ${kind} program it must be ${FILE_FORMATS[kind].join(" or ")}`);
  }
  for (const key of ["duration_s", "size_bytes"]) {
    const number = file[key];
    if (!(typeof number === "number" && Number.isSafeInteger(number) && number >= 1)) report(`file.${key}`, "must be a whole number from 1");
  }
  if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) report("file.sha256", "must be 64 hexadecimal digits in lower case");
  return {
    name: file.name as string, format: file.format as string, duration_s: file.duration_s as number,
    size_bytes: file.size_bytes as number, sha256: file.sha256 as string,
  };
}

/** A saved document that is not understood is refused whole. */
export function parseInputsDocument(value: unknown): InputsDocument {
  const fail = () => new Error("the saved inputs are not understood");
  if (!isObject(value) || value.version !== 1 || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 ||
    !isObject(value.selections) || !isObject(value.emergency) || !Array.isArray(value.authorized)) throw fail();
  const { problems, report } = collector();
  const programs = parsePrograms(value.programs, report);
  const streams = parseStreams(value.streams, report);
  checkSources(programs, streams, report);
  const selections: InputsDocument["selections"] = {};
  const emergency: InputsDocument["emergency"] = {};
  for (const program of programs) {
    const selected = Object.hasOwn(value.selections, program.id) ? value.selections[program.id] : undefined;
    if (SELECTIONS.includes(selected as Selection)) selections[program.id] = selected as Selection;
    if (Object.hasOwn(value.emergency, program.id)) emergency[program.id] = parseEmergencyFile(value.emergency[program.id], program.kind, report);
  }
  const authorized = value.authorized.map((item: unknown) => {
    if (!isObject(item) || typeof item.id !== "string" || !MODULE_TYPES.includes(item.type as ModuleType) ||
      typeof item.serial !== "string" || typeof item.fingerprint !== "string") throw fail();
    return { id: item.id, type: item.type as ModuleType, serial: item.serial, fingerprint: item.fingerprint };
  });
  if (problems.length > 0) throw fail();
  return { version: 1, revision: value.revision as number, programs, streams, selections, emergency, authorized };
}

const refused = (problems: Problem[]) => new ApiError("INVALID_SCHEMA", "The inputs are not valid.", { problems });

const EMPTY: InputsDocument = { version: 1, revision: 0, programs: [], streams: [], selections: {}, emergency: {}, authorized: [] };

export class InputsService {
  private state: InputsDocument = structuredClone(EMPTY);
  saveFailed = false;
  /** True when there was a saved document and it could not be used; the file is kept aside. */
  readonly loadFailed: boolean = false;
  private readonly file: JsonFile | null;
  private readonly source: SimulatedInputs;
  private readonly announce: Announce;
  private readonly scheduled: () => string | null;
  private readonly warned: () => boolean;
  private readonly chosen = new Map<string, string>();

  /** `scheduled`: the audio source the programme in force names, only to be shown. */
  constructor(clock: Clock, source: SimulatedInputs, dataDir: string, announce: Announce, scheduled: () => string | null,
    warned: () => boolean = () => false) {
    this.warned = warned;
    this.source = source;
    this.announce = announce;
    this.scheduled = scheduled;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "inputs.json");
    if (this.file === null) return;
    try {
      const saved = this.file.read();
      if (saved !== null) this.state = parseInputsDocument(saved);
    } catch (error) {
      console.error("the saved inputs cannot be used:", (error as Error).message);
      this.file.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  get revision(): number {
    return this.state.revision;
  }

  document(): InputsDocument {
    return structuredClone(this.state);
  }

  private save(): void {
    if (this.file === null) return;
    try {
      this.file.write(this.state);
      this.saveFailed = false;
    } catch (error) {
      if (!this.saveFailed) console.error("the inputs cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }

  private moduleStatus(id: string): "authorized" | "new" | "missing" {
    const seen = this.source.modules.find((module) => module.id === id);
    if (seen === undefined) return "missing";
    // Another key, type or serial makes it a module nobody has authorised.
    const same = this.state.authorized.some((module) => module.id === id && module.fingerprint === seen.fingerprint &&
      module.type === seen.type && module.serial === seen.serial);
    return same ? "authorized" : "new";
  }

  private streamState(stream: Stream): "ok" | "lost" | "blocked" {
    if (stream.module_id !== null) {
      const status = this.moduleStatus(stream.module_id);
      // Data of a module that is not authorised is not used.
      if (status !== "authorized") return status === "new" ? "blocked" : "lost";
    }
    return this.source.lost.has(stream.id) ? "lost" : "ok";
  }

  /** What the rules choose for a program: its source while it arrives, the emergency file when none does. */
  private programView(program: Program) {
    const selected = this.state.selections[program.id] ?? "auto";
    const file = this.state.emergency[program.id] ?? null;
    const good = (key: "primary" | "backup") => {
      const stream = this.state.streams.find((item) => item.id === program[key]);
      return stream !== undefined && this.streamState(stream) === "ok";
    };
    const order = selected === "auto" ? (["primary", "backup"] as const) : selected === "emergency" ? [] : [selected];
    // An emergency warning with audio puts the file on; a program without one keeps what it had. The selection is kept.
    const source = this.warned() && file !== null ? "emergency" : order.find(good) ?? (file === null ? "none" : "emergency");
    const warnings: string[] = [];
    if (file === null) warnings.push("NO_EMERGENCY_FILE");
    if (source === "backup") warnings.push("ON_BACKUP");
    if (source === "emergency") warnings.push("ON_EMERGENCY");
    if (source === "none") warnings.push("NOTHING_TO_PLAY");
    return { ...program, selected, source, emergency_file: file !== null, warnings };
  }

  private find(id: string): Program {
    const program = this.state.programs.find((item) => item.id === id);
    if (program === undefined) throw new ApiError("NOT_FOUND");
    return program;
  }

  view() {
    return {
      revision: this.state.revision,
      scheduled_audio_source: this.scheduled(),
      programs: this.state.programs.map((program) => this.programView(program)),
    };
  }

  program(id: string) {
    return this.programView(this.find(id));
  }

  streams() {
    return {
      revision: this.state.revision,
      streams: this.state.streams.map((stream) => ({ ...stream, state: this.streamState(stream) })),
    };
  }

  /** Every module that is seen or was authorised. */
  modules() {
    const seen = new Map(this.source.modules.map((module) => [module.id, module]));
    for (const module of this.state.authorized) if (!seen.has(module.id)) seen.set(module.id, module);
    return { modules: [...seen.values()].map((module) => ({ ...module, status: this.moduleStatus(module.id) })) };
  }

  /** Called with every reading: says which program changed the source it would use. */
  tick(): void {
    const present = new Set<string>();
    for (const program of this.state.programs) {
      present.add(program.id);
      const { source } = this.programView(program);
      const before = this.chosen.get(program.id);
      this.chosen.set(program.id, source);
      if (before !== undefined && before !== source) this.announce("PROGRAM_SOURCE_CHANGED", { program_id: program.id, source, before });
    }
    for (const id of this.chosen.keys()) if (!present.has(id)) this.chosen.delete(id);
  }

  private changed(): void {
    this.save();
    this.announce("INPUTS_CHANGED", { revision: this.state.revision });
    this.tick();
  }

  /** Replaces the whole list of programs or of streams; it has to be built on the revision in force. */
  private replace(baseRevision: unknown, programs: Program[], streams: Stream[], problems: Problem[], report: Report): void {
    if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision) || baseRevision < 0) {
      throw new ApiError("INVALID_SCHEMA", "base_revision must be a whole number.");
    }
    if (problems.length === 0) checkSources(programs, streams, report);
    if (problems.length > 0) throw refused(problems);
    if (baseRevision !== this.state.revision) throw new ApiError("STALE_REVISION", "The request was built on older inputs.");
    const selections: InputsDocument["selections"] = {};
    const emergency: InputsDocument["emergency"] = {};
    for (const program of programs) {
      const before = this.state.programs.find((item) => item.id === program.id);
      // A program that changes its kind starts over: its file and choice were for the other one.
      if (before?.kind !== program.kind) continue;
      const selected = this.state.selections[program.id];
      const file = this.state.emergency[program.id];
      if (selected !== undefined) selections[program.id] = selected;
      if (file !== undefined) emergency[program.id] = file;
    }
    Object.assign(this.state, { programs, streams, selections, emergency, revision: this.state.revision + 1 });
    this.changed();
  }

  setPrograms(baseRevision: unknown, value: unknown) {
    const { problems, report } = collector();
    this.replace(baseRevision, parsePrograms(value, report), this.state.streams, problems, report);
    return this.view();
  }

  setStreams(baseRevision: unknown, value: unknown) {
    const { problems, report } = collector();
    this.replace(baseRevision, this.state.programs, parseStreams(value, report), problems, report);
    return this.streams();
  }

  /** The choice of a person; "auto" goes back to the rules. A source that fails still ends in the emergency file. */
  select(id: string, value: unknown) {
    const program = this.find(id);
    if (!SELECTIONS.includes(value as Selection)) throw new ApiError("INVALID_SCHEMA", `source must be one of ${SELECTIONS.join(", ")}.`);
    const selected = value as Selection;
    if ((selected === "primary" || selected === "backup") && program[selected] === null) {
      throw new ApiError("INVALID_STATE", "The program has no such source.");
    }
    if (selected === "emergency" && this.state.emergency[id] === undefined) throw new ApiError("INVALID_STATE", "There is no emergency file.");
    this.state.selections = { ...this.state.selections, [id]: selected };
    this.changed();
    return this.program(id);
  }

  emergencyFile(id: string) {
    this.find(id);
    return { program_id: id, file: this.state.emergency[id] ?? null };
  }

  /** Registers what the file is, or forgets it with null. A description that does not pass leaves the one in force. */
  setEmergencyFile(id: string, value: unknown) {
    const program = this.find(id);
    const emergency = { ...this.state.emergency };
    if (value === null) {
      delete emergency[id];
    } else {
      const { problems, report } = collector();
      const file = parseEmergencyFile(value, program.kind, report);
      if (problems.length > 0) throw refused(problems);
      emergency[id] = file;
    }
    this.state.emergency = emergency;
    this.changed();
    return this.emergencyFile(id);
  }

  /** The fingerprint the person saw has to be the one the module shows now. */
  authorize(id: string, fingerprint: unknown) {
    const seen = this.source.modules.find((module) => module.id === id);
    if (seen === undefined) throw new ApiError("NOT_FOUND");
    if (typeof fingerprint !== "string") throw new ApiError("INVALID_SCHEMA", "fingerprint must be a text.");
    if (fingerprint !== seen.fingerprint) throw new ApiError("INVALID_STATE", "The module shows another fingerprint.");
    this.state.authorized = [...this.state.authorized.filter((module) => module.id !== id), { ...seen }];
    this.changed();
    return this.modules();
  }

  revoke(id: string) {
    if (!this.state.authorized.some((module) => module.id === id)) throw new ApiError("NOT_FOUND");
    this.state.authorized = this.state.authorized.filter((module) => module.id !== id);
    this.changed();
    return this.modules();
  }

  /** Takes the inputs of a backup, as a new revision. */
  restore(document: InputsDocument): void {
    this.state = { ...structuredClone(document), revision: Math.max(this.state.revision, document.revision) + 1 };
    this.changed();
  }
}
