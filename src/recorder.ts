// =============================================================================
// SYNWAVE - src/recorder.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The recorder of what goes on the air: synwave-recordd of SYNWAVE-MEDIA, asked
// through its local interface (docs/LOCAL_API.md there: one connection, one line
// of JSON asked and one answered). Off as shipped. What is recorded is set in the
// settings of the recorder; this server lists it, marks it, asks for an export,
// hands over its files and, when switched on, marks the alarms. Nothing here has
// a way to the transmitter.
import { lstatSync, realpathSync } from "node:fs";
import { connect } from "node:net";
import { join, sep } from "node:path";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";

export interface RecorderConfig {
  enabled: boolean;
  /** The local interface of synwave-recordd, on this computer; "" none. */
  address: string;
  port: number;
  /** Its recording folder, to hand over files; "" none are handed over. */
  folder: string;
  /** Alarms of ERROR and CRITICAL and emergency warnings are marked, so that what was recorded around them is kept. */
  markAlarms: boolean;
}

type Env = Record<string, string | undefined>;

export function recorderConfigFrom(env: Env): RecorderConfig {
  const flag = (name: string) => {
    const raw = env[name] ?? "";
    if (!["", "0", "1"].includes(raw)) throw new Error(`${name} must be 0 or 1`);
    return raw === "1";
  };
  const given = env.SYNWAVE_RECORDER_ADDRESS ?? "";
  const found = given === "" ? null : /^(127\.[0-9.]{5,11}|localhost):([0-9]{1,5})$/.exec(given);
  const port = Number(found?.[2] ?? 0);
  if (given !== "" && (found === null || port < 1 || port > 65535)) {
    throw new Error("SYNWAVE_RECORDER_ADDRESS must be a port of this computer, such as 127.0.0.1:9500");
  }
  return {
    enabled: flag("SYNWAVE_RECORDER"), address: found?.[1] ?? "", port, folder: env.SYNWAVE_RECORDER_DIR ?? "",
    markAlarms: flag("SYNWAVE_RECORDER_MARK_ALARMS"),
  };
}

export const STREAMS = ["audio", "eti", "edi"] as const;
const REPLY_MAX = 256 * 1024;
const TIMEOUT_MS = 3000;
const MARKS_WAITING = 50;
/** A segment of a day, or a file of an export. Nothing else can be named. */
const SEGMENT = /^(\d{4}-\d{2}-\d{2}\/\d{1,15}(\.\d{1,6})?_(audio|eti|edi)\.(opus|flac|wav|eti|edi)|export\/[A-Za-z0-9_-]{1,64}\/(manifest\.json|\d{4}-\d{2}-\d{2}_\d{1,15}(\.\d{1,6})?_(audio|eti|edi)\.(opus|flac|wav|eti|edi)))$/;

export interface Segment {
  file: string;
  stream: string;
  start_ms: number;
  end_ms: number | null;
  bytes: number;
  complete: boolean;
  marked: boolean;
}

