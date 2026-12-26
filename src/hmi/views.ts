// =============================================================================
// SYNWAVE - src/hmi/views.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What the screen is told over USB, made from the answers of this server: STATE, the pages of its lists and its
// settings. The same rules as core/link/server_state.hpp, core/lists.hpp and core/panel_settings.hpp of SYNWAVE-HMI:
// anything missing, old or not understood is UNKNOWN or not available, never healthy and never empty.
import { isObject } from "../schema.ts";
import { SEVERITIES } from "../shared.ts";
import { crc32c } from "./frame.ts";

export interface StateReport {
  state: string;
  rf: string;
  alarm: string;
  age_ms: number;
  /** Set when the server says whether the equipment was ever set up. */
  commissioned?: boolean;
  /** The readings are those of the simulator. An older screen ignores it. */
  simulated?: boolean;
}

export const UNKNOWN_STATE: StateReport = { state: "UNKNOWN", rf: "UNKNOWN", alarm: "UNKNOWN", age_ms: 0 };

const LEVELS: readonly string[] = ["NONE", ...SEVERITIES];
const STATES: Record<string, string> = {
  TX_ACTIVE: "TX_ACTIVE", STOPPING: "TX_ACTIVE", FAULT_MUTED: "FAULT_LATCHED", RECOVERY_REQUIRED: "RECOVERY_CHECK",
  READY_MUTED: "ARMED_MUTED", VALIDATING: "CONFIG_VALIDATING", PREPARING: "CONFIG_PREPARING",
};

/** The `data` of an answer with status ok. */
export function answerData(body: string | null): Record<string, unknown> | null {
  if (body === null) return null;
  try {
    const document = JSON.parse(body) as unknown;
    return isObject(document) && document.status === "ok" && isObject(document.data) ? document.data : null;
  } catch {
    return null;
  }
}

export function reportFromServer(systemBody: string | null, telemetryBody: string | null, alarmsBody: string | null): StateReport {
  const system = answerData(systemBody);
  const telemetry = answerData(telemetryBody);
  const alarms = answerData(alarmsBody);
  const transmitter = system?.transmitter;
  const readings = telemetry?.readings;
  const list = alarms?.alarms;
  if (system === null || !isObject(transmitter) || !Array.isArray(readings) || readings.length === 0 || !Array.isArray(list)) return UNKNOWN_STATE;
  // the age of the oldest reading; a reading without an age was never taken
  let age = 0;
  for (const reading of readings as unknown[]) {
    const value = isObject(reading) ? reading.age_ms : undefined;
    if (typeof value !== "number" || !(value >= 0 && value <= 4e9)) return UNKNOWN_STATE;
    age = Math.max(age, value);
  }
  let worst = 0;
  for (const alarm of list as unknown[]) {
    if (!isObject(alarm) || typeof alarm.active !== "boolean") return UNKNOWN_STATE;
    if (!alarm.active) continue;
    const level = LEVELS.indexOf(String(alarm.severity));
    if (level <= 0) return UNKNOWN_STATE;
    worst = Math.max(worst, level);
  }
  const health = String(system.health);
  const running = ["ONLINE", "DEGRADED", "WARNING", "MAINTENANCE"].includes(health);
  if (!running && health !== "ERROR" && health !== "CRITICAL") return UNKNOWN_STATE;
  if (health === "ERROR") worst = Math.max(worst, 3);
  if (health === "CRITICAL") worst = 4;
  const named = String(transmitter.state);
  const state = Object.hasOwn(STATES, named) ? STATES[named]! : named === "STOPPED" && running ? "DISARMED_READY" : null;
  if (state === null) return UNKNOWN_STATE;
  const rf = String(transmitter.rf_condition);
  return {
    state, rf: ["MUTED", "ACTIVE", "FAULT-MUTED"].includes(rf) ? rf : "UNKNOWN", alarm: LEVELS[worst]!, age_ms: Math.floor(age),
    ...(system.simulated === true ? { simulated: true } : {}),
  };
}

