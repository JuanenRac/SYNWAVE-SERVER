// =============================================================================
// SYNWAVE - src/broadcast.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What SYNWAVE-BROADCAST says it is generating: the status file of synwave-fm
// (docs/FM.md there), read and never written. Its figures are those of a
// simulated or recorded signal, never of hardware. Only known fields pass.
import { readFileSync, statSync } from "node:fs";
import { isObject } from "./schema.ts";

/** A status older than this comes from a program that stopped writing. */
export const BROADCAST_STALE_MS = 5000;
const STATUS_MAX = 64 * 1024;

const MPX = ["deviation_peak_hz", "limit_hz", "over_limit_ms", "power_dbr", "window_s", "stereo", "pilot_deviation_hz", "pilot_frequency_hz",
  "left_db", "right_db", "rds_deviation_hz", "rds_synchronised", "rds_blocks_good", "rds_blocks_bad"] as const;
const RDS = ["pi", "ps", "rt", "pty", "ptyn", "tp", "ta", "ms", "di"] as const;
const UECP = ["accepted", "rejected", "ignored", "other_address", "refused"] as const;
const EWS = ["active", "audio", "activations", "errors"] as const;

type Values = Record<string, number | string | boolean | null>;

/** The named fields that hold a plain value; null when there is no object. */
function pick(source: unknown, names: readonly string[]): Values | null {
  if (!isObject(source)) return null;
  return Object.fromEntries(names.map((name) => {
    const value = source[name];
    const plain = typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
    return [name, plain ? value : typeof value === "string" ? value.slice(0, 128) : null];
  }));
}

export interface BroadcastStatus {
  enabled: boolean;
  link: "off" | "ok" | "stale" | "unreadable";
  origin: "SIMULATED" | "FILE" | null;
  age_ms: number | null;
  mpx: Record<string, unknown> | null;
  rds_set: Values | null;
  uecp: Values | null;
  ews: Values | null;
}

export function readBroadcast(file: string, now: number): BroadcastStatus {
  const nothing = { origin: null, age_ms: null, mpx: null, rds_set: null, uecp: null, ews: null };
  if (file === "") return { enabled: false, link: "off", ...nothing };
  try {
    const found = statSync(file);
    if (!found.isFile() || found.size > STATUS_MAX) throw new Error("not a status file");
    const report = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isObject(report) || report.service !== "synwave-fm") throw new Error("not a status of synwave-fm");
    const age = Math.max(0, Math.round(now - found.mtimeMs));
    const mpx = pick(report.mpx, MPX);
    return {
      enabled: true,
      link: age > BROADCAST_STALE_MS ? "stale" : "ok",
      origin: report.origin === "SIMULATED" || report.origin === "FILE" ? report.origin : null,
      age_ms: age,
      mpx: mpx === null ? null : { ...mpx, rds: pick((report.mpx as Record<string, unknown>).rds, RDS) },
      rds_set: pick(report.rds_set, RDS),
      uecp: pick(report.uecp, UECP),
      ews: pick(report.ews, EWS),
    };
  } catch {
    return { enabled: true, link: "unreadable", ...nothing };
  }
}

const SUPERVISION = ["on_air", "alarms", "changes", "packets_sent", "output_errors", "tcp_clients", "tcp_refused"] as const;
const SOURCE = ["input", "health", "good", "damaged", "blank", "lost", "duplicated", "reordered", "restarts", "refused", "silent_ms"] as const;

export interface SupervisionStatus {
  enabled: boolean;
  link: "off" | "ok" | "stale" | "unreadable";
  age_ms: number | null;
  /** The source on air, the alarms and the counters of the output; null when nothing can be said. */
  state: Values | null;
  inputs: (Values & { open: boolean; connected: boolean | null })[];
}

/** The status file of synwave-broadcastd (docs/RUNNING.md there), the supervision of the two sources; read only. */
export function readSupervision(file: string, now: number): SupervisionStatus {
  const nothing = { age_ms: null, state: null, inputs: [] };
  if (file === "") return { enabled: false, link: "off", ...nothing };
  try {
    const found = statSync(file);
    if (!found.isFile() || found.size > STATUS_MAX) throw new Error("not a status file");
    const report = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isObject(report) || report.service !== "synwave-broadcastd" || !Array.isArray(report.inputs)) throw new Error("not a status of synwave-broadcastd");
    const age = Math.max(0, Math.round(now - found.mtimeMs));
    return {
      enabled: true,
      link: age > BROADCAST_STALE_MS ? "stale" : "ok",
      age_ms: age,
      state: pick(report, SUPERVISION),
      inputs: report.inputs.slice(0, 2).filter(isObject).map((item) => ({
        ...(pick(item, SOURCE) as Values),
        // The service says `open` only for a source it could not open yet (`input_retry`).
        open: item.open !== false,
        // Only a tcp source has a connection.
        connected: typeof item.connected === "boolean" ? item.connected : null,
      })),
    };
  } catch {
    return { enabled: true, link: "unreadable", ...nothing };
  }
}