export interface Mark {
  t_ms: number;
  source: string;
  text: string;
}

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
// eslint-disable-next-line no-control-regex
const word = (value: unknown, max = 200): string => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "");
/** The interface takes no escapes: what would need one is taken out. */
const plain = (value: string, max: number): string => value.replace(/[\p{Cc}\p{Cs}"\\]/gu, " ").slice(0, max);

const refused = (field: string, message: string) => new ApiError("INVALID_SCHEMA", message, { field });

/** A time of the query or of a body: whole milliseconds, or undefined. */
export function timeOf(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const found = typeof value === "string" && /^[0-9]{1,15}$/.test(value) ? Number(value) : value;
  if (typeof found !== "number" || !Number.isInteger(found) || found < 0 || found > 999_999_999_999_999) throw refused(name, `${name} is a time in milliseconds.`);
  return found;
}

export function streamOf(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (!STREAMS.includes(value as (typeof STREAMS)[number])) throw refused("stream", "stream is audio, eti or edi.");
  return value as string;
}

export class Recorder {
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** Marks that did not reach the recorder. */
  marksLost = 0;

  constructor(private readonly settings: () => RecorderConfig) {}

  private target(): RecorderConfig | null {
    const found = this.settings();
    return found.enabled && found.address !== "" ? found : null;
  }

  private talk(request: Record<string, string | number | undefined>): Promise<Record<string, unknown>> {
    const target = this.target();
    if (target === null) {
      return Promise.reject(new ApiError("INVALID_STATE", "The recorder is switched off.", { reason: "feature_off", feature: "recorder" }));
    }
    const line = `${JSON.stringify({ v: 1, ...request })}\n`;
    if (Buffer.byteLength(line) > 512) return Promise.reject(refused("request", "The request is too long."));
    const run = () => new Promise<Record<string, unknown>>((done, fail) => {
      let text = "";
      const socket = connect({ host: target.address, port: target.port });
      const end = (answer: unknown) => {
        clearTimeout(timer);
        socket.destroy();
        if (isObject(answer)) done(answer);
        else fail(new ApiError("BUSY", "The recorder does not answer.", { reason: "not_answering" }));
      };
      const timer = setTimeout(() => end(null), TIMEOUT_MS);
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(line));
      socket.on("error", () => end(null));
      socket.on("close", () => end(null));
      socket.on("data", (piece: string) => {
        text += piece;
        if (text.length > REPLY_MAX) return end(null);
        const at = text.indexOf("\n");
        if (at < 0) return;
        try {
          end(JSON.parse(text.slice(0, at)));
        } catch {
          end(null);
        }
      });
    });
    // The recorder takes one connection at a time.
    const turn = this.queue.then(run, run);
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  async view() {
    const { enabled, folder, markAlarms } = this.settings();
    const nothing = {
      enabled, link: "off" as "off" | "ok" | "unreachable", downloads: enabled && folder !== "", mark_alarms: markAlarms,
      marks_lost: this.marksLost, bytes: null as number | null, dropped_bytes: null as number | null, errors: null as number | null,
      stopped_no_space: null as boolean | null, marks: null as number | null, audio_codec: null as string | null,
      audio_fallback: null as boolean | null,
    };
    if (this.target() === null) return nothing;
    let answer: Record<string, unknown>;
    try {
      answer = await this.talk({ type: "status.get" });
    } catch {
      return { ...nothing, link: "unreachable" as const };
    }
    const truth = (value: unknown) => (typeof value === "boolean" ? value : null);
    return {
      ...nothing, link: "ok" as const, bytes: number(answer.bytes), dropped_bytes: number(answer.dropped_bytes), errors: number(answer.errors),
      stopped_no_space: truth(answer.stopped_no_space), marks: number(answer.marks), audio_codec: word(answer.audio_codec, 16) || null,
      audio_fallback: truth(answer.audio_fallback),
    };
  }

  private async page(type: "list.get" | "marks.get", from: number | undefined, to: number | undefined, stream?: string) {
    const answer = await this.talk({ type, from_ms: from, to_ms: to, stream });
    if (answer.status !== "completed" || !Array.isArray(answer.items)) throw new ApiError("BUSY", "The recorder did not answer the list.", { reason: "not_answering" });
    return { items: answer.items.filter(isObject).slice(0, 200), next_from_ms: number(answer.next_from_ms) };
  }

  async list(from?: number, to?: number, stream?: string): Promise<{ items: Segment[]; next_from_ms: number | null }> {
    const found = await this.page("list.get", from, to, stream);
    return {
      next_from_ms: found.next_from_ms,
      items: found.items.flatMap((item) => (typeof item.file !== "string" || !SEGMENT.test(item.file) || number(item.start_ms) === null ? [] : [{
        file: item.file, stream: word(item.stream, 16), start_ms: item.start_ms as number, end_ms: number(item.end_ms),
        bytes: number(item.bytes) ?? 0, complete: item.complete === true, marked: item.marked === true,
      }])),
    };
  }

  async marks(from?: number, to?: number): Promise<{ items: Mark[]; next_from_ms: number | null }> {
    const found = await this.page("marks.get", from, to);
    return {
      next_from_ms: found.next_from_ms,
      items: found.items.flatMap((item) => (number(item.t_ms) === null ? [] : [{ t_ms: item.t_ms as number, source: word(item.source, 40), text: word(item.text) }])),
    };
  }

  private async order(request: Record<string, string | number | undefined>): Promise<void> {
    const answer = await this.talk(request);
    if (answer.status !== "completed") {
      throw new ApiError("INVALID_STATE", "The recorder refused the order.", { reason: "recorder_refused", detail: word(answer.reason) });
    }
  }

  async mark(text: unknown, at: number | undefined): Promise<void> {
    if (typeof text !== "string" || text.length < 1 || text.length > 80) throw refused("text", "text: 1 to 80 characters.");
    await this.order({ action: "mark", t_ms: at, text: plain(text, 80) });
  }

  async export(from: number | undefined, to: number | undefined, stream: string | undefined, name: unknown): Promise<void> {
    if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw refused("name", "name: letters, digits, hyphens and underscores.");
    await this.order({ action: "export", from_ms: from, to_ms: to, stream, name });
  }

  /** A mark of the server itself; it is never waited for and a full queue drops it. */
  note(text: string): void {
    if (this.target() === null || !this.settings().markAlarms) return;
    if (this.waiting >= MARKS_WAITING) {
      this.marksLost += 1;
      return;
    }
    this.waiting += 1;
    void this.order({ action: "mark", text: plain(text, 80) }).catch(() => (this.marksLost += 1)).finally(() => (this.waiting -= 1));
  }

  /** Resolves when what was on its way is over. */
  async settled(): Promise<void> {
    await this.queue;
  }

  /** The folder and the name inside it of a file that may be handed over. */
  file(name: unknown): { root: string; name: string } {
    const { enabled, folder } = this.settings();
    if (!enabled || folder === "") throw new ApiError("INVALID_STATE", "The files are not handed over.", { reason: "feature_off", feature: "recorder" });
    if (typeof name !== "string" || !SEGMENT.test(name)) throw refused("file", "file is one of the list.");
    try {
      const root = realpathSync(folder);
      const path = join(root, name);
      // A link could lead out of the folder.
      if (!lstatSync(path).isFile() || !realpathSync(path).startsWith(root + sep)) throw new Error("not a file of the folder");
      return { root, name };
    } catch {
      throw new ApiError("NOT_FOUND");
    }
  }
}
