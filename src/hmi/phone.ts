// =============================================================================
// SYNWAVE - src/hmi/phone.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Phones paired with the screen. The screen only carries bytes between the phone (its Wi-Fi) and this computer (the USB
// cable): the encrypted channel ends here, so no key is ever kept in the screen. The contract is docs/PHONE_LINK.md of
// SYNWAVE-CORE. Off as shipped. A phone signs in like any client; what it may do is decided by the server.
import { createCipheriv, createDecipheriv, createECDH, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isObject } from "../schema.ts";

export const PHONES_MAX = 8;
export const CONNECTIONS_MAX = 4;
export const WINDOW_TRIES = 5;
export const HANDSHAKE_MS = 10_000;
export const IDLE_MS = 5 * 60_000;
/** Bytes of a phone stream carried by one frame of the cable, before base64. */
export const CHUNK = 2048;
const HELLO_MAX = 1024;
const RECORD_MAX = 512 * 1024;
const BODY_MAX = 256 * 1024;
const REQUESTS_AT_ONCE = 4;
const LABEL = "synwave-phone-v1";
/** What a phone may still order when control is off: signing in and out, and switching the RF off. */
const VIEW_ONLY_POSTS = ["/api/auth/login", "/api/auth/logout", "/api/v1/rf/inhibit", "/api/v1/transmitter/stop"];

export interface PhoneConfig {
  enabled: boolean;
  /** Off: paired phones read, sign in and switch the RF off, and nothing else. */
  control: boolean;
  /** How long the pairing window stays open when the screen does not say. */
  windowS: number;
  /** Where the paired phones are kept; "": in memory only, forgotten when the program ends. */
  file: string;
}

export interface Request {
  method: string;
  path: string;
  authorization: string;
  body: string;
}

export type Answer = { status: number; body: string } | { error: string };

export interface PhoneOptions {
  config: PhoneConfig;
  now: () => number;
  wall?: () => Date;
  log?: (line: string) => void;
  /** Bytes for the phone of a connection of the screen, or the order to close it (null). */
  send: (connection: number, bytes: Buffer | null) => void;
  /** Tells the screen the state again. */
  state: (payload: string) => void;
  /** Passes a request of a phone to the server of this computer. */
  request: (request: Request) => Promise<Answer>;
}

interface Phone {
  id: string;
  name: string;
  key: string;
  paired_at: string;
  last_seen: string;
}

interface Connection {
  buffer: Buffer;
  step: "hello" | "first" | "ready";
  openedMs: number;
  usedMs: number;
  /** "" while pairing. */
  phone: string;
  window: string;
  send: Buffer;
  receive: Buffer;
  sent: number;
  received: number;
  running: number;
}

export interface Window {
  id: string;
  secret: Buffer;
  endsMs: number;
  tries: number;
}

export function mac(key: Uint8Array, ...parts: string[]): string {
  return createHmac("sha256", key).update([LABEL, ...parts].join("|")).digest("base64url");
}

/** The two keys of a channel: phone to computer, then computer to phone. */
export function channelKeys(shared: Uint8Array, psk: Uint8Array, noncePhone: Uint8Array, nonceServer: Uint8Array): [Buffer, Buffer] {
  const okm = Buffer.from(hkdfSync("sha256", Buffer.concat([shared, psk]), Buffer.concat([noncePhone, nonceServer]), `${LABEL}|keys`, 64));
  return [okm.subarray(0, 32), okm.subarray(32)];
}

function iv(counter: number): Buffer {
  const out = Buffer.alloc(12);
  out.writeBigUInt64BE(BigInt(counter), 4);
  return out;
}

export function seal(key: Uint8Array, counter: number, clear: Uint8Array): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, iv(counter));
  return Buffer.concat([cipher.update(clear), cipher.final(), cipher.getAuthTag()]);
}

export function open(key: Uint8Array, counter: number, sealed: Uint8Array): Buffer | null {
  if (sealed.length < 16) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv(counter));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

