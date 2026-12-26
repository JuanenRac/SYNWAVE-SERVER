// =============================================================================
// SYNWAVE - src/analyzer.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link to SYNWAVE-RF-ANALYZER; off until an address is configured. It asks
// (GET), and the one order it passes on is where the receiver listens (frequency,
// width, gain): reception only. What the analyzer does not answer is not shown: no
// figure is kept to stand in for it, and it never counts for or against the DAB
// mask. Its levels are relative and uncalibrated.
import { readFileSync } from "node:fs";
import { ApiError } from "./errors.ts";
import { MASK_LIMITS, RfAlarms, type MaskLimits } from "./rfAlarms.ts";
import { isObject } from "./schema.ts";
import type { Clock } from "./simulator.ts";

export { MASK_LIMITS, type MaskLimits };

export interface AnalyzerConfig {
  /** Empty: there is no analyzer and nothing is asked. */
  url: string;
  /** Sent as a Bearer token; empty for an analyzer of this computer that asks for none. */
  token: string;
  pollMs: number;
  timeoutMs: number;
  /** The mask of EN 300 401 clause 15.4 the alarm follows. */
  mask: MaskLimits;
}

export type Link = "off" | "waiting" | "ok" | "unreachable" | "refused" | "invalid";
export type Part = "summary" | "spectrum" | "waterfall" | "fm" | "dab";

export type AnalyzerDocument = "fm/history" | "campaigns" | "campaigns/run" | "campaigns/compare";

const PATHS: Record<Part, string> = {
  summary: "/api/v1/analyzer",
  spectrum: "/api/v1/analyzer/spectrum",
  waterfall: "/api/v1/analyzer/waterfall",
  fm: "/api/v1/analyzer/fm",
  dab: "/api/v1/analyzer/dab",
};
/** A waterfall is the largest answer; beyond this it is not read. */
const ANSWER_MAX = 8 * 1024 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

type Env = Record<string, string | undefined>;
type Document = Record<string, unknown>;

function number(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name] ?? "";
  const value = raw === "" ? fallback : /^[0-9]{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(value >= min && value <= max)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return value;
}

/** The address and the token are never repeated in an error: either may be a secret. */
export function analyzerConfigFrom(env: Env): AnalyzerConfig {
  const mask = (env.SYNWAVE_ANALYZER_DAB_MASK || "other_cases") as MaskLimits;
  if (!MASK_LIMITS.includes(mask)) throw new Error(`SYNWAVE_ANALYZER_DAB_MASK must be one of ${MASK_LIMITS.join(", ")}`);
  const config = {
    url: "",
    token: "",
    pollMs: number(env, "SYNWAVE_ANALYZER_POLL_MS", 500, 500, 60_000),
    timeoutMs: number(env, "SYNWAVE_ANALYZER_TIMEOUT_MS", 5000, 100, 60_000),
    mask,
  };
  const url = env.SYNWAVE_ANALYZER_URL ?? "";
  if (url === "") return config;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    throw new Error("SYNWAVE_ANALYZER_URL is not an address");
  }
  if (address.protocol !== "http:" && address.protocol !== "https:") throw new Error("SYNWAVE_ANALYZER_URL must be http or https");
  if (address.username !== "" || address.password !== "" || address.search !== "" || address.hash !== "") {
    throw new Error("SYNWAVE_ANALYZER_URL cannot carry a user, a password, a query or a fragment");
  }
  const allowed = env.SYNWAVE_ANALYZER_ALLOW_PLAINTEXT ?? "";
  if (!["", "0", "1"].includes(allowed)) throw new Error("SYNWAVE_ANALYZER_ALLOW_PLAINTEXT must be 0 or 1");
  if (address.protocol === "http:" && !LOOPBACK.has(address.hostname) && allowed !== "1") {
    throw new Error("SYNWAVE_ANALYZER_URL over http to another computer needs SYNWAVE_ANALYZER_ALLOW_PLAINTEXT=1");
  }
  config.url = url.replace(/\/+$/, "");
  const file = env.SYNWAVE_ANALYZER_TOKEN_FILE ?? "";
  if (file !== "") {
    try {
      config.token = readFileSync(file, "utf8").trim();
    } catch {
      throw new Error("SYNWAVE_ANALYZER_TOKEN_FILE cannot be read");
    }
    if (!/^[\x21-\x7e]{16,512}$/.test(config.token)) throw new Error("SYNWAVE_ANALYZER_TOKEN_FILE must hold 16 to 512 characters without spaces");
  }
  return config;
}

class Failure extends Error {
  constructor(readonly link: Link) {
    super(link);
  }
}

