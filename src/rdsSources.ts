// =============================================================================
// SYNWAVE - src/rdsSources.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Data from outside for the station name and the radio text: an MQTT topic, a
// JSON answer over HTTP, the title of an audio stream or a watched file.
// Everything that arrives is untrusted: it is bounded in size, read as text only
// and turned into the characters of RDS. An address of this computer or of an
// internal network, like a plain link, needs the administrator. A source only
// ever gives text: it cannot raise the traffic announcement or an alarm type.
import { lookup as resolve } from "node:dns/promises";
import { open, realpath, stat } from "node:fs/promises";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { join, sep } from "node:path";
import { connect, type IClientOptions, type MqttClient } from "mqtt";
import { ApiError } from "./errors.ts";
import { airable } from "./rds.ts";
import { fillPlaceholders } from "./rdsModes.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const SOURCE_TYPES = ["mqtt", "http", "stream", "file"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export const SOURCES_MAX = 8;
const ANSWER_MAX = 65_536;
const PAYLOAD_MAX = 4096;
const VALUE_MAX = 256;
const TIMEOUT_MS = 5000;

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  enabled: boolean;
  /** mqtt(s) of the broker, or http(s) of the answer or of the stream. */
  url: string;
  topic: string;
  /** Where the value is in a JSON answer, such as "now.title" or "songs.0". */
  path: string;
  /** Name of a file in the folder the administrator gave. */
  file: string;
  username: string;
  password: string;
  /** Says yes to a link without TLS. */
  insecure: boolean;
  ps_template: string;
  rt_template: string;
  /** Of two sources with a value, the higher one is used. */
  priority: number;
  refresh_s: number;
  max_age_s: number;
  /** Shown while the source has no fresh value; empty leaves the field to what is below. */
  fallback_ps: string;
  fallback_rt: string;
  blocked_words: string[];
  /** Plain text to change before showing it, in order; no expression is evaluated. */
  replacements: { from: string; to: string }[];
  /** Writes every word with a capital first, for data that comes all in capitals. */
  title_case: boolean;
}

export const NEW_SOURCE: Source = {
  id: "", name: "", type: "http", enabled: false, url: "", topic: "", path: "", file: "", username: "", password: "", insecure: false,
  ps_template: "", rt_template: "{artist} - {title}", priority: 1, refresh_s: 10, max_age_s: 60, fallback_ps: "", fallback_rt: "", blocked_words: [],
  replacements: [], title_case: false,
};

export interface SourcePolicy {
  /** Hosts allowed although they are internal. */
  hosts: string[];
  /** Folder of the file sources; "" for none. */
  folder: string;
}

/** Why a source gave nothing. */
export class SourceError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 96], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
  inside.addSubnet(net, bits, "ipv6");
}

/** Whether an address is not of the public internet. A mapped IPv4 address is judged by the IPv4 rules. */
export const isInternal = (address: string): boolean => inside.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

/** The address to connect to, so that the name cannot answer otherwise afterwards. */
async function allowedAddress(hostname: string, policy: SourcePolicy): Promise<{ address: string; family: number }> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const family = isIP(host);
  let found: { address: string; family: number }[];
  try {
    found = family !== 0 ? [{ address: host, family }] : await resolve(host, { all: true });
  } catch {
    throw new SourceError("unreachable");
  }
  const first = found[0];
  if (first === undefined) throw new SourceError("unreachable");
  if (!policy.hosts.includes(host) && found.some((item) => isInternal(item.address))) throw new SourceError("host_not_allowed");
  return first;
}

function address(source: Source): URL {
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    throw new SourceError("bad_address");
  }
  const secure = source.type === "mqtt" ? "mqtts:" : "https:";
  const plain = source.type === "mqtt" ? "mqtt:" : "http:";
  if (url.protocol !== secure && url.protocol !== plain) throw new SourceError("bad_address");
  if (url.protocol === plain && !source.insecure) throw new SourceError("tls_required");
  if (url.username !== "" || url.password !== "") throw new SourceError("bad_address");
  return url;
}