/** The request to mute as GET /api/v1/system tells it: REQUESTED, CONFIRMED, UNCONFIRMED or nothing. */
export function muteRequestOf(systemBody: string | null): string {
  const transmitter = answerData(systemBody)?.transmitter;
  const request = isObject(transmitter) ? transmitter.mute_request : undefined;
  return isObject(request) && typeof request.status === "string" ? request.status : "";
}

export const LISTS: Record<string, { path: string; key: string }> = {
  stations: { path: "/api/v1/programs", key: "programs" },
  inputs: { path: "/api/v1/streams", key: "streams" },
  alarms: { path: "/api/v1/alarms", key: "alarms" },
};

export const MAX_ROWS = 20;
const MAX_ROW_BYTES = 48;

export interface Row {
  id: string;
  title: string;
  text: string;
  state: string;
  chosen: string;
  level: number;
}

/** At most 48 bytes, without cutting a letter; control characters become spaces. */
export function shortText(value: unknown): string {
  if (typeof value !== "string") return "";
  const bytes = Buffer.from(value, "utf8");
  let end = Math.min(bytes.length, MAX_ROW_BYTES);
  while (end < bytes.length && end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString("utf8", 0, end).replace(/[\x00-\x1f]/g, " ");
}

function rowOf(kind: string, item: unknown): Row | null {
  if (!isObject(item)) return null;
  const row: Row = { id: "", title: "", text: "", state: "", chosen: "", level: 0 };
  if (kind === "stations") {
    Object.assign(row, { id: shortText(item.id), title: shortText(item.name), text: shortText(item.kind), state: shortText(item.source), chosen: shortText(item.selected) });
    row.level = row.state === "none" ? 2 : row.state === "backup" || row.state === "emergency" ? 1 : 0;
  } else if (kind === "inputs") {
    const described = `${typeof item.kind === "string" ? item.kind : ""}  ${typeof item.address === "string" ? item.address : ""}`;
    Object.assign(row, { id: shortText(item.id), title: shortText(item.name), text: shortText(described), state: shortText(item.state) });
    row.level = row.state === "ok" ? 0 : row.state === "blocked" ? 1 : 2;
  } else {
    if (typeof item.active !== "boolean") return null;
    const updated = typeof item.updated_at === "string" ? item.updated_at.slice(0, 16) : "";
    Object.assign(row, { id: shortText(item.alarm_id), title: shortText(item.code), text: shortText(item.severity), state: shortText(updated) });
    row.level = !item.active ? 0 : item.severity === "CRITICAL" || item.severity === "ERROR" ? 2 : 1;
  }
  return row.title === "" ? null : row;
}

/** The payload of a PAGE from the answer of the server; null when it cannot be read. */
export function pageFromServer(kind: string, body: string | null, offset: number, limit: number): string | null {
  const list = answerData(body)?.[LISTS[kind]?.key ?? ""];
  if (!Array.isArray(list)) return null;
  const rows: Row[] = [];
  let total = 0;
  for (const item of list as unknown[]) {
    const row = rowOf(kind, item);
    if (row === null) continue;
    if (total >= offset && rows.length < Math.min(limit, MAX_ROWS)) rows.push(row);
    total++;
  }
  const make = () => JSON.stringify({ list: kind, offset, total, rows });
  let payload = make();
  // a page that would not fit in a frame is sent shorter; the total stays
  while (Buffer.byteLength(payload) > 4096 && rows.length > 0) {
    rows.pop();
    payload = make();
  }
  return payload;
}

export interface PanelSettings {
  ledEnabled: boolean;
  brightness: number;
  maxCurrentMa: number;
  ledReport: boolean;
  /** 0: not sent, the screen keeps its own lock time. */
  sessionIdleS: number;
}

export function settingsCrc(s: PanelSettings): number {
  return crc32c(Buffer.from([Number(s.ledEnabled), s.brightness, s.maxCurrentMa, Number(s.ledReport), s.sessionIdleS].join(";")));
}

export function configPayload(s: PanelSettings): string {
  return JSON.stringify({
    version: 1, crc: settingsCrc(s),
    led: { enabled: s.ledEnabled, brightness: s.brightness, max_current_ma: s.maxCurrentMa, report: s.ledReport },
    ...(s.sessionIdleS === 0 ? {} : { session_idle_s: s.sessionIdleS }),
  });
}
