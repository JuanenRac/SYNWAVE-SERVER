// =============================================================================
// SYNWAVE - src/displayTime.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The time the clock of a screen shows: in which time zone, and whether it can be trusted. The clock of the computer is
// never set from here: an SNTP query only measures how far it is off, and the answer carries the corrected time. When
// neither the query nor the operating system says the time is right, no time is given.
import { createSocket } from "node:dgram";
import { existsSync } from "node:fs";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const TIME_FILE = "display-time.json";
export const DEFAULT_NTP = "pool.ntp.org";
const POLL_MS = 3_600_000;
const RETRY_MS = 60_000;
const TRUSTED_MS = 86_400_000;
const NTP_EPOCH_S = 2_208_988_800;

export interface TimeSettings {
  /** An IANA time zone, or "" for that of the computer. */
  zone: string;
  /** Ask the time over the internet. */
  internet: boolean;
  ntp_server: string;
}

/** The offset in ms to add to `now()` to have the time of the server asked. */
export function askNtp(host: string, now: () => number = Date.now, port = 123, timeoutMs = 3000): Promise<number> {
  return new Promise((done, fail) => {
    const socket = createSocket("udp4");
    const timer = setTimeout(() => finish(new Error("no answer")), timeoutMs);
    const finish = (error: Error | null, offset = 0) => {
      clearTimeout(timer);
      socket.removeAllListeners("message");
      socket.close();
      if (error === null) done(offset);
      else fail(error);
    };
    const request = Buffer.alloc(48);
    request[0] = 0x23; // version 4, client
    const sent = now();
    request.writeUInt32BE(Math.floor(sent / 1000) + NTP_EPOCH_S, 40);
    request.writeUInt32BE(Math.floor(((sent % 1000) / 1000) * 2 ** 32), 44);
    const stamp = (answer: Buffer, at: number) => (answer.readUInt32BE(at) - NTP_EPOCH_S) * 1000 + (answer.readUInt32BE(at + 4) / 2 ** 32) * 1000;
    socket.once("error", (error) => finish(error));
    socket.on("message", (answer) => {
      // only an answer to this question, from a server that is synchronised itself
      if (answer.length < 48 || (answer[0]! & 7) !== 4 || answer[0]! >> 6 === 3 || answer[1]! < 1 || answer[1]! > 15) return;
      if (!answer.subarray(24, 32).equals(request.subarray(40, 48))) return;
      const received = now();
      finish(null, Math.round((stamp(answer, 32) - sent + (stamp(answer, 40) - received)) / 2));
    });
    socket.send(request, port, host, (error) => {
      if (error !== null && error !== undefined) finish(error);
    });
  });
}

/** Minutes to add to UTC to have the local time of a zone at that moment, summer time included. */
export function offsetMinutes(zone: string, atMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(atMs);
  const part = (type: string) => Number(parts.find((found) => found.type === type)!.value);
  const local = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return Math.round((local - atMs) / 60_000);
}

const zones = (): string[] => ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
const validHost = (host: string) => /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host);

export interface TimeOptions {
  now?: () => number;
  ask?: (host: string) => Promise<number>;
  /** Whether the operating system says it has synchronised its clock. */
  systemSynced?: () => boolean;
}

export class DisplayTime {
  private settings: TimeSettings = { zone: "", internet: true, ntp_server: DEFAULT_NTP };
  private readonly file: JsonFile | null;
  private readonly now: () => number;
  private readonly ask: (host: string) => Promise<number>;
  private readonly systemSynced: () => boolean;
  private measured: { offset: number; at: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(folder: string | null, options: TimeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ask = options.ask ?? ((host) => askNtp(host, this.now));
    this.systemSynced = options.systemSynced ?? (() => existsSync("/run/systemd/timesync/synchronized"));
    this.file = folder === null ? null : new JsonFile(folder, TIME_FILE);
    try {
      const saved = this.file?.read();
      if (isObject(saved)) this.settings = this.checked(saved, this.settings);
    } catch (error) {
      console.warn(`${TIME_FILE} is not understood, the clock settings are those of the factory: ${(error as Error).message}`);
    }
  }

  start(): void {
    this.running = true;
    void this.poll();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
  }

  async poll(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    let next = POLL_MS;
    if (this.settings.internet) {
      try {
        this.measured = { offset: await this.ask(this.settings.ntp_server), at: this.now() };
      } catch {
        next = RETRY_MS;
      }
    }
    if (!this.running) return;
    this.timer = setTimeout(() => void this.poll(), next);
    this.timer.unref();
  }

  view() {
    const fresh = this.settings.internet && this.measured !== null && this.now() - this.measured.at < TRUSTED_MS ? this.measured : null;
    // "Computer time" gives the clock of the computer as it is, and says whether the system has synchronised it.
    const computer = this.systemSynced();
    const source = !this.settings.internet ? ("system" as const) : fresh !== null ? ("internet" as const) : computer ? ("system" as const) : null;
    const utc = source === null ? null : this.now() + (fresh?.offset ?? 0);
    const machine = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const zone = this.settings.zone || machine;
    return {
      synced: this.settings.internet ? source !== null : computer, source, utc_ms: utc, computer_utc_ms: this.now(), computer_synced: computer, zone, zone_chosen: this.settings.zone, machine_zone: machine,
      offset_minutes: offsetMinutes(zone, utc ?? this.now()), internet: this.settings.internet, ntp_server: this.settings.ntp_server,
    };
  }

  zones(): { zones: string[] } {
    return { zones: zones() };
  }

  change(parameters: unknown) {
    if (!isObject(parameters) || Object.keys(parameters).length === 0) throw new ApiError("INVALID_SCHEMA", "Nothing to change.");
    const next = this.checked(parameters, this.settings);
    const again = next.internet !== this.settings.internet || next.ntp_server !== this.settings.ntp_server;
    this.file?.write(next);
    this.settings = next;
    if (again) {
      this.measured = null;
      if (this.running) void this.poll();
    }
    return this.view();
  }

  private checked(change: Record<string, unknown>, base: TimeSettings): TimeSettings {
    const next = { ...base };
    for (const [key, value] of Object.entries(change)) {
      if (key === "zone" && typeof value === "string" && (value === "" || zones().includes(value))) next.zone = value;
      else if (key === "internet" && typeof value === "boolean") next.internet = value;
      else if (key === "ntp_server" && typeof value === "string" && validHost(value)) next.ntp_server = value;
      else throw new ApiError("INVALID_SCHEMA", `${key} is not a clock setting or has a value that is not allowed.`);
    }
    return next;
  }
}