async function openHttp(source: Source, policy: SourcePolicy, headers: Record<string, string>): Promise<{ answer: IncomingMessage; sent: ClientRequest }> {
  const url = address(source);
  const target = await allowedAddress(url.hostname, policy);
  const pinned: LookupFunction = (_name, options, callback) => {
    if (options.all) (callback as unknown as (error: null, list: typeof target[]) => void)(null, [target]);
    else callback(null, target.address, target.family);
  };
  if (source.username !== "") headers.authorization = `Basic ${Buffer.from(`${source.username}:${source.password}`).toString("base64")}`;
  return new Promise((done, fail) => {
    const sent = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, { headers, lookup: pinned, signal: AbortSignal.timeout(TIMEOUT_MS), agent: false });
    sent.on("error", () => fail(new SourceError("unreachable")));
    sent.on("response", (answer) => {
      // A redirect is not followed: it could lead where the address may not.
      if (answer.statusCode !== 200) {
        sent.destroy();
        fail(new SourceError("refused"));
      } else done({ answer, sent });
    });
    sent.end();
  });
}

async function readHttp(source: Source, policy: SourcePolicy): Promise<string> {
  const { answer, sent } = await openHttp(source, policy, { accept: "application/json, text/plain" });
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for await (const part of answer as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > ANSWER_MAX) throw new SourceError("too_large");
      parts.push(part);
    }
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError("unreachable");
  } finally {
    sent.destroy();
  }
  return Buffer.concat(parts).toString("utf8");
}

/** The StreamTitle of the metadata an Icecast or Shoutcast server puts between the audio. */
async function readStream(source: Source, policy: SourcePolicy): Promise<string> {
  const { answer, sent } = await openHttp(source, policy, { "icy-metadata": "1" });
  try {
    const every = Number(answer.headers["icy-metaint"]);
    if (!Number.isInteger(every) || every < 1 || every > ANSWER_MAX) throw new SourceError("no_metadata");
    let pending = Buffer.alloc(0);
    let blocks = 0;
    let total = 0;
    for await (const part of answer as AsyncIterable<Buffer>) {
      total += part.length;
      pending = Buffer.concat([pending, part]);
      while (pending.length > every) {
        const length = (pending[every] as number) * 16;
        if (pending.length < every + 1 + length) break;
        const title = /StreamTitle='(.*?)';/s.exec(pending.subarray(every + 1, every + 1 + length).toString("utf8"))?.[1];
        if (title !== undefined) return title;
        pending = pending.subarray(every + 1 + length);
        blocks += 1;
      }
      if (blocks >= 3 || total > 4 * ANSWER_MAX) break;
    }
    throw new SourceError("no_metadata");
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError("unreachable");
  } finally {
    sent.destroy();
  }
}

/** A file of the given folder, and when it was written. */
async function readFile(source: Source, policy: SourcePolicy): Promise<{ text: string; at: number }> {
  if (policy.folder === "") throw new SourceError("no_folder");
  try {
    const folder = await realpath(policy.folder);
    const path = await realpath(join(folder, source.file));
    if (!path.startsWith(folder + sep)) throw new SourceError("unreadable");
    const facts = await stat(path);
    if (!facts.isFile()) throw new SourceError("unreadable");
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(PAYLOAD_MAX + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > PAYLOAD_MAX) throw new SourceError("too_large");
      return { text: buffer.subarray(0, bytesRead).toString("utf8"), at: facts.mtimeMs };
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError("unreadable");
  }
}

async function mqttClient(source: Source, policy: SourcePolicy, reconnect: number): Promise<MqttClient> {
  const url = address(source);
  const target = await allowedAddress(url.hostname, policy);
  const tls = url.protocol === "mqtts:";
  const options: IClientOptions & { servername?: string } = {
    protocol: tls ? "mqtts" : "mqtt", host: target.address, port: Number(url.port || (tls ? 8883 : 1883)),
    reconnectPeriod: reconnect, connectTimeout: TIMEOUT_MS,
    ...(tls && isIP(url.hostname) === 0 ? { servername: url.hostname } : {}),
    ...(source.username === "" ? {} : { username: source.username, password: source.password }),
  };
  const client = connect(options);
  client.on("error", () => {});
  client.on("connect", () => client.subscribe(source.topic));
  return client;
}

/** The first message of the topic, for a test of the source. */
async function readMqttOnce(source: Source, policy: SourcePolicy): Promise<string> {
  const client = await mqttClient(source, policy, 0);
  try {
    return await new Promise<string>((done, fail) => {
      const limit = setTimeout(() => fail(new SourceError("no_message")), TIMEOUT_MS);
      client.on("message", (_topic, payload) => {
        clearTimeout(limit);
        if (payload.length > PAYLOAD_MAX) fail(new SourceError("too_large"));
        else done(payload.toString("utf8"));
      });
      client.on("error", () => {
        clearTimeout(limit);
        fail(new SourceError("unreachable"));
      });
    });
  } finally {
    client.end(true);
  }
}

