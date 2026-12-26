// =============================================================================
// SYNWAVE - src/hmi/processorLink.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The audio processor on the screen, over the USB cable (docs/HMI_USB.md). While the screen says which unit it shows,
// its state and meters are read with the token of the bridge and sent to it. A change carries the name and PIN of a
// person: the bridge signs that person in, makes the one change and signs out; the server decides what is allowed.
import { isObject } from "../schema.ts";

/** How often the meters are read while the screen shows them, and the settings. */
export const METERS_MS = 200;
export const SETTINGS_MS = 1000;
/** Wrong names and PINs in a minute before the bridge stops passing changes on. */
const REFUSALS_A_MINUTE = 4;

export interface ProcessorLinkOptions {
  server: string;
  token: () => string;
  now: () => number;
  /** A message for the screen: PROC, or PROC_RESULT with its identifier. */
  send: (kind: "state" | "result", commandId: number, payload: string) => void;
}

type Json = Record<string, any>;

const UNIT = /^(fm|dab):[1-8]$/;
const pair = (value: unknown) => (Array.isArray(value) ? value.slice(0, 2) : [null, null]);

export class ProcessorLink {
  private readonly options: ProcessorLinkOptions;
  private unit = "";
  private session = 0;
  private settings: { at: number; unit: Json; presets: Json[]; units: string[] } | null = null;
  private metersAt = -Infinity;
  private asking = false;
  private refusals: number[] = [];
  private results = new Map<number, string>();

  constructor(options: ProcessorLinkOptions) {
    this.options = options;
  }

  forget(): void {
    this.session++;
    this.unit = "";
    this.settings = null;
    this.results.clear();
  }

  /** PROC_VIEW: the unit the screen shows; "" closes it. */
  view(document: Json): void {
    const unit = typeof document.unit === "string" && UNIT.test(document.unit) ? document.unit : "";
    if (unit === this.unit) return;
    this.unit = unit;
    this.settings = null;
    this.metersAt = -Infinity;
  }

  tick(): void {
    if (this.unit === "" || this.asking || this.options.now() - this.metersAt < METERS_MS) return;
    this.metersAt = this.options.now();
    this.asking = true;
    void this.read().finally(() => (this.asking = false));
  }

  private async call(path: string, token: string, body?: unknown): Promise<{ status: number; data: any; error: string }> {
    const response = await fetch(this.options.server + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    const document = (await response.json()) as Json;
    const error = isObject(document.error) ? String((isObject(document.error.details) && document.error.details.reason) || document.error.code) : "";
    return { status: response.status, data: document.data, error };
  }

  private async read(): Promise<void> {
    const { unit, session } = this;
    const token = this.options.token();
    const current = () => session === this.session && unit === this.unit;
    try {
      if (token === "") throw new Error("no token");
      if (this.settings === null || this.options.now() - this.settings.at >= SETTINGS_MS) {
        const all = await this.call("/api/processor", token);
        if (!current()) return;
        const found = all.status === 200 ? (all.data.units as Json[]).find((one) => one.id === unit) : undefined;
        if (found === undefined) throw new Error("not offered");
        this.settings = {
          at: this.options.now(), unit: found,
          units: (all.data.units as Json[]).map((one) => String(one.id)),
          presets: (all.data.presets as Json[]).filter((one) => one.band === found.band).slice(0, 12)
            .map((one) => (String(one.id).startsWith("factory:") ? { id: one.id } : { id: one.id, name: one.name })),
        };
      }
      const meters = await this.call(`/api/processor/meters?unit=${unit}`, token);
      if (!current()) return;
      if (meters.status !== 200) throw new Error("no meters");
      const frame = meters.data as Json;
      const reduction = frame.reduction as Json;
      const { unit: found, presets, units } = this.settings;
      this.options.send("state", 0, JSON.stringify({
        unit, on: frame.on, bypass: frame.bypass, units, presets,
        stages: Object.fromEntries(Object.entries(found.values as Json).filter(([, value]) => typeof value === "boolean")),
        active: frame.active,
        in: [...pair(frame.input.rms_dbfs), ...pair(frame.input.peak_dbfs)],
        out: [...pair(frame.output.rms_dbfs), ...pair(frame.output.peak_dbfs)],
        lufs: [frame.loudness.momentary_lufs, frame.loudness.short_lufs, frame.loudness.integrated_lufs],
        agc: reduction.agc_gain_db, bands: reduction.band_reduction_db, lim: reduction.limiter_reduction_db, lev: reduction.leveller_gain_db,
        spi: frame.spectrum.input_db, spo: frame.spectrum.output_db,
        dev: frame.mpx?.deviation_peak_hz ?? null, pwr: frame.mpx?.power_dbr ?? null,
      }));
    } catch {
      if (current()) this.options.send("state", 0, JSON.stringify({ unit, error: "unavailable" }));
    }
  }

  private answer(id: number, status: "completed" | "rejected" | "failed", reason = ""): void {
    const payload = JSON.stringify({ status, reason: reason.slice(0, 64) });
    this.results.set(id, payload);
    if (this.results.size > 16) this.results.delete(this.results.keys().next().value as number);
    this.options.send("result", id, payload);
  }

  /** PROC_ORDER: one change of one unit, in the name of a person who gives the PIN. A repeat is never done twice. */
  async order(id: number, document: Json): Promise<void> {
    if (id === 0) return this.options.send("result", 0, JSON.stringify({ status: "rejected", reason: "bad_request" }));
    const known = this.results.get(id);
    if (known !== undefined) {
      if (known !== "") this.options.send("result", id, known);
      return;
    }
    this.results.set(id, "");
    const { unit, user, pin, on, bypass, preset } = document;
    if (typeof unit !== "string" || !UNIT.test(unit) || typeof user !== "string" || typeof pin !== "string") return this.answer(id, "rejected", "bad_request");
    const change = {
      ...(typeof on === "boolean" ? { on } : {}), ...(typeof bypass === "boolean" ? { bypass } : {}), ...(typeof preset === "string" ? { preset } : {}),
    };
    if (Object.keys(change).length === 0) return this.answer(id, "rejected", "bad_request");
    const token = this.options.token();
    if (token === "") return this.answer(id, "failed", "no_token");
    const now = this.options.now();
    this.refusals = this.refusals.filter((at) => now - at < 60_000);
    if (this.refusals.length >= REFUSALS_A_MINUTE) return this.answer(id, "rejected", "held_back");
    const session = this.session;
    try {
      const signed = await this.call("/api/auth/pin-login", token, { user, pin });
      if (signed.status !== 200) {
        this.refusals.push(this.options.now());
        if (session === this.session) this.answer(id, "rejected", signed.error);
        return;
      }
      const person = String(signed.data.token);
      try {
        const done = await this.call(`/api/processor/units/${unit}`, person, change);
        if (session !== this.session) return;
        if (done.status === 200) {
          this.settings = null;
          this.answer(id, "completed");
        } else this.answer(id, "rejected", done.error);
      } finally {
        await this.call("/api/auth/logout", person, {}).catch(() => {});
      }
    } catch {
      // sent and not answered: it may or may not have been done, and the screen reads the state again
      if (session === this.session) this.answer(id, "failed", "server_unreachable");
    }
  }
}