/** A record on the wire: its length in four bytes, high first, and the bytes. */
export function record(bytes: Uint8Array): Buffer {
  const out = Buffer.alloc(4 + bytes.length);
  out.writeUInt32BE(bytes.length, 0);
  out.set(bytes, 4);
  return out;
}

const same = (one: string, other: string) => one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));

function readPhones(file: string): Phone[] {
  if (file === "") return [];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const phones = (JSON.parse(text) as { phones?: unknown }).phones;
  if (!Array.isArray(phones)) throw new Error("not a list of phones");
  return phones.filter((one): one is Phone =>
    isObject(one) && typeof one.id === "string" && typeof one.name === "string" && typeof one.key === "string" &&
    Buffer.from(one.key, "base64url").length === 32).slice(0, PHONES_MAX);
}

export class Phones {
  private readonly options: PhoneOptions;
  private readonly log: (line: string) => void;
  private readonly wall: () => Date;
  private phones: Phone[] = [];
  private window: Window | null = null;
  private readonly connections = new Map<number, Connection>();
  private told = "";
  private note = "";

  constructor(options: PhoneOptions) {
    this.options = options;
    this.log = options.log ?? (() => {});
    this.wall = options.wall ?? (() => new Date());
    try {
      this.phones = readPhones(options.config.file);
    } catch (error) {
      // nothing is accepted from a file that cannot be read, and it is not overwritten until a phone is paired or revoked
      this.log(`the paired phones cannot be read: ${(error as Error).message}`);
    }
  }

  /** The window as it stands; null when there is none. */
  opened(): Window | null {
    if (this.window !== null && this.window.endsMs <= this.options.now()) this.window = null;
    return this.window;
  }