/** The part of a JSON text named by the path; without a path, the text as it is. */
export function pick(text: string, path: string): unknown {
  if (path === "") return text;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SourceError("not_json");
  }
  for (const step of path.split(".")) {
    if (Array.isArray(value) && /^\d{1,4}$/.test(step) && Number(step) < value.length) value = value[Number(step)];
    else if (isObject(value) && Object.hasOwn(value, step)) value = value[step];
    else throw new SourceError("path_not_found");
  }
  return value;
}

/** Text without control characters and blocked words, changed as the source says, bounded. */
function clean(value: unknown, source: Source): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  let text = String(value).slice(0, VALUE_MAX).replace(/\p{C}+/gu, " ");
  const change = (from: string, to: string) => {
    text = text.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"), () => to).slice(0, VALUE_MAX);
  };
  if (source.title_case) text = text.toLowerCase().replace(/(?<![\p{L}\p{N}'])\p{L}/gu, (letter) => letter.toUpperCase());
  for (const item of source.replacements) change(item.from, item.to);
  for (const word of source.blocked_words) change(word, "");
  return text.replace(/ {2,}/g, " ").trim();
}

export interface Shown {
  raw: string;
  ps: string;
  radiotext: string;
}

/** The value of a source put into its two templates. What the value holds is never read as a placeholder again. */
export function compose(source: Source, value: unknown, station: string, timeZone: string, now: number): Shown {
  const object = isObject(value) ? value : null;
  const whole = clean(object === null ? value : object.value ?? object.title, source);
  const split = whole.indexOf(" - ");
  const known: Record<string, string> = {
    value: whole,
    artist: object !== null ? clean(object.artist, source) : split < 0 ? "" : whole.slice(0, split),
    title: object !== null ? clean(object.title, source) : split < 0 ? whole : whole.slice(split + 3),
  };
  const raw = object === null ? whole : JSON.stringify(object).slice(0, VALUE_MAX);
  const fill = (template: string, max: number): string => {
    if (template === "" || (whole === "" && known.artist === "" && known.title === "")) return "";
    const text = template.split(/(\{(?:artist|title|value)\})/).map((part) => {
      const name = /^\{(artist|title|value)\}$/.exec(part)?.[1];
      return name === undefined ? fillPlaceholders(part, station, timeZone, now) : known[name] as string;
    }).join("");
    // A separator left over at an end, when a part is missing, goes.
    return airable(text.replace(/^[\s\-:|/]+|[\s\-:|/]+$/g, ""), max);
  };
  return { raw, ps: fill(source.ps_template, 8), radiotext: fill(source.rt_template, 64) };
}

const FIELDS = Object.keys(NEW_SOURCE);
const printable = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/\p{Cc}/u.test(value);

/** One source, or what is wrong with it. An empty password with `kept` keeps the stored one. */
export function parseSource(value: unknown, kept?: Source): { source: Source } | { problems: { field: string; problem: string }[] } {
  const problems: { field: string; problem: string }[] = [];
  const report = (field: string, problem: string) => problems.push({ field, problem });
  if (!isObject(value)) return { problems: [{ field: "source", problem: "must be an object" }] };
  const given: Record<string, unknown> = { ...NEW_SOURCE, ...value };
  delete given.has_password;
  for (const key of Object.keys(given)) if (!FIELDS.includes(key)) report(key.slice(0, 40), "is not a setting of a source");
  const text = (key: string, max: number) => {
    if (!printable(given[key], max)) report(key, `must be a text of at most ${max} characters`);
  };
  if (typeof given.id !== "string" || !/^[a-z0-9-]{1,32}$/.test(given.id)) report("id", "must be 1 to 32 of a to z, 0 to 9 and -");
  if (!(SOURCE_TYPES as readonly unknown[]).includes(given.type)) report("type", `must be one of ${SOURCE_TYPES.join(", ")}`);
  for (const key of ["enabled", "insecure"]) if (typeof given[key] !== "boolean") report(key, "must be true or false");
  text("name", 48);
  text("url", 512);
  text("topic", 256);
  text("path", 128);
  text("file", 128);
  text("username", 128);
  text("password", 256);
  text("ps_template", 64);
  text("rt_template", 128);
  text("fallback_ps", 8);
  text("fallback_rt", 64);
  for (const [key, min, max] of [["priority", 0, 9], ["refresh_s", 2, 3600], ["max_age_s", 5, 86_400]] as const) {
    const item = given[key];
    if (!(typeof item === "number" && Number.isInteger(item) && item >= min && item <= max)) report(key, `must be a whole number from ${min} to ${max}`);
  }
  const words = given.blocked_words;
  if (!Array.isArray(words) || words.length > 32 || !words.every((word) => printable(word, 32) && word.trim() !== "")) {
    report("blocked_words", "must list at most 32 words");
  }
  if (typeof given.title_case !== "boolean") report("title_case", "must be true or false");
  const changes = given.replacements;
  if (!Array.isArray(changes) || changes.length > 16 || !changes.every((item) => isObject(item) && Object.keys(item).length === 2 &&
    printable(item.from, 32) && item.from !== "" && printable(item.to, 32))) {
    report("replacements", "must list at most 16 changes, each with from and to");
  }
  if (problems.length > 0) return { problems };
  const source = given as unknown as Source;
  if (source.type === "file") {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(source.file)) report("file", "must be the name of a file, without folders");
  } else {
    try {
      address(source);
    } catch (error) {
      report("url", (error as SourceError).reason === "tls_required" ? "needs TLS, or insecure ticked" : "is not an address this source can use");
    }
  }
  if (source.type === "mqtt" && (source.topic === "" || /[#+]/.test(source.topic))) report("topic", "must name one topic, without wildcards");
  // A stored password only ever goes to the address it was given for.
  if (source.password === "" && kept !== undefined && source.username !== "" && kept.url === source.url && kept.type === source.type) {
    source.password = kept.password;
  }
  return problems.length > 0 ? { problems } : { source: structuredClone(source) };
}

interface State {
  value: unknown;
  /** When the value was made, in milliseconds of the wall clock. */
  at: number;
  error: string | null;
  tried: number;
  busy: boolean;
  client?: MqttClient;
}

export class RdsSources {
  revision = 0;
  sources: Source[] = [];
  saveFailed = false;
  readonly loadFailed: boolean = false;
  private readonly states = new Map<string, State>();
  private readonly clock: Clock;
  private readonly file: JsonFile | null;
  private readonly policy: SourcePolicy;

  constructor(clock: Clock, dataDir: string, policy: SourcePolicy) {
    this.clock = clock;
    this.policy = policy;
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "rds-sources.json");
    try {
      const saved = this.file?.read() ?? null;
      if (saved !== null) {
        if (!isObject(saved) || saved.version !== 1 || !Number.isSafeInteger(saved.revision) || !Array.isArray(saved.sources)) throw new Error("not understood");
        this.sources = saved.sources.map((item: unknown) => {
          const parsed = parseSource(item);
          if ("problems" in parsed) throw new Error("not understood");
          return parsed.source;
        });
        this.revision = saved.revision as number;
      }
    } catch {
      console.error("the saved RDS sources cannot be used");
      this.file?.setAside(clock.wall().getTime());
      this.loadFailed = true;
    }
  }

  /** What is configured and how each source is doing; a password is never given out. */
  view(station: string, timeZone: string) {
    const now = this.clock.wall().getTime();
    return {
      revision: this.revision,
      types: SOURCE_TYPES,
      sources: this.sources.map(({ password, ...source }) => {
        const state = this.states.get(source.id);
        const fresh = state !== undefined && state.at > 0 && now - state.at <= source.max_age_s * 1000;
        const shown = fresh ? compose({ ...source, password: "" }, state.value, station, timeZone, now) : null;
        return {
          ...source, has_password: password !== "",
          status: !source.enabled ? "off" : fresh ? "fresh" : state?.at ? "stale" : "waiting",
          error: state?.error ?? null, age_s: state?.at ? Math.max(0, Math.round((now - state.at) / 1000)) : null, shown,
        };
      }),
    };
  }

  replace(baseRevision: unknown, list: unknown): void {
    if (!Array.isArray(list) || list.length > SOURCES_MAX) throw new ApiError("INVALID_SCHEMA", `sources must list at most ${SOURCES_MAX} sources.`);
    const problems: { field: string; problem: string }[] = [];
    const sources: Source[] = [];
    list.forEach((item: unknown, index) => {
      const kept = isObject(item) ? this.sources.find((source) => source.id === item.id) : undefined;
      const parsed = parseSource(item, kept);
      if ("problems" in parsed) problems.push(...parsed.problems.map((found) => ({ ...found, field: `sources[${index}].${found.field}` })));
      else if (sources.some((source) => source.id === parsed.source.id)) problems.push({ field: `sources[${index}].id`, problem: "is repeated" });
      else sources.push(parsed.source);
    });
    if (problems.length > 0) throw new ApiError("INVALID_SCHEMA", "The sources are not valid.", { problems: problems.slice(0, 20) });
    if (baseRevision !== this.revision) throw new ApiError("STALE_REVISION", "The request was built on older sources.");
    this.stop();
    this.sources = sources;
    this.revision += 1;
    if (this.file === null) return;
    try {
      this.file.write({ version: 1, revision: this.revision, sources });
      this.saveFailed = false;
    } catch (error) {
      console.error("the RDS sources cannot be saved:", (error as Error).message);
      this.saveFailed = true;
    }
  }

  /** Reads a source once, as written, without saving it. */
  async test(value: unknown, station: string, timeZone: string): Promise<{ ok: boolean; error: string | null; shown: Shown | null }> {
    const kept = isObject(value) ? this.sources.find((source) => source.id === value.id) : undefined;
    const parsed = parseSource(value, kept);
    if ("problems" in parsed) throw new ApiError("INVALID_SCHEMA", "The source is not valid.", { problems: parsed.problems });
    const { source } = parsed;
    try {
      const got = source.type === "mqtt" ? { text: await readMqttOnce(source, this.policy) } : await this.read(source);
      const value = pick(got.text, source.path);
      return { ok: true, error: null, shown: compose(source, value, station, timeZone, this.clock.wall().getTime()) };
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      return { ok: false, error: error.reason, shown: null };
    }
  }

  private async read(source: Source): Promise<{ text: string; at?: number }> {
    if (source.type === "file") return readFile(source, this.policy);
    return { text: source.type === "stream" ? await readStream(source, this.policy) : await readHttp(source, this.policy) };
  }

  private state(id: string): State {
    let state = this.states.get(id);
    if (state === undefined) {
      state = { value: "", at: 0, error: null, tried: -Infinity, busy: false };
      this.states.set(id, state);
    }
    return state;
  }

  private take(source: Source, state: State, text: string, at: number): void {
    try {
      state.value = pick(text, source.path);
      state.at = at;
      state.error = null;
    } catch (error) {
      state.error = (error as SourceError).reason;
    }
  }

  /** Reads every enabled source that is due; a broker is connected once and then tells by itself. */
  async tick(): Promise<void> {
    const now = this.clock.mono();
    await Promise.all(this.sources.filter((source) => source.enabled).map(async (source) => {
      const state = this.state(source.id);
      if (state.busy || state.client !== undefined || now - state.tried < source.refresh_s * 1000) return;
      state.busy = true;
      state.tried = now;
      try {
        if (source.type === "mqtt") {
          const client = await mqttClient(source, this.policy, source.refresh_s * 1000);
          // The sources may have been replaced while the name was looked up.
          if (this.states.get(source.id) !== state) client.end(true);
          else {
            state.client = client;
            client.on("message", (_topic, payload) => {
              if (payload.length > PAYLOAD_MAX) state.error = "too_large";
              else this.take(source, state, payload.toString("utf8"), this.clock.wall().getTime());
            });
          }
        } else {
          const got = await this.read(source);
          this.take(source, state, got.text, got.at ?? this.clock.wall().getTime());
        }
      } catch (error) {
        state.error = error instanceof SourceError ? error.reason : "unreachable";
      } finally {
        state.busy = false;
      }
    }));
  }

  /** For each field, what the source of highest priority gives now: its fresh value, or its fallback. */
  current(station: string, timeZone: string): { ps?: string; radiotext?: string } {
    const now = this.clock.wall().getTime();
    const out: { ps?: string; radiotext?: string } = {};
    for (const source of [...this.sources].sort((a, b) => b.priority - a.priority)) {
      if (!source.enabled) continue;
      const state = this.states.get(source.id);
      const fresh = state !== undefined && state.at > 0 && now - state.at <= source.max_age_s * 1000;
      const shown = fresh ? compose(source, state.value, station, timeZone, now) : null;
      const ps = shown?.ps || airable(source.fallback_ps, 8);
      const radiotext = shown?.radiotext || airable(source.fallback_rt, 64);
      if (out.ps === undefined && ps !== "") out.ps = ps;
      if (out.radiotext === undefined && radiotext !== "") out.radiotext = radiotext;
    }
    return out;
  }

  /** Closes the broker connections and forgets what was read. */
  stop(): void {
    for (const state of this.states.values()) state.client?.end(true);
    this.states.clear();
  }
}
