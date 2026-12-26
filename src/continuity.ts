// =============================================================================
// SYNWAVE - src/continuity.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Coming back after a mains cut and standing in for another unit, as the
// supervisor of SYNWAVE-CONTROL offers it (docs/CONTINUITY.md there). This
// server only shows the offer and passes on what the other unit says. It never
// arms, activates or moves anything: a person takes an offer with the same
// "arm" and "activate" orders as always. Off as shipped. Simulation only.
import { readFileSync } from "node:fs";
import { muteConfirmation } from "./contract.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { exchange, parseState } from "./subsystem.ts";

export interface ContinuityConfig {
  enabled: boolean;
  /** SHA-256 of the token the other unit brings; empty: its reports are not taken. */
  peerTokenSha256: string;
  /** Where the other unit answers, such as https://unit-b:8443; empty: nothing is sent. */
  peerUrl: string;
  /** The file with the token this unit brings to the other one. */
  peerTokenFile: string;
  peerPeriodMs: number;
}

type Env = Record<string, string | undefined>;

const HERE = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function continuityConfigFrom(env: Env): ContinuityConfig {
  const flag = env.SYNWAVE_CONTINUITY ?? "";
  if (!["", "0", "1"].includes(flag)) throw new Error("SYNWAVE_CONTINUITY must be 0 or 1");
  const peerTokenSha256 = env.SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256 ?? "";
  if (peerTokenSha256 !== "" && !/^[0-9a-f]{64}$/.test(peerTokenSha256)) {
    throw new Error("SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256 must be 64 lowercase hexadecimal digits");
  }
  const peerUrl = env.SYNWAVE_CONTINUITY_PEER_URL ?? "";
  if (peerUrl !== "") {
    let found: URL | null = null;
    try {
      found = new URL(peerUrl);
    } catch {
      // told below
    }
    // The token travels with the report: in clear text only to this computer.
    if (found === null || !(found.protocol === "https:" || (found.protocol === "http:" && HERE.has(found.hostname))) ||
      found.username !== "" || found.password !== "" || found.search !== "" || found.hash !== "") {
      throw new Error("SYNWAVE_CONTINUITY_PEER_URL must be an https address, or http to this computer");
    }
  }
  const peerTokenFile = env.SYNWAVE_CONTINUITY_PEER_TOKEN_FILE ?? "";
  if (peerUrl !== "" && peerTokenFile === "") throw new Error("SYNWAVE_CONTINUITY_PEER_URL needs SYNWAVE_CONTINUITY_PEER_TOKEN_FILE");
  const period = env.SYNWAVE_CONTINUITY_PEER_PERIOD_MS ?? "";
  if (period !== "" && !(/^[0-9]{3,5}$/.test(period) && Number(period) >= 500 && Number(period) <= 10_000)) {
    throw new Error("SYNWAVE_CONTINUITY_PEER_PERIOD_MS must be a whole number from 500 to 10000");
  }
  return { enabled: flag === "1", peerTokenSha256, peerUrl, peerTokenFile, peerPeriodMs: period === "" ? 2000 : Number(period) };
}

export const OFFER_STATES = ["off", "not_applicable", "refused", "waiting", "offered", "taken"] as const;
export type OfferState = (typeof OFFER_STATES)[number];

/** What the supervisor answers to continuity.get. */
export interface ContinuityReading {
  resume: OfferState;
  resume_reason: string;
  standby: OfferState;
  standby_reason: string;
  was_on_air_at_cut: boolean;
  /** "", "PEER_LOST" or "PEER_FAILED". */
  peer_alarm: string;
  blackbox_last: string;
  blackbox_capturing: boolean;
  blackbox_write_errors: number;
}

export function parseContinuity(line: string | null): ContinuityReading | null {
  if (line === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(value) || value.v !== 1 || value.status !== "completed") return null;
  const { resume, standby } = value;
  if (!OFFER_STATES.includes(resume as OfferState) || !OFFER_STATES.includes(standby as OfferState)) return null;
  const text = (item: unknown) => (typeof item === "string" ? item.slice(0, 120) : "");
  const errors = value.blackbox_write_errors;
  return {
    resume: resume as OfferState, resume_reason: text(value.resume_reason),
    standby: standby as OfferState, standby_reason: text(value.standby_reason),
    was_on_air_at_cut: value.was_on_air_at_cut === true,
    peer_alarm: ["PEER_LOST", "PEER_FAILED"].includes(value.peer_alarm as string) ? (value.peer_alarm as string) : "",
    blackbox_last: text(value.blackbox_last),
    blackbox_capturing: value.blackbox_capturing === true,
    blackbox_write_errors: typeof errors === "number" && Number.isSafeInteger(errors) && errors >= 0 ? errors : 0,
  };
}