/** The most rows and levels of a row that can be asked of a waterfall. */
export const WATERFALL_ROWS_MAX = 600;
export const WATERFALL_COLS_MAX = 16_384;

/** Each stretch of a row as its strongest level, so that a narrow signal stays; null where the stretch has none. */
function strongest(levels: unknown[], cols: number): (number | null)[] {
  return Array.from({ length: cols }, (_, col) => {
    let top: number | null = null;
    const end = Math.floor(((col + 1) * levels.length) / cols);
    for (let at = Math.floor((col * levels.length) / cols); at < end; at++) {
      const level = levels[at];
      if (typeof level === "number" && (top === null || level > top)) top = level;
    }
    return top;
  });
}

/**
 * A waterfall cut to its `rows` newest rows (the analyzer gives the oldest first) with at most `cols` levels each;
 * `bin_hz` becomes the width of a level of the newest row. Without either, it is the document as it came.
 */
export function reduceWaterfall(document: Document, rows: number | null, cols: number | null): Document {
  if (!Array.isArray(document.rows) || (rows === null && cols === null)) return document;
  const kept: unknown[] = rows === null ? document.rows : document.rows.slice(-rows);
  if (cols === null) return { ...document, rows: kept };
  const newest = kept.at(-1);
  const width = isObject(newest) && Array.isArray(newest.levels) ? newest.levels.length : 0;
  return {
    ...document,
    ...(typeof document.bin_hz === "number" && width > cols ? { bin_hz: (document.bin_hz * width) / cols } : {}),
    rows: kept.map((row) => isObject(row) && Array.isArray(row.levels) && row.levels.length > cols ? { ...row, levels: strongest(row.levels, cols) } : row),
  };
}

/** The fields every answer of the analyzer carries; anything else is not an analyzer. */
function isAnswer(value: unknown): value is Document {
  return isObject(value) && ["waiting", "ok", "error"].includes(value.state as string) && Number.isInteger(value.sequence) &&
    typeof value.stale === "boolean" && (value.age_s === null || typeof value.age_s === "number") &&
    (value.simulated === null || typeof value.simulated === "boolean") && typeof value.calibrated === "boolean" &&
    typeof value.level_unit === "string";
}

export interface MaskView {
  limits: MaskLimits;
  exceeded: boolean | null;
  worst_margin_db: number | null;
  worst_offset_hz: number | null;
  simulated: boolean | null;
  measured_at: string | null;
}

export class AnalyzerLink {
  private link: Link;
  private readonly documents = new Map<Part, Document>();
  private answeredAt = 0;
  private busy = false;
  private worstOffset: number | null = null;
  /** The limits of the measurements and their verdicts. */
  readonly alarms: RfAlarms;

  constructor(private readonly config: AnalyzerConfig, private readonly clock: Clock, dataDir = "") {
    this.link = config.url === "" ? "off" : "waiting";
    this.alarms = new RfAlarms(clock, dataDir, config.mask);
  }

  get enabled(): boolean {
    return this.config.url !== "";
  }

  /** The DAB mask, as GET /api/v1/analyzer gives it. It only changes by measurements, never by their absence. */
  maskView(): MaskView {
    const { value, simulated, measured_at } = this.alarms.last("dab_mask");
    return {
      limits: this.alarms.settings("dab_mask").mask as MaskLimits, exceeded: this.alarms.settings("dab_mask").enabled ? this.alarms.exceeded("dab_mask") : null,
      worst_margin_db: typeof value === "number" ? value : null, worst_offset_hz: this.worstOffset, simulated, measured_at,
    };
  }

  /** Switches parts of the report of the analyzer, or puts a SIMULATED fault in its synthetic signal. */
  async options(changes: Document): Promise<Document> {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No analyzer is configured.", { reason: "no_analyzer" });
    const { status, document } = await this.order("options", changes);
    if (status === 400) throw new ApiError("INVALID_SCHEMA", "The analyzer does not take these options.", { reason: "options_not_accepted" });
    if (status === 404 || status === 409) {
      throw new ApiError("UNSUPPORTED_CAPABILITY", "This analyzer does not take this.", { reason: "analyzer_without_options" });
    }
    if (status !== 200 || !isObject(document) || !isObject(document.options)) {
      throw new ApiError("BUSY", "The analyzer did not take the order.", { reason: "analyzer_refused" });
    }
    void this.poll();
    return document.options;
  }