  private save(): boolean {
    const file = this.options.config.file;
    if (file === "") return true;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.new`, JSON.stringify({ phones: this.phones }), { mode: 0o600 });
      renameSync(`${file}.new`, file);
      return true;
    } catch (error) {
      this.log(`the paired phones cannot be saved: ${(error as Error).message}`);
      return false;
    }
  }

  /** What the screen is told. The secret travels only over the cable, and only while the window is open. */
  statePayload(): string {
    const window = this.opened();
    const connected = new Set([...this.connections.values()].filter((one) => one.step === "ready").map((one) => one.phone));
    return JSON.stringify({
      on: this.options.config.enabled,
      control: this.options.config.control,
      window: window === null ? null : { id: window.id, secret: window.secret.toString("base64url"), left_s: Math.ceil((window.endsMs - this.options.now()) / 1000) },
      phones: this.phones.map((one) => ({ id: one.id, name: one.name, paired: one.paired_at, seen: one.last_seen, connected: connected.has(one.id) })),
      note: this.note,
    });
  }

  private tell(): void {
    this.told = this.key();
    this.options.state(this.statePayload());
  }

  private key(): string {
    const window = this.opened();
    return `${window?.id ?? ""}|${this.phones.map((one) => one.id).join()}|${[...this.connections.values()].filter((one) => one.step === "ready").map((one) => one.phone).join()}|${this.note}`;
  }

  /** An order of the screen: state, open, close or revoke. */
  ask(document: Record<string, unknown>): void {
    const { ask, seconds, id } = document;
    this.note = "";
    if (!this.options.config.enabled) return this.tell();
    if (ask === "open") {
      if (this.phones.length >= PHONES_MAX) this.note = "full";
      else {
        const wanted = Number.isInteger(seconds) && (seconds as number) >= 30 && (seconds as number) <= 600 ? (seconds as number) : this.options.config.windowS;
        this.window = { id: randomBytes(4).toString("hex"), secret: randomBytes(16), endsMs: this.options.now() + wanted * 1000, tries: 0 };
        this.log("pairing of phones opened from the screen");
      }
    } else if (ask === "close") {
      this.window = null;
    } else if (ask === "revoke" && typeof id === "string") {
      this.revoke(id);
    }
    this.tell();
  }

  /** "all" revokes every phone. Their connections end at once. */
  revoke(id: string): void {
    const kept = id === "all" ? [] : this.phones.filter((one) => one.id !== id);
    if (kept.length === this.phones.length) return;
    this.phones = kept;
    if (!this.save()) this.note = "not_saved";
    for (const [number, connection] of this.connections) {
      if (connection.phone !== "" && !kept.some((one) => one.id === connection.phone)) this.drop(number);
    }
    this.log(id === "all" ? "every phone was revoked" : "a phone was revoked");
  }

  open(number: number): void {
    this.connections.delete(number);
    if (!this.options.config.enabled || this.connections.size >= CONNECTIONS_MAX) return this.options.send(number, null);
    const now = this.options.now();
    this.connections.set(number, {
      buffer: Buffer.alloc(0), step: "hello", openedMs: now, usedMs: now, phone: "", window: "",
      send: Buffer.alloc(0), receive: Buffer.alloc(0), sent: 0, received: 0, running: 0,
    });
  }

  close(number: number): void {
    if (this.connections.delete(number)) this.changed();
  }

  /** Every connection ends; the cable was lost or the screen started again. */
  forget(): void {
    this.connections.clear();
    this.window = null;
    this.told = "";
  }

  private drop(number: number): void {
    this.connections.delete(number);
    this.options.send(number, null);
  }

  private changed(): void {
    if (this.key() !== this.told) this.tell();
  }

  data(number: number, bytes: Uint8Array): void {
    const connection = this.connections.get(number);
    if (connection === undefined) return this.options.send(number, null);
    connection.buffer = Buffer.concat([connection.buffer, bytes]);
    while (this.connections.get(number) === connection && connection.buffer.length >= 4) {
      const length = connection.buffer.readUInt32BE(0);
      if (length === 0 || length > (connection.step === "hello" ? HELLO_MAX : RECORD_MAX)) return this.drop(number);
      if (connection.buffer.length < 4 + length) return;
      const one = connection.buffer.subarray(4, 4 + length);
      connection.buffer = connection.buffer.subarray(4 + length);
      connection.usedMs = this.options.now();
      if (connection.step === "hello") this.hello(number, connection, one);
      else this.sealed(number, connection, one);
    }
  }

  private refuse(number: number): void {
    this.options.send(number, record(Buffer.from(JSON.stringify({ v: 1, error: "refused" }))));
    this.drop(number);
  }

  private hello(number: number, connection: Connection, bytes: Buffer): void {
    let said: unknown;
    try {
      said = JSON.parse(bytes.toString("utf8"));
    } catch {
      return this.refuse(number);
    }
    if (!isObject(said)) return this.refuse(number);
    const { v, mode, id, epk, nonce } = said;
    if (v !== 1 || (mode !== "pair" && mode !== "resume") || typeof id !== "string" || typeof epk !== "string" || typeof nonce !== "string" || typeof said.mac !== "string") {
      return this.refuse(number);
    }
    const window = this.opened();
    const phone = mode === "resume" ? this.phones.find((one) => one.id === id) : undefined;
    const psk = mode === "resume" ? (phone === undefined ? null : Buffer.from(phone.key, "base64url")) : window !== null && window.id === id ? window.secret : null;
    if (psk === null || !same(said.mac, mac(psk, "hello", mode, id, epk, nonce))) {
      if (mode === "pair" && window !== null && ++window.tries >= WINDOW_TRIES) {
        this.window = null;
        this.changed();
      }
      return this.refuse(number);
    }
    const noncePhone = Buffer.from(nonce, "base64url");
    const own = createECDH("prime256v1");
    let shared: Buffer;
    try {
      own.generateKeys();
      shared = own.computeSecret(Buffer.from(epk, "base64url"));
    } catch {
      return this.refuse(number);
    }
    if (noncePhone.length !== 16) return this.refuse(number);
    const nonceServer = randomBytes(16);
    const answer = { v: 1, epk: own.getPublicKey().toString("base64url"), nonce: nonceServer.toString("base64url") };
    [connection.receive, connection.send] = channelKeys(shared, psk, noncePhone, nonceServer);
    connection.step = "first";
    connection.phone = phone?.id ?? "";
    connection.window = mode === "pair" ? id : "";
    this.options.send(number, record(Buffer.from(JSON.stringify({ ...answer, mac: mac(psk, "reply", said.mac, answer.epk, answer.nonce) }))));
  }

  private reply(number: number, connection: Connection, document: unknown): void {
    this.options.send(number, record(seal(connection.send, connection.sent++, Buffer.from(JSON.stringify(document), "utf8"))));
  }

  private sealed(number: number, connection: Connection, bytes: Buffer): void {
    const clear = open(connection.receive, connection.received++, bytes);
    let document: unknown = null;
    try {
      document = clear === null ? null : JSON.parse(clear.toString("utf8"));
    } catch {
      // handled below
    }
    if (!isObject(document)) return this.drop(number);
    if (connection.step === "first") return this.first(number, connection, document);
    if (document.t !== "req") return this.drop(number);
    void this.pass(number, connection, document);
  }

  private first(number: number, connection: Connection, document: Record<string, unknown>): void {
    const control = this.options.config.control;
    if (connection.window !== "") {
      // one phone for each window: a second one that used the same code finds it closed
      const window = this.opened();
      if (document.t !== "name" || typeof document.name !== "string" || window?.id !== connection.window || this.phones.length >= PHONES_MAX) return this.drop(number);
      const name = document.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) || "?";
      const at = this.wall().toISOString();
      const phone: Phone = { id: randomBytes(8).toString("hex"), name, key: randomBytes(32).toString("base64url"), paired_at: at, last_seen: at };
      this.window = null;
      this.phones.push(phone);
      if (!this.save()) {
        this.phones.pop();
        this.note = "not_saved";
        this.drop(number);
        return this.changed();
      }
      connection.phone = phone.id;
      connection.step = "ready";
      this.reply(number, connection, { t: "paired", device: phone.id, key: phone.key, control });
      this.log("a phone was paired");
    } else {
      const phone = this.phones.find((one) => one.id === connection.phone);
      if (document.t !== "hello" || phone === undefined) return this.drop(number);
      connection.step = "ready";
      phone.last_seen = this.wall().toISOString();
      this.save();
      this.reply(number, connection, { t: "ready", control });
    }
    this.changed();
  }

  private async pass(number: number, connection: Connection, document: Record<string, unknown>): Promise<void> {
    const { n, method, path, authorization = "", body = "" } = document;
    if (!Number.isInteger(n)) return this.drop(number);
    const answer = (value: Answer) => {
      if (this.connections.get(number) !== connection) return;
      this.reply(number, connection, "error" in value ? { t: "res", n, status: 0, error: value.error } : { t: "res", n, ...value });
    };
    if ((method !== "GET" && method !== "POST") || typeof path !== "string" || typeof authorization !== "string" || typeof body !== "string" ||
        (authorization !== "" && !/^Bearer \S{1,512}$/.test(authorization))) {
      return answer({ error: "bad_request" });
    }
    if (Buffer.byteLength(body) > BODY_MAX) return answer({ error: "too_large" });
    if (!this.options.config.control && method === "POST" && !VIEW_ONLY_POSTS.includes(path)) return answer({ error: "view_only" });
    if (connection.running >= REQUESTS_AT_ONCE) return answer({ error: "busy" });
    connection.running++;
    try {
      answer(await this.options.request({ method, path, authorization, body }));
    } finally {
      connection.running--;
    }
  }

  /** Call often. */
  tick(): void {
    const now = this.options.now();
    for (const [number, connection] of this.connections) {
      if ((connection.step !== "ready" && now - connection.openedMs > HANDSHAKE_MS) || now - connection.usedMs > IDLE_MS) this.drop(number);
    }
    if (this.told !== "") this.changed();
  }
}
