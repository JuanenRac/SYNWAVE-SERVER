// =============================================================================
// SYNWAVE - src/rdsReaders.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// How each kind of data source is read, and where it may connect: public
// addresses only unless the administrator names the host, the address pinned,
// no redirects, bounded answers and a time limit.
import { lookup as resolve } from "node:dns/promises";
import { open, realpath, stat } from "node:fs/promises";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, createConnection, isIP, type LookupFunction } from "node:net";
import { join, sep } from "node:path";
import { connect, type IClientOptions, type MqttClient } from "mqtt";
import type { Source } from "./rdsSources.ts";

const ANSWER_MAX = 65_536;
export const PAYLOAD_MAX = 4096;
const TIMEOUT_MS = 5000;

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

/** A text that is not UTF-8 is read as Latin-1, which many players and stream servers still send. */
export function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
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

export function address(source: Source): URL {
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    throw new SourceError("bad_address");
  }
  if (source.type === "tcp") {
    // A plain connection has no TLS, so it has to be said; it is a host and a port and nothing else.
    if (url.protocol !== "tcp:" || url.hostname === "" || !(Number(url.port) > 0) || !["", "/"].includes(url.pathname) ||
      url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") throw new SourceError("bad_address");
    if (!source.insecure) throw new SourceError("tls_required");
    return url;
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

export async function readHttp(source: Source, policy: SourcePolicy): Promise<string> {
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
  return decodeText(Buffer.concat(parts));
}

/** The StreamTitle of the metadata an Icecast or Shoutcast server puts between the audio. */
export async function readStream(source: Source, policy: SourcePolicy): Promise<string> {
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
        const title = /StreamTitle='(.*?)';/s.exec(decodeText(pending.subarray(every + 1, every + 1 + length)))?.[1];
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
export async function readFile(source: Source, policy: SourcePolicy): Promise<{ text: string; at: number }> {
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
      return { text: decodeText(buffer.subarray(0, bytesRead)), at: facts.mtimeMs };
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError("unreadable");
  }
}

/** One line from a TCP server: the server connects, takes what comes up to the end of a line and closes. */
export async function readTcp(source: Source, policy: SourcePolicy): Promise<string> {
  const url = address(source);
  const target = await allowedAddress(url.hostname, policy);
  return new Promise<string>((done, fail) => {
    const socket = createConnection({ host: target.address, port: Number(url.port) });
    const parts: Buffer[] = [];
    let size = 0;
    let connected = false;
    let settled = false;
    const end = (run: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      socket.destroy();
      run();
    };
    const give = (bytes: Buffer) => end(() => done(decodeText(bytes).replace(/\r$/, "")));
    const limit = setTimeout(() => end(() => fail(new SourceError(connected ? "no_message" : "unreachable"))), TIMEOUT_MS);
    socket.on("connect", () => {
      connected = true;
    });
    socket.on("data", (part: Buffer) => {
      parts.push(part);
      size += part.length;
      const all = Buffer.concat(parts);
      const stop = all.indexOf(0x0a);
      if (stop >= 0 && stop <= PAYLOAD_MAX) give(all.subarray(0, stop));
      else if (size > PAYLOAD_MAX) end(() => fail(new SourceError("too_large")));
    });
    // A server that closes without ending the line has still said it.
    socket.on("end", () => (size > 0 ? give(Buffer.concat(parts)) : end(() => fail(new SourceError("no_message")))));
    socket.on("error", () => end(() => fail(new SourceError("unreachable"))));
  });
}

export async function mqttClient(source: Source, policy: SourcePolicy, reconnect: number): Promise<MqttClient> {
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
export async function readMqttOnce(source: Source, policy: SourcePolicy): Promise<string> {
  const client = await mqttClient(source, policy, 0);
  try {
    return await new Promise<string>((done, fail) => {
      const limit = setTimeout(() => fail(new SourceError("no_message")), TIMEOUT_MS);
      client.on("message", (_topic, payload) => {
        clearTimeout(limit);
        if (payload.length > PAYLOAD_MAX) fail(new SourceError("too_large"));
        else done(decodeText(payload));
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