  /** The calibration profiles of the analyzer and whether the one selected holds now; null when nothing answers. */
  async calibration(): Promise<Document> {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No analyzer is configured.", { reason: "no_analyzer" });
    let answer: Response;
    let document: unknown = null;
    try {
      answer = await fetch(`${this.config.url}${PATHS.summary}/calibration`, {
        redirect: "error", signal: AbortSignal.timeout(this.config.timeoutMs),
        ...(this.config.token === "" ? {} : { headers: { authorization: `Bearer ${this.config.token}` } }),
      });
      if (answer.status === 200) document = await answer.json();
      else await answer.body?.cancel();
    } catch {
      throw new ApiError("BUSY", "The analyzer is not answering.", { reason: "analyzer_unreachable" });
    }
    if (answer.status === 404) throw new ApiError("UNSUPPORTED_CAPABILITY", "This analyzer has no calibration.", { reason: "analyzer_without_calibration" });
    if (!isObject(document) || !isObject(document.calibration_profiles)) throw new ApiError("BUSY", "The analyzer did not answer.", { reason: "analyzer_refused" });
    return document.calibration_profiles;
  }

  /** One step of the calibration (calibrationOrder.ts). It only changes how received figures are read. */
  async calibrate(order: Document): Promise<Document> {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No analyzer is configured.", { reason: "no_analyzer" });
    const { status, document } = await this.order("calibration", order);
    if (status === 400) throw new ApiError("INVALID_SCHEMA", "The analyzer does not take these figures.", { reason: "calibration_not_accepted" });
    if (status === 404) throw new ApiError("UNSUPPORTED_CAPABILITY", "This analyzer has no calibration.", { reason: "analyzer_without_calibration" });
    if (status === 409) throw new ApiError("INVALID_STATE", "No usable signal to measure.", { reason: "not_measured" });
    if (status !== 200 || !isObject(document) || !isObject(document.calibration_profiles)) {
      throw new ApiError("BUSY", "The analyzer did not take the order.", { reason: status === 500 ? "calibration_not_saved" : "analyzer_refused" });
    }
    void this.poll();
    return document.calibration_profiles;
  }

  /**
   * Passes on where the receiver should listen and gives back what the analyzer says is set. Reception only: there is
   * nothing here that could make anything transmit. The analyzer checks the ranges.
   */
  async tune(changes: Record<string, number>): Promise<Document> {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No analyzer is configured.", { reason: "no_analyzer" });
    const { status, document } = await this.order("tuning", changes);
    if (status === 400) throw new ApiError("INVALID_SCHEMA", "The analyzer does not take these figures.", { reason: "tuning_not_accepted" });
    if (status === 404 || status === 409) {
      throw new ApiError("UNSUPPORTED_CAPABILITY", "This analyzer cannot be tuned.", { reason: "analyzer_not_tunable" });
    }
    if (status !== 200 || !isObject(document) || !isObject(document.tuning)) {
      throw new ApiError("BUSY", "The analyzer did not take the order.", { reason: "analyzer_refused" });
    }
    void this.poll();
    return document.tuning;
  }

  /**
   * The campaigns and the FM history of the analyzer, handed on as they are: the analyzer checks every value and keeps
   * them. A report keeps its content type (JSON, CSV or PDF). `body` is given for an order.
   */
  async passThrough(path: AnalyzerDocument, query: string, body?: Document): Promise<{ type: string; data: Buffer }> {
    if (!this.enabled) throw new ApiError("UNSUPPORTED_CAPABILITY", "No analyzer is configured.", { reason: "no_analyzer" });
    let status = 0;
    let type = "";
    const chunks: Uint8Array[] = [];
    try {
      const answer = await fetch(`${this.config.url}${PATHS.summary}/${path}${query}`, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(this.config.timeoutMs, 10_000)),
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(this.config.token === "" ? {} : { authorization: `Bearer ${this.config.token}` }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      status = answer.status;
      type = answer.headers.get("content-type") ?? "";
      let size = 0;
      for await (const chunk of answer.body ?? []) {
        size += chunk.length;
        if (size > ANSWER_MAX) throw new Error("too large");
        chunks.push(chunk);
      }
    } catch {
      throw new ApiError("BUSY", "The analyzer is not answering.", { reason: "analyzer_unreachable" });
    }
    if (status === 400 || status === 413) throw new ApiError("INVALID_SCHEMA", "The analyzer does not take this.", { reason: "analyzer_not_accepted" });
    if (status === 404) throw new ApiError("UNSUPPORTED_CAPABILITY", "This analyzer does not have this.", { reason: "analyzer_without_document" });
    if (status === 409) throw new ApiError("INVALID_STATE", "The analyzer cannot do this now.", { reason: "analyzer_busy" });
    if (status !== 200 || !/^(application\/(json|pdf)|text\/csv)/.test(type)) throw new ApiError("BUSY", "The analyzer did not answer.", { reason: "analyzer_refused" });
    return { type, data: Buffer.concat(chunks) };
  }

  private async order(what: "tuning" | "options" | "calibration", changes: Document): Promise<{ status: number; document: unknown }> {
    let status = 0;
    let document: unknown;
    try {
      const answer = await fetch(`${this.config.url}${PATHS.summary}/${what}`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
        headers: { "content-type": "application/json", ...(this.config.token === "" ? {} : { authorization: `Bearer ${this.config.token}` }) },
        body: JSON.stringify(changes),
      });
      status = answer.status;
      if (status === 200) document = await answer.json();
      else await answer.body?.cancel();
    } catch {
      if (status !== 200) throw new ApiError("BUSY", "The analyzer is not answering.", { reason: "analyzer_unreachable" });
    }
    return { status, document };
  }

