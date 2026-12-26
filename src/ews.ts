// =============================================================================
// SYNWAVE - src/ews.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The emergency warning (EWS) a person launches. Off as shipped. While one is in
// force the RDS carries the alarm programme type (31) and the warning text, the
// order file of SYNWAVE-BROADCAST says `on` with the message (docs/FM.md there),
// and,
// when that is switched on too, every programme with an emergency file plays it.
// It never arms, activates or mutes the transmitter. It ends by itself, when a
// person ends it, when it is switched off and with a restart of the server.
import { renameSync, writeFileSync } from "node:fs";
import type { Config } from "./config.ts";
import { ApiError } from "./errors.ts";
import type { Clock } from "./simulator.ts";

export const EWS_PTY = 31;

interface Warning {
  actor: string;
  since: number;
  until: number;
}

/** The message as the order file takes it: one line of printable ASCII, at most 64 characters. */
export function orderText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\x20-\x7e]/g, "?").slice(0, 64);
}

export class EwsService {
  /** What the order file of SYNWAVE-BROADCAST holds now; null while it was not written. */
  private written: string | null = null;
  private failed = false;
  private current: Warning | null = null;
  private readonly clock: Clock;
  private readonly settings: () => Config["ews"];
  private readonly announce: (type: "EWS_STARTED" | "EWS_ENDED", payload: Record<string, unknown>) => void;

  constructor(clock: Clock, settings: () => Config["ews"], announce: (type: "EWS_STARTED" | "EWS_ENDED", payload: Record<string, unknown>) => void) {
    this.clock = clock;
    this.settings = settings;
    this.announce = announce;
    // A restart ends a warning: the file says so before anything else.
    this.write();
  }

  /** Says `on` or `off` in the order file, replaced in one step; a failed write is tried again with the next reading. */
  private write(): void {
    const { file } = this.settings();
    if (file === "") return;
    const found = this.active();
    const content = found === null ? "off\n" : `on\n${orderText(this.settings().text)}\n`;
    if (content === this.written) return;
    try {
      writeFileSync(`${file}.tmp`, content, "ascii");
      renameSync(`${file}.tmp`, file);
      this.written = content;
      this.failed = false;
    } catch (error) {
      if (!this.failed) console.error("the order file of the warning cannot be written:", (error as Error).message);
      this.written = null;
      this.failed = true;
    }
  }

  private active(): Warning | null {
    const found = this.current;
    return found !== null && this.settings().enabled && this.clock.wall().getTime() < found.until ? found : null;
  }

  /** The text on air while a warning is in force; null without one. */
  text(): string | null {
    return this.active() === null ? null : this.settings().text;
  }

  /** Whether the programmes play their emergency file now. */
  audio(): boolean {
    return this.active() !== null && this.settings().audio;
  }

  /** Ends a warning whose time is over or that was switched off; called with every reading. */
  tick(): void {
    if (this.current !== null && this.active() === null) this.end(this.settings().enabled ? "expired" : "switched_off");
    this.write();
  }

  private end(reason: "expired" | "switched_off" | "ended", actor?: string): void {
    this.current = null;
    this.announce("EWS_ENDED", { reason, ...(actor === undefined ? {} : { actor }) });
  }

  view(rds: boolean) {
    const found = this.active();
    const { enabled, audio, text, minutes } = this.settings();
    return {
      enabled,
      active: found !== null,
      since: found === null ? null : new Date(found.since).toISOString(),
      until: found === null ? null : new Date(found.until).toISOString(),
      actor: found?.actor ?? null,
      audio,
      /** Whether the RDS is on: without it the warning has no FM signalling. */
      rds,
      text,
      /** The order file for SYNWAVE-BROADCAST; null when none is set up. */
      broadcast: this.settings().file === "" ? null : this.failed ? "failed" : "ok",
      max_minutes: minutes,
      simulated: true,
    };
  }

  /** The order of a person, confirmed. Ending is taken even with the warning switched off. */
  order(actor: string, start: boolean, confirm: unknown): void {
    if (confirm !== true) {
      throw new ApiError("INVALID_STATE", "An emergency warning needs the confirmation of a person.", { reason: "confirmation_required" });
    }
    if (!start) {
      if (this.current !== null) this.end("ended", actor);
      this.write();
      return;
    }
    const { enabled, minutes } = this.settings();
    if (!enabled) throw new ApiError("INVALID_STATE", "The emergency warning is switched off.", { reason: "feature_off", feature: "ews" });
    if (this.active() !== null) throw new ApiError("INVALID_STATE", "A warning is already in force.", { reason: "already_active" });
    const since = this.clock.wall().getTime();
    this.current = { actor, since, until: since + minutes * 60_000 };
    this.write();
    this.announce("EWS_STARTED", { actor, until: new Date(this.current.until).toISOString() });
  }
}
