// =============================================================================
// SYNWAVE - src/pairing.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Pairing a phone by QR and being found on the network: the two switches and the
// one-use codes. Pairing is off and discovery is on from the factory. A code
// carries no password or token and opens no session: the person still signs in.
import { randomBytes, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";
import type { Clock } from "./simulator.ts";

/** How long a code of a QR lives, and how many live at once (one more drops the oldest). */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
export const PAIRING_CODES_MAX = 20;
const CODE = /^[A-Za-z0-9_-]{16,64}$/;

export interface PairingSwitches {
  /** An administrator may make a QR that sets up the app of a phone. */
  pairing: boolean;
  /** The server answers the apps that look for it on the local network. */
  discovery: boolean;
}

export interface PairingConfig extends PairingSwitches {
  /** The HTTPS port the apps connect to. */
  publicPort: number;
  discoveryPort: number;
  /** The public certificate of that port; "" when none is named. */
  certFile: string;
}

/** SHA-256 of the certificate in the file (the first of a chain, the one presented), 64 lower-case hex; "" when there is none. */
export function certificateFingerprint(file: string): string {
  if (file === "") return "";
  try {
    const text = readFileSync(file, "utf8");
    if (/PRIVATE KEY/.test(text)) return "";
    return new X509Certificate(text).fingerprint256.replace(/:/g, "").toLowerCase();
  } catch {
    return "";
  }
}

/** `https://host[:port]` of an address as a phone is to use it, or null when it is anything else. */
export function cleanOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200 || !/^[!-~]+$/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname || url.search || url.hash) return null;
    return url.pathname === "/" ? url.origin : null;
  } catch {
    return null;
  }
}

/** The switches when the value holds one or both of them and nothing else; null otherwise. */
export function parseSwitches(value: unknown): Partial<PairingSwitches> | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0) return null;
  return entries.every(([key, item]) => (key === "pairing" || key === "discovery") && typeof item === "boolean")
    ? (value as Partial<PairingSwitches>)
    : null;
}

export class Pairing {
  private switches: PairingSwitches;
  private readonly file: JsonFile | null;
  private readonly config: PairingConfig;
  private readonly clock: Clock;
  /** Codes are in memory only: a restart forgets them, which only makes a QR go stale. */
  private readonly codes = new Map<string, { origin: string; cert: string; endsAt: number }>();
  private readonly listeners: ((switches: PairingSwitches) => void)[] = [];

  constructor(config: PairingConfig, clock: Clock, dataDir: string) {
    this.config = config;
    this.clock = clock;
    this.switches = { pairing: config.pairing, discovery: config.discovery };
    this.file = dataDir === "" ? null : new JsonFile(dataDir, "pairing.json");
    try {
      const saved = this.file?.read() ?? null;
      if (saved !== null) {
        const switches = parseSwitches(saved);
        if (switches === null) throw new Error("not the pairing switches");
        this.switches = { ...this.switches, ...switches };
      }
    } catch (error) {
      console.error("the pairing switches cannot be used:", (error as Error).message);
      this.file?.setAside(clock.wall().getTime());
      this.switches = { pairing: false, discovery: false };
    }
  }

  get state(): PairingSwitches {
    return { ...this.switches };
  }

  get discoveryPort(): number {
    return this.config.discoveryPort;
  }

  get publicPort(): number {
    return this.config.publicPort;
  }

  fingerprint(): string {
    return certificateFingerprint(this.config.certFile);
  }

  /** Called at once with what is in place and again at each change. */
  watch(listener: (switches: PairingSwitches) => void): void {
    this.listeners.push(listener);
    listener(this.state);
  }

  view() {
    return {
      ...this.state, kept: this.file !== null, cert_fingerprint: this.fingerprint() || null,
      discovery_port: this.config.discoveryPort, public_port: this.config.publicPort,
    };
  }

  write(changes: unknown) {
    const switches = parseSwitches(changes);
    if (switches === null) throw new ApiError("INVALID_SCHEMA", "pairing and discovery, true or false, and nothing else.");
    const next = { ...this.switches, ...switches };
    try {
      this.file?.write(next);
    } catch (error) {
      console.error("the pairing switches cannot be saved:", (error as Error).message);
      throw new ApiError("INTERNAL_FAULT", "The switches cannot be saved.");
    }
    this.switches = next;
    if (!next.pairing) this.codes.clear();
    for (const listener of this.listeners) listener(this.state);
    return this.view();
  }

  private prune(): void {
    for (const [code, entry] of this.codes) if (entry.endsAt <= this.clock.mono()) this.codes.delete(code);
  }

  /** A new code for this address; while pairing is off there is no such thing. */
  make(origin: string) {
    if (!this.switches.pairing) throw new ApiError("NOT_FOUND");
    this.prune();
    while (this.codes.size >= PAIRING_CODES_MAX) this.codes.delete(this.codes.keys().next().value as string);
    const code = randomBytes(24).toString("base64url");
    const cert = this.fingerprint();
    this.codes.set(code, { origin, cert, endsAt: this.clock.mono() + PAIRING_CODE_TTL_MS });
    return { code, expires_at: new Date(this.clock.wall().getTime() + PAIRING_CODE_TTL_MS).toISOString(), origin, cert_fingerprint: cert };
  }

  /** The facts a code opens, once. A used, ended or wrong code and the switch off are all the same. */
  take(code: string) {
    this.prune();
    const entry = CODE.test(code) ? this.codes.get(code) : undefined;
    if (entry === undefined || !this.switches.pairing) throw new ApiError("NOT_FOUND");
    this.codes.delete(code);
    return { origin: entry.origin, cert_fingerprint: entry.cert };
  }
}