/** What a unit says of itself to the other one. */
export interface PeerReport {
  on_air: boolean;
  failed: boolean;
  muted: boolean;
  local_only: boolean;
  config_revision: number;
}

/** Exactly the members of a report, or a refusal. */
export function parsePeerReport(value: unknown): PeerReport {
  const names = ["on_air", "failed", "muted", "local_only", "config_revision"];
  const refuse = () => new ApiError("INVALID_SCHEMA", "A report has on_air, failed, muted, local_only and config_revision.");
  if (!isObject(value) || Object.keys(value).length !== names.length || !names.every((name) => name in value)) throw refuse();
  const { on_air: onAir, failed, muted, local_only: localOnly, config_revision: revision } = value;
  if (![onAir, failed, muted, localOnly].every((item) => typeof item === "boolean") ||
    typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision > 999_999_999) throw refuse();
  return { on_air: onAir as boolean, failed: failed as boolean, muted: muted as boolean, local_only: localOnly as boolean, config_revision: revision };
}

export type ContinuityEvent = "RESUME_OFFERED" | "RESUME_OFFER_ENDED" | "STANDBY_OFFERED" | "STANDBY_OFFER_ENDED" |
  "PEER_ALARM" | "PEER_ALARM_CLEARED" | "BLACKBOX_CAPTURED";

export interface ContinuityHost {
  /** The local socket of the supervisor; "" without the supervisor backend. */
  socket: string;
  freshnessMs: number;
  settings: () => ContinuityConfig;
  /** Whether the captures of the black box are looked for, which needs the same question. */
  blackbox: () => boolean;
  canArm: () => boolean;
  announce: (type: ContinuityEvent, payload: Record<string, unknown>) => void;
  /** For the tests; the real one posts over the network. */
  post?: (url: string, token: string, report: PeerReport) => Promise<boolean>;
}

async function post(url: string, token: string, report: PeerReport): Promise<boolean> {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(2000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(report),
  });
  await response.body?.cancel();
  return response.ok;
}

export class ContinuityService {
  private readonly host: ContinuityHost;
  private readonly clock: Clock;
  private last: ContinuityReading | null = null;
  private heardAt: number | null = null;
  private asking: Promise<void> | null = null;
  private sending: Promise<void> | null = null;
  private sentAt: number | null = null;
  private sentOk: boolean | null = null;
  private capture: string | null = null;
  private peer: { report: PeerReport; at: number } | null = null;
  /** What was last announced. */
  private told = { resume: false, standby: false, alarm: "" };

  constructor(clock: Clock, host: ContinuityHost) {
    this.clock = clock;
    this.host = host;
  }

  private current(): ContinuityReading | null {
    return this.heardAt !== null && this.clock.mono() - this.heardAt <= this.host.freshnessMs ? this.last : null;
  }

  /** Called with every reading of the server. */
  tick(): void {
    const { enabled, peerUrl, peerPeriodMs } = this.host.settings();
    if (this.host.socket === "") return;
    if (!enabled) this.withdraw();
    if (enabled || this.host.blackbox()) this.asking ??= this.ask().finally(() => (this.asking = null));
    if (enabled && peerUrl !== "" && (this.sentAt === null || this.clock.mono() - this.sentAt >= peerPeriodMs)) {
      this.sentAt = this.clock.mono();
      this.sending ??= this.send().finally(() => (this.sending = null));
    }
  }

  /** Resolves when nothing is on its way. */
  async settled(): Promise<void> {
    while (this.asking !== null || this.sending !== null) await Promise.all([this.asking, this.sending]);
  }

  private async ask(): Promise<void> {
    const found = parseContinuity(await exchange(this.host.socket, { v: 1, type: "continuity.get" }, Math.min(this.host.freshnessMs, 2000)));
    // Without an answer the last one goes stale by itself; nothing is announced on a guess.
    if (found === null) return;
    this.last = found;
    this.heardAt = this.clock.mono();
    // The first answer only says what was there before.
    if (this.capture !== null && found.blackbox_last !== "" && found.blackbox_last !== this.capture) {
      this.host.announce("BLACKBOX_CAPTURED", { id: found.blackbox_last });
    }
    this.capture = found.blackbox_last;
    if (this.host.settings().enabled) this.tell(found);
  }