  /** The parts chosen here that the analyzer does not have so (it forgets them when it starts again). */
  private async keepFeatures(summary: Document): Promise<void> {
    const have = isObject(summary.options) && isObject(summary.options.features) ? summary.options.features : null;
    if (have === null) return;
    const differ = Object.fromEntries(Object.entries(this.alarms.features).filter(([name, on]) => name in have && have[name] !== on));
    if (Object.keys(differ).length > 0) await this.order("options", { features: differ });
  }

  private async get(part: Part): Promise<Document> {
    let text = "";
    try {
      const answer = await fetch(this.config.url + PATHS[part], {
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
        ...(this.config.token === "" ? {} : { headers: { authorization: `Bearer ${this.config.token}` } }),
      });
      if (answer.status !== 200) {
        await answer.body?.cancel();
        throw new Failure(answer.status === 401 || answer.status === 403 ? "refused" : "invalid");
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of answer.body ?? []) {
        size += chunk.length;
        if (size > ANSWER_MAX) throw new Failure("invalid");
        chunks.push(chunk);
      }
      text = Buffer.concat(chunks).toString("utf8");
    } catch (error) {
      throw error instanceof Failure ? error : new Failure("unreachable");
    }
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch {
      throw new Failure("invalid");
    }
    if (!isAnswer(document)) throw new Failure("invalid");
    return document;
  }

  /** Asks once; a poll still running is not doubled. It never throws. */
  async poll(): Promise<void> {
    if (!this.enabled || this.busy) return;
    this.busy = true;
    try {
      const summary = await this.get("summary");
      const before = this.documents.get("summary");
      // The large documents are asked again only when there is something new (also after a restart of the analyzer).
      if (before === undefined || before.sequence !== summary.sequence || before.state !== summary.state ||
          (summary.age_s as number) < (before.age_s as number)) {
        for (const part of ["spectrum", "waterfall", "fm", "dab"] as const) this.documents.set(part, await this.get(part));
      } else {
        const { state, error, age_s, stale } = summary;
        for (const [part, document] of this.documents) this.documents.set(part, { ...document, state, error, age_s, stale });
      }
      this.documents.set("summary", summary);
      this.link = "ok";
      this.answeredAt = this.clock.mono();
      this.judge(this.documents.get("dab") as Document, this.documents.get("fm") as Document);
      await this.keepFeatures(summary);
    } catch (error) {
      this.link = error instanceof Failure ? error.link : "invalid";
      this.documents.clear();
      // Measurements on both sides of a gap are not "in a row".
      this.alarms.gap();
    } finally {
      this.busy = false;
    }
  }

  /** The verdicts, and where the DAB mask is worst. */
  private judge(dab: Document, fm: Document): void {
    this.alarms.judge(dab, fm);
    const report = isObject(dab.dab) && isObject(dab.dab.mask) && isObject(dab.dab.mask.masks) ? dab.dab.mask.masks : {};
    const mask = report[this.alarms.settings("dab_mask").mask as string];
    if (dab.stale !== true && isObject(mask) && typeof mask.worst_offset_hz === "number") this.worstOffset = mask.worst_offset_hz;
  }

  view(part: Part): { enabled: boolean; link: Link; link_age_ms: number | null; reading: Document | null } {
    const age = this.link === "ok" ? this.clock.mono() - this.answeredAt : null;
    // A poll that stopped coming back is no answer either.
    const late = age !== null && age > this.config.pollMs + 5 * this.config.timeoutMs + 1000;
    const link = late ? "unreachable" : this.link;
    const document = link === "ok" ? this.documents.get(part) : undefined;
    return {
      enabled: this.enabled,
      link,
      link_age_ms: age === null ? null : Math.round(age),
      reading: document === undefined ? null :
        { ...document, age_s: typeof document.age_s === "number" ? document.age_s + (age as number) / 1000 : null },
    };
  }
}
