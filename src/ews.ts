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
// person ends it, when it is switched off and, unless `ews.resume` is on, with a
// restart of the server. A warning that is resumed ends at the time it had.
import { renameSync, rmSync, writeFileSync } from "node:fs";
import type { Config } from "./config.ts";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";
import { JsonFile } from "./store.ts";

export const EWS_PTY = 31;
/** The warning in force, kept only while `ews.resume` is on. */
export const EWS_FILE = "ews-warning.json";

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
  /** Set by a start that brought a warning back, until it is told. */
  private resumed = false;
  private readonly store: JsonFile | null;
  /** What the store holds: null nothing, undefined not known yet. */
  private kept: string | null | undefined;
  private readonly clock: Clock;
  private readonly settings: () => Config["ews"];
  private readonly announce: (type: "EWS_STARTED" | "EWS_ENDED", payload: Record<string, unknown>) => void;

  constructor(clock: Clock, settings: () => Config["ews"], announce: (type: "EWS_STARTED" | "EWS_ENDED", payload: Record<string, unknown>) => void) {
    this.clock = clock;
    this.settings = settings;
    this.announce = announce;
    this.store = settings().folder === "" ? null : new JsonFile(settings().folder, EWS_FILE);
    this.restore();
    // Before anything else the order file says what is in force now.
    this.write();
    this.keep();
  }

  /** Brings back the warning of before the restart, only when that is chosen and it has time left. Any doubt ends it. */
  private restore(): void {
    const { enabled, resume, minutes } = this.settings();
    if (!enabled || !resume || this.store === null) return;
    let found: unknown;
    try {
      found = this.store.read();
    } catch (error) {
      console.error("the warning of before the restart cannot be read:", (error as Error).message);
      return;
    }
    if (!isObject(found) || found.version !== 1 || typeof found.actor !== "string" || typeof found.since !== "number" || typeof found.until !== "number") return;
    const now = this.clock.wall().getTime();
    const until = Math.min(found.until, found.since + minutes * 60_000);
    // A clock that reads earlier than the launch cannot tell how much time is left.
    if (!(found.since <= now && now < until)) return;
    this.current = { actor: found.actor.slice(0, 64), since: found.since, until };
    this.resumed = true;
  }

  /** Writes or removes the kept warning so that it matches what is in force and what is chosen. */
  private keep(): void {
    if (this.store === null) return;
    const found = this.settings().resume ? this.active() : null;
    const wanted = found === null ? null : JSON.stringify({ version: 1, ...found });
    if (wanted === this.kept) return;
    try {
      if (found === null) rmSync(this.store.path, { force: true });
      else this.store.write({ version: 1, ...found });
      this.kept = wanted;
    } catch (error) {
      console.error("the warning cannot be kept:", (error as Error).message);
      this.kept = undefined;
    }
  }

  /** Says `on` or `off` in the order file, replaced in one step; a failed write is tried again with the next reading. */
  private write(): void {
    const { file } = this.settings();
    if (file === "") return;
    const found = this.active();
    const content = found === null ? "off\n" : `on\n${orderText(this.message())}\n`;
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

  /** The text of a warning, with the name of its area when one is written, within the 64 characters of RDS. */
  private message(): string {
    const { text, area } = this.settings();
    return area === "" ? text : `${text} - ${area}`.slice(0, 64);
  }

  /** The text on air while a warning is in force; null without one. */
  text(): string | null {
    return this.active() === null ? null : this.message();
  }

  /** Whether the programmes play their emergency file now. */
  audio(): boolean {
    return this.active() !== null && this.settings().audio;
  }

  /** Ends a warning whose time is over or that was switched off; called with every reading. */
  tick(): void {
    if (this.current !== null && this.active() === null) this.end(this.settings().enabled ? "expired" : "switched_off");
    if (this.resumed && this.current !== null) {
      this.resumed = false;
      this.announce("EWS_STARTED", { actor: this.current.actor, until: new Date(this.current.until).toISOString(), resumed: true });
    }
    this.write();
    this.keep();
  }

  private end(reason: "expired" | "switched_off" | "ended", actor?: string): void {
    this.current = null;
    this.announce("EWS_ENDED", { reason, ...(actor === undefined ? {} : { actor }) });
  }

  view(rds: boolean) {
    const found = this.active();
    const { enabled, audio, minutes } = this.settings();
    return {
      enabled,
      active: found !== null,
      since: found === null ? null : new Date(found.since).toISOString(),
      until: found === null ? null : new Date(found.until).toISOString(),
      actor: found?.actor ?? null,
      audio,
      /** Whether the RDS is on: without it the warning has no FM signalling. */
      rds,
      text: this.message(),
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
      this.keep();
      return;
    }
    const { enabled, minutes } = this.settings();
    if (!enabled) throw new ApiError("INVALID_STATE", "The emergency warning is switched off.", { reason: "feature_off", feature: "ews" });
    if (this.active() !== null) throw new ApiError("INVALID_STATE", "A warning is already in force.", { reason: "already_active" });
    const since = this.clock.wall().getTime();
    this.current = { actor, since, until: since + minutes * 60_000 };
    this.write();
    this.keep();
    this.announce("EWS_STARTED", { actor, until: new Date(this.current.until).toISOString() });
  }
}