  private tell(found: ContinuityReading): void {
    const offer = (kind: "resume" | "standby", state: OfferState, reason: string) => {
      const offered = state === "offered";
      if (offered === this.told[kind]) return;
      this.told[kind] = offered;
      const type = `${kind.toUpperCase()}_${offered ? "OFFERED" : "OFFER_ENDED"}` as ContinuityEvent;
      this.host.announce(type, offered ? { reason, take: "arm_then_activate" } : { state, reason });
    };
    offer("resume", found.resume, found.resume_reason);
    offer("standby", found.standby, found.standby_reason);
    if (found.peer_alarm !== this.told.alarm) {
      this.host.announce(found.peer_alarm === "" ? "PEER_ALARM_CLEARED" : "PEER_ALARM", { alarm: found.peer_alarm || this.told.alarm });
      this.told.alarm = found.peer_alarm;
    }
  }

  /** Switched off: a standing offer is no longer shown. */
  private withdraw(): void {
    if (this.told.resume) this.host.announce("RESUME_OFFER_ENDED", { state: "off", reason: "switched off" });
    if (this.told.standby) this.host.announce("STANDBY_OFFER_ENDED", { state: "off", reason: "switched off" });
    this.told = { resume: false, standby: false, alarm: "" };
  }

  /** The report of this unit to the other one; nothing is sent when its own state cannot be read whole. */
  private async send(): Promise<void> {
    const { peerUrl, peerTokenFile } = this.host.settings();
    const line = await exchange(this.host.socket, { v: 1, type: "state.get" }, Math.min(this.host.freshnessMs, 2000));
    const state = line === null ? null : parseState(line);
    if (line === null || state === null) return;
    const raw = JSON.parse(line) as Record<string, unknown>;
    const revision = raw.config_revision;
    if (typeof raw.local_only !== "boolean" || typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) return;
    const report: PeerReport = {
      on_air: state.state === "TX_ACTIVE", failed: state.fault !== "",
      muted: muteConfirmation(state.command_mute, state.rf_permit, state.rf_silent) === true,
      local_only: raw.local_only, config_revision: revision,
    };
    try {
      const token = readFileSync(peerTokenFile, "utf8").trim();
      this.sentOk = await (this.host.post ?? post)(new URL("/api/continuity/peer", peerUrl).href, token, report);
    } catch {
      this.sentOk = false;
    }
  }

  /** The report of the other unit goes to the supervisor. It orders nothing. */
  async receive(report: PeerReport): Promise<void> {
    if (!this.host.settings().enabled) {
      throw new ApiError("INVALID_STATE", "Continuity is switched off.", { reason: "feature_off", feature: "continuity" });
    }
    if (this.host.socket === "") throw new ApiError("UNSUPPORTED_CAPABILITY", "There is no supervisor.");
    const line = await exchange(this.host.socket, { v: 1, action: "peer", ...report }, Math.min(this.host.freshnessMs, 2000));
    let answer: unknown = null;
    try {
      answer = line === null ? null : JSON.parse(line);
    } catch {
      // told below
    }
    if (!isObject(answer) || answer.status !== "completed") throw new ApiError("BUSY", "The supervisor did not take the report.");
    this.peer = { report, at: this.clock.wall().getTime() };
  }

  /** Whether a report says something else than the one before it, so that it is worth a line of the audit. */
  changes(report: PeerReport): boolean {
    const before = this.peer?.report;
    return before === undefined || before.on_air !== report.on_air || before.failed !== report.failed ||
      before.muted !== report.muted || before.local_only !== report.local_only;
  }

  view() {
    const { enabled, peerTokenSha256, peerUrl } = this.host.settings();
    const available = this.host.socket !== "";
    const found = enabled ? this.current() : null;
    return {
      enabled,
      available,
      link: !enabled || !available ? "off" as const : found === null ? "unknown" as const : "ok" as const,
      resume: found === null ? null : { state: found.resume, reason: found.resume_reason },
      standby: found === null ? null : { state: found.standby, reason: found.standby_reason },
      was_on_air_at_cut: found?.was_on_air_at_cut ?? null,
      peer_alarm: found === null ? null : found.peer_alarm,
      /** An offer is taken with these two orders of a person, and only where arming is switched on. */
      take: { orders: ["transmitter.arm", "transmitter.activate"], arm_enabled: this.host.canArm() },
      peer: {
        receives: peerTokenSha256 !== "",
        sends: peerUrl !== "",
        sent_ok: peerUrl === "" ? null : this.sentOk,
        last_report_at: this.peer === null ? null : new Date(this.peer.at).toISOString(),
      },
      simulated: true,
    };
  }

  /** What the supervisor says of its black box; null without a fresh answer. */
  blackbox(): { last: string; capturing: boolean; write_errors: number } | null {
    const found = this.current();
    return found === null ? null : { last: found.blackbox_last, capturing: found.blackbox_capturing, write_errors: found.blackbox_write_errors };
  }
}
