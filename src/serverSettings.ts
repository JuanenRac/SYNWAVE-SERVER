// =============================================================================
// SYNWAVE - src/serverSettings.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The settings of the server program that an administrator sees and changes from
// a client. What is saved goes to a file of the data folder and is laid over the
// environment at the next start: saved, then environment, then factory. No
// secret is ever answered: no token, password, key or path of a key, and an
// address that may carry one is shown without its path and query. An address
// never takes a password or token of the installation to another computer.
// What opens the network or touches the transmitter can only be read.
import { loadConfig, type Config } from "./config.ts";
import { ApiError } from "./errors.ts";
import { SEVERITIES } from "./contract.ts";
import { LANGUAGES } from "./noticeConfig.ts";
import { isObject } from "./schema.ts";
import { JsonFile } from "./store.ts";

export const SETTINGS_FILE = "server-settings.json";
export const GROUPS = ["session", "ews", "network", "stations", "analyzer", "mqtt", "updates", "notices", "system"] as const;

type Env = Record<string, string | undefined>;
type Value = number | boolean | string;
type Kind = "integer" | "boolean" | "text" | "choice";

interface Spec {
  key: string;
  group: (typeof GROUPS)[number];
  type: Kind;
  /** The variable that gives the same setting; a setting without one can only be read. */
  env?: string;
  get: (config: Config) => Value;
  /** The whole value, when what is shown leaves part of it out. */
  raw?: (config: Config) => Value;
  /** Why a value of the right type cannot be taken in this installation; null when it can. */
  check?: (value: string, env: Env) => string | null;
  /** Puts the value of another configuration in force; a setting without it waits for a restart. */
  apply?: (running: Config, next: Config) => void;
  editable?: boolean;
  /** A text that may be left empty. */
  emptyOk?: boolean;
  min?: number;
  max?: number;
  choices?: readonly string[];
  unit?: string;
  /** The text of the variable for a value; plain numbers, texts and 0 or 1 unless said. */
  write?: (value: Value) => string;
}

const text = (value: Value): string => (typeof value === "boolean" ? (value ? "1" : "0") : String(value));

/** A setting that a client may change. */
function open(spec: Omit<Spec, "editable"> & { env: string }): Spec {
  return { ...spec, editable: true };
}

/** A setting that is only shown: it is changed where the server is installed. */
function shown(spec: Omit<Spec, "editable" | "apply">): Spec {
  return { ...spec, editable: false };
}

/** An address without its user, password, path or query. */
function originOf(address: string): string {
  if (address === "") return "";
  const found = new URL(address);
  return `${found.protocol}//${found.host}`;
}

const HERE = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const HOST = /^[A-Za-z0-9.:_-]{1,253}$/;
const MAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;
const CHAT = /^(-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32})$/;

/** The host of an address or of a bare host name; "" when there is none. */
function hostIn(value: string): string {
  if (!value.includes("://")) return value.toLowerCase();
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A secret of the installation goes with the address: from a client it can only stay on the computer the environment
 * names, or come to this one.
 */
function guarded(value: string, env: Env, address: string, secrets: readonly string[]): string | null {
  if (value === "" || !secrets.some((name) => (env[name] ?? "") !== "")) return null;
  const host = hostIn(value);
  return HERE.has(host) || host === hostIn(env[address] ?? "") ? null : "holds_a_secret";
}

interface Shape {
  protocols: readonly string[];
  /** Only this computer. */
  here?: boolean;
  /** A query is part of the address (webhooks); never a user, a password or a fragment. */
  query?: boolean;
}

function addressProblem(value: string, shape: Shape): string | null {
  if (value === "") return null;
  let found: URL;
  try {
    found = new URL(value);
  } catch {
    return "bad_address";
  }
  const fits = shape.protocols.includes(found.protocol) && found.hostname !== "" && value.toLowerCase().startsWith(`${found.protocol}//`) &&
    found.username === "" && found.password === "" && found.hash === "" && (shape.query === true || found.search === "") &&
    (shape.here !== true || HERE.has(found.hostname));
  return fits ? null : "bad_address";
}

/** Entries separated by commas, each of the given shape. */
function listProblem(value: string, pattern: RegExp): string | null {
  const items = value.split(",").map((item) => item.trim()).filter(Boolean);
  return items.length <= 10 && items.every((item) => pattern.test(item)) ? null : "bad_address";
}

const hostProblem = (value: string): string | null => (value === "" || HOST.test(value) ? null : "bad_address");

const beyondOrigin = (value: string): boolean => value !== "" && value.replace(/\/$/, "") !== originOf(value);

/** An address a client may change; empty switches that link off. */
function address(spec: Omit<Spec, "editable" | "type" | "max"> & { env: string; check: NonNullable<Spec["check"]> }): Spec {
  return { ...spec, type: "text", max: 512, editable: true };
}

const SPECS: readonly Spec[] = [
  open({
    key: "session.duration_s", group: "session", type: "integer", env: "SYNWAVE_SESSION_TTL_MS", min: 300, max: 604_800, unit: "s",
    get: (c) => Math.floor(c.sessionTtlMs / 1000), write: (value) => String(Number(value) * 1000),
    apply: (running, next) => { running.sessionTtlMs = next.sessionTtlMs; },
  }),
  open({
    key: "panel.session_s", group: "session", type: "integer", env: "SYNWAVE_PANEL_SESSION_S", min: 60, max: 1800, unit: "s",
    get: (c) => c.panelSessionMs / 1000, apply: (running, next) => { running.panelSessionMs = next.panelSessionMs; },
  }),
  open({
    key: "session.per_account", group: "session", type: "integer", env: "SYNWAVE_SESSIONS_PER_ACCOUNT", min: 0, max: 1000,
    get: (c) => c.sessionsPerAccount, apply: (running, next) => { running.sessionsPerAccount = next.sessionsPerAccount; },
  }),
  open({
    key: "panel.pin", group: "session", type: "boolean", env: "SYNWAVE_PANEL_PIN",
    get: (c) => c.panelPin, apply: (running, next) => { running.panelPin = next.panelPin; },
  }),
  shown({ key: "panel.arm", group: "session", type: "boolean", env: "SYNWAVE_PANEL_ARM", get: (c) => c.panelArm }),
  shown({ key: "security.roles_edit", group: "session", type: "boolean", env: "SYNWAVE_ROLES_EDIT", get: (c) => c.rolesEdit.enabled }),
  shown({ key: "security.roles_edit_air", group: "session", type: "boolean", env: "SYNWAVE_ROLES_EDIT_AIR", get: (c) => c.rolesEdit.air }),
  open({
    key: "security.auth_failures_per_minute", group: "session", type: "integer", env: "SYNWAVE_AUTH_FAILURES_PER_MINUTE", min: 1, max: 1000,
    get: (c) => c.authFailuresPerMinute, apply: (running, next) => { running.authFailuresPerMinute = next.authFailuresPerMinute; },
  }),
  open({
    key: "security.login_failures_per_address", group: "session", type: "integer", env: "SYNWAVE_LOGIN_FAILURES_PER_ADDRESS", min: 0, max: 10_000,
    get: (c) => c.loginFailuresPerAddress, apply: (running, next) => { running.loginFailuresPerAddress = next.loginFailuresPerAddress; },
  }),

  open({
    key: "ews.enabled", group: "ews", type: "boolean", env: "SYNWAVE_EWS",
    get: (c) => c.ews.enabled, apply: (running, next) => { running.ews.enabled = next.ews.enabled; },
  }),
  open({
    key: "ews.audio", group: "ews", type: "boolean", env: "SYNWAVE_EWS_AUDIO",
    get: (c) => c.ews.audio, apply: (running, next) => { running.ews.audio = next.ews.audio; },
  }),
  open({
    key: "ews.text", group: "ews", type: "text", env: "SYNWAVE_EWS_TEXT", max: 64,
    get: (c) => c.ews.text, apply: (running, next) => { running.ews.text = next.ews.text; },
  }),
  open({
    key: "ews.area", group: "ews", type: "text", env: "SYNWAVE_EWS_AREA", max: 32, emptyOk: true,
    get: (c) => c.ews.area, apply: (running, next) => { running.ews.area = next.ews.area; },
  }),
  open({
    key: "ews.resume", group: "ews", type: "boolean", env: "SYNWAVE_EWS_RESUME",
    get: (c) => c.ews.resume, apply: (running, next) => { running.ews.resume = next.ews.resume; },
  }),
  open({
    key: "ews.max_minutes", group: "ews", type: "integer", env: "SYNWAVE_EWS_MINUTES", min: 1, max: 240, unit: "min",
    get: (c) => c.ews.minutes, apply: (running, next) => { running.ews.minutes = next.ews.minutes; },
  }),

  shown({ key: "network.host", group: "network", type: "text", env: "SYNWAVE_HOST", get: (c) => c.host }),
  shown({ key: "network.port", group: "network", type: "integer", env: "SYNWAVE_PORT", get: (c) => c.port }),
  shown({ key: "network.trust_proxy", group: "network", type: "boolean", env: "SYNWAVE_TRUST_PROXY", get: (c) => c.trustProxy }),
  shown({ key: "network.allowed_origins", group: "network", type: "text", env: "SYNWAVE_ALLOWED_ORIGINS", get: (c) => c.allowedOrigins.join(", ") }),
  shown({ key: "network.public_port", group: "network", type: "integer", env: "SYNWAVE_PUBLIC_PORT", get: (c) => c.pairing.publicPort }),
  open({
    key: "network.ws_max_clients", group: "network", type: "integer", env: "SYNWAVE_WS_MAX_CLIENTS", min: 0, max: 10_000,
    get: (c) => c.wsMaxClients, apply: (running, next) => { running.wsMaxClients = next.wsMaxClients; },
  }),
  open({
    key: "network.level_streams", group: "network", type: "integer", env: "SYNWAVE_LEVEL_STREAMS", min: 0, max: 256,
    get: (c) => c.levelStreams, apply: (running, next) => { running.levelStreams = next.levelStreams; },
  }),

  shown({ key: "stations.enabled", group: "stations", type: "boolean", env: "SYNWAVE_STATIONS_URL", get: (c) => c.stations.url !== "" }),
  address({
    key: "stations.url", group: "stations", env: "SYNWAVE_STATIONS_URL", get: (c) => c.stations.url,
    check: (value) => addressProblem(value, { protocols: ["http:"], here: true }),
    apply: (running, next) => { running.stations = next.stations; },
  }),
  open({
    key: "stations.orders_per_minute", group: "stations", type: "integer", env: "SYNWAVE_STATION_ORDERS_PER_MINUTE", min: 1, max: 1000,
    get: (c) => c.stationOrdersPerMinute,
  }),
  open({
    key: "stations.mux_control", group: "stations", type: "boolean", env: "SYNWAVE_MUX_CONTROL",
    get: (c) => c.muxControl.enabled, apply: (running, next) => { running.muxControl.enabled = next.muxControl.enabled; },
  }),
  shown({ key: "stations.reception_url", group: "stations", type: "text", env: "SYNWAVE_RECEPTION_URL", get: (c) => c.reception.url }),

  address({
    key: "analyzer.url", group: "analyzer", env: "SYNWAVE_ANALYZER_URL", get: (c) => c.analyzer.url,
    check: (value, env) => addressProblem(value, { protocols: ["http:", "https:"] }) ??
      guarded(value, env, "SYNWAVE_ANALYZER_URL", ["SYNWAVE_ANALYZER_TOKEN_FILE"]),
  }),
  open({
    key: "analyzer.poll_ms", group: "analyzer", type: "integer", env: "SYNWAVE_ANALYZER_POLL_MS", min: 500, max: 60_000, unit: "ms",
    get: (c) => c.analyzer.pollMs,
  }),
  open({
    key: "analyzer.timeout_ms", group: "analyzer", type: "integer", env: "SYNWAVE_ANALYZER_TIMEOUT_MS", min: 100, max: 60_000, unit: "ms",
    get: (c) => c.analyzer.timeoutMs,
  }),
  open({
    key: "analyzer.dab_mask", group: "analyzer", type: "choice", env: "SYNWAVE_ANALYZER_DAB_MASK", choices: ["other_cases", "critical_area"],
    get: (c) => c.analyzer.mask,
  }),

  shown({ key: "mqtt.enabled", group: "mqtt", type: "boolean", env: "SYNWAVE_MQTT_URL", get: (c) => c.mqttUrl !== "" }),
  address({
    key: "mqtt.broker", group: "mqtt", env: "SYNWAVE_MQTT_URL", get: (c) => originOf(c.mqttUrl), raw: (c) => c.mqttUrl,
    check: (value, env) => addressProblem(value, { protocols: ["mqtt:", "mqtts:", "ws:", "wss:"] }) ??
      guarded(value, env, "SYNWAVE_MQTT_URL", ["SYNWAVE_MQTT_USERNAME", "SYNWAVE_MQTT_PASSWORD"]),
  }),
  shown({ key: "mqtt.authenticated", group: "mqtt", type: "boolean", env: "SYNWAVE_MQTT_USERNAME", get: (c) => c.mqttSecurity.username !== undefined }),

  open({
    key: "updates.upload", group: "updates", type: "boolean", env: "SYNWAVE_UPDATE_UPLOAD",
    get: (c) => c.update.upload, apply: (running, next) => { running.update.upload = next.update.upload; },
  }),
  open({
    key: "updates.github", group: "updates", type: "boolean", env: "SYNWAVE_UPDATE_GITHUB",
    get: (c) => c.update.github, apply: (running, next) => { running.update.github = next.update.github; },
  }),
  open({
    key: "updates.system", group: "updates", type: "boolean", env: "SYNWAVE_UPDATE_SYSTEM",
    get: (c) => c.update.system === true, apply: (running, next) => { running.update.system = next.update.system; },
  }),
  shown({ key: "updates.simulate", group: "updates", type: "boolean", env: "SYNWAVE_UPDATE_SIMULATE", get: (c) => c.update.simulate }),
  open({
    key: "updates.check_hours", group: "updates", type: "integer", env: "SYNWAVE_UPDATE_CHECK_HOURS", min: 0, max: 720, unit: "h",
    get: (c) => c.update.checkHours, apply: (running, next) => { running.update.checkHours = next.update.checkHours; },
  }),
  open({
    key: "updates.max_mb", group: "updates", type: "integer", env: "SYNWAVE_UPDATE_MAX_MB", min: 1, max: 200, unit: "MB",
    get: (c) => c.update.maxBytes / (1024 * 1024), apply: (running, next) => { running.update.maxBytes = next.update.maxBytes; },
  }),

  shown({ key: "notices.webhook_enabled", group: "notices", type: "boolean", env: "SYNWAVE_NOTICE_WEBHOOK_URL", get: (c) => c.notices.url !== "" }),
  shown({ key: "notices.syslog_enabled", group: "notices", type: "boolean", env: "SYNWAVE_NOTICE_SYSLOG_HOST", get: (c) => c.notices.syslog !== undefined }),
  shown({ key: "notices.email_enabled", group: "notices", type: "boolean", env: "SYNWAVE_NOTICE_SMTP_HOST", get: (c) => c.notices.email !== undefined }),
  shown({ key: "notices.telegram_enabled", group: "notices", type: "boolean", env: "SYNWAVE_NOTICE_TELEGRAM_CHAT_ID", get: (c) => c.notices.telegram !== undefined }),
  address({
    key: "notices.webhook_url", group: "notices", env: "SYNWAVE_NOTICE_WEBHOOK_URL",
    get: (c) => originOf(c.notices.url), raw: (c) => c.notices.url,
    check: (value) => addressProblem(value, { protocols: ["http:", "https:"], query: true }),
  }),
  address({
    key: "notices.syslog_host", group: "notices", env: "SYNWAVE_NOTICE_SYSLOG_HOST",
    get: (c) => c.notices.syslog?.host ?? "", check: hostProblem,
  }),
  address({
    key: "notices.smtp_host", group: "notices", env: "SYNWAVE_NOTICE_SMTP_HOST", get: (c) => c.notices.email?.host ?? "",
    check: (value, env) => hostProblem(value) ??
      guarded(value, env, "SYNWAVE_NOTICE_SMTP_HOST", ["SYNWAVE_NOTICE_SMTP_PASSWORD", "SYNWAVE_NOTICE_SMTP_PASSWORD_FILE"]),
  }),
  address({
    key: "notices.email_to", group: "notices", env: "SYNWAVE_NOTICE_SMTP_TO", get: (c) => c.notices.email?.to.join(",") ?? "",
    check: (value) => listProblem(value, MAIL),
  }),
  address({
    key: "notices.telegram_chats", group: "notices", env: "SYNWAVE_NOTICE_TELEGRAM_CHAT_ID", get: (c) => c.notices.telegram?.chats.join(",") ?? "",
    check: (value) => listProblem(value, CHAT),
  }),
  open({
    key: "notices.name", group: "notices", type: "text", env: "SYNWAVE_NOTICE_NAME", max: 64,
    get: (c) => c.notices.name ?? "SYNWAVE",
  }),
  open({
    key: "notices.language", group: "notices", type: "choice", env: "SYNWAVE_NOTICE_LANGUAGE", choices: LANGUAGES,
    get: (c) => c.notices.language ?? "en",
  }),
  open({
    key: "notices.min_severity", group: "notices", type: "choice", env: "SYNWAVE_NOTICE_MIN_SEVERITY", choices: SEVERITIES,
    get: (c) => c.notices.minSeverity,
  }),
  open({
    key: "notices.escalate_minutes", group: "notices", type: "integer", env: "SYNWAVE_NOTICE_ESCALATE_MINUTES", min: 0, max: 1440, unit: "min",
    get: (c) => (c.notices.escalateMs ?? 0) / 60_000,
  }),
  open({
    key: "notices.escalate_times", group: "notices", type: "integer", env: "SYNWAVE_NOTICE_ESCALATE_TIMES", min: 1, max: 100,
    get: (c) => c.notices.escalateTimes ?? 3,
  }),
  open({
    key: "notices.per_minute", group: "notices", type: "integer", env: "SYNWAVE_NOTICE_PER_MINUTE", min: 0, max: 1000,
    get: (c) => c.notices.perMinute ?? 10,
  }),

  open({
    key: "system.backup_hours", group: "system", type: "integer", env: "SYNWAVE_BACKUP_HOURS", min: 1, max: 720, unit: "h",
    get: (c) => c.backup.hours, apply: (running, next) => { running.backup.hours = next.backup.hours; },
  }),
  open({
    key: "system.backup_keep", group: "system", type: "integer", env: "SYNWAVE_BACKUP_KEEP", min: 1, max: 365,
    get: (c) => c.backup.keep, apply: (running, next) => { running.backup.keep = next.backup.keep; },
  }),
  shown({ key: "system.backup_enabled", group: "system", type: "boolean", env: "SYNWAVE_BACKUP_DIR", get: (c) => c.backup.dir !== "" }),
  open({
    key: "system.history_interval_ms", group: "system", type: "integer", env: "SYNWAVE_HISTORY_INTERVAL_MS", min: 1000, max: 3_600_000, unit: "ms",
    get: (c) => c.historyIntervalMs,
  }),
  open({
    key: "system.transactions", group: "system", type: "boolean", env: "SYNWAVE_TXN_ENABLED",
    get: (c) => c.transactionsEnabled, apply: (running, next) => { running.transactionsEnabled = next.transactionsEnabled; },
  }),
  open({
    key: "system.transaction_ttl_ms", group: "system", type: "integer", env: "SYNWAVE_TXN_TTL_MS", min: 1000, max: 3_600_000, unit: "ms",
    get: (c) => c.transactionTtlMs, apply: (running, next) => { running.transactionTtlMs = next.transactionTtlMs; },
  }),
  open({
    key: "system.transaction_max_open", group: "system", type: "integer", env: "SYNWAVE_TXN_MAX_OPEN", min: 1, max: 1000,
    get: (c) => c.transactionMaxOpen, apply: (running, next) => { running.transactionMaxOpen = next.transactionMaxOpen; },
  }),
  open({
    key: "system.transaction_auto_revert", group: "system", type: "boolean", env: "SYNWAVE_TXN_AUTO_REVERT",
    get: (c) => c.transactionAutoRevert, apply: (running, next) => { running.transactionAutoRevert = next.transactionAutoRevert; },
  }),
  open({
    key: "system.audit_retention_days", group: "system", type: "integer", env: "SYNWAVE_AUDIT_RETENTION_DAYS", min: 0, max: 3650, unit: "d",
    get: (c) => c.auditRetentionDays, apply: (running, next) => { running.auditRetentionDays = next.auditRetentionDays; },
  }),
  shown({ key: "system.backend", group: "system", type: "choice", env: "SYNWAVE_BACKEND", choices: ["simulator", "supervisor"], get: (c) => c.backend }),
  shown({ key: "system.arm_enabled", group: "system", type: "boolean", env: "SYNWAVE_ARM_ENABLED", get: (c) => c.armEnabled }),
  shown({ key: "system.require_ceiling", group: "system", type: "boolean", env: "SYNWAVE_REQUIRE_CEILING", get: (c) => c.requireCeiling }),
  shown({ key: "system.simulator_control", group: "system", type: "boolean", env: "SYNWAVE_SIMULATOR_CONTROL", get: (c) => c.simulatorControl }),
  shown({ key: "system.simulator_carrier", group: "system", type: "boolean", env: "SYNWAVE_SIM_CARRIER", get: (c) => c.simulatorCarrier }),
  open({
    key: "continuity.enabled", group: "system", type: "boolean", env: "SYNWAVE_CONTINUITY",
    get: (c) => c.continuity.enabled, apply: (running, next) => { running.continuity.enabled = next.continuity.enabled; },
  }),
  shown({ key: "continuity.peer_receive", group: "system", type: "boolean", env: "SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256", get: (c) => c.continuity.peerTokenSha256 !== "" }),
  shown({ key: "continuity.peer_url", group: "system", type: "text", env: "SYNWAVE_CONTINUITY_PEER_URL", get: (c) => originOf(c.continuity.peerUrl) }),
  open({
    key: "recorder.enabled", group: "system", type: "boolean", env: "SYNWAVE_RECORDER",
    get: (c) => c.recorder.enabled, apply: (running, next) => { running.recorder.enabled = next.recorder.enabled; },
  }),
  open({
    key: "recorder.mark_alarms", group: "system", type: "boolean", env: "SYNWAVE_RECORDER_MARK_ALARMS",
    get: (c) => c.recorder.markAlarms, apply: (running, next) => { running.recorder.markAlarms = next.recorder.markAlarms; },
  }),
  shown({ key: "blackbox.enabled", group: "system", type: "boolean", env: "SYNWAVE_BLACKBOX_DIR", get: (c) => c.blackboxDir !== "" }),
  shown({ key: "system.restart_enabled", group: "system", type: "boolean", env: "SYNWAVE_RESTART_ENABLED", get: (c) => c.restartEnabled }),
];

export const SETTING_KEYS = SPECS.map((spec) => spec.key);
export const EDITABLE_KEYS = SPECS.filter((spec) => spec.editable).map((spec) => spec.key);

const BY_KEY = new Map(SPECS.map((spec) => [spec.key, spec]));

/** Why a value cannot be taken; null when it can. */
function problem(spec: Spec, value: unknown, env: Env): string | null {
  if (spec.type === "boolean") return typeof value === "boolean" ? null : "wrong_type";
  if (spec.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) return "wrong_type";
    return value < (spec.min as number) || value > (spec.max as number) ? "out_of_range" : null;
  }
  if (typeof value !== "string") return "wrong_type";
  if (spec.type === "choice") return (spec.choices as readonly string[]).includes(value) ? null : "not_a_choice";
  // eslint-disable-next-line no-control-regex
  if (value.length > (spec.max ?? 256) || /[\u0000-\u001f\u007f]/.test(value)) return "out_of_range";
  // Only an address may be empty, which switches its link off.
  if (spec.check === undefined) return value === "" && spec.emptyOk !== true ? "out_of_range" : null;
  return /\s/.test(value) && !value.includes(",") ? "bad_address" : spec.check(value, env);
}

function refused(key: string, reason: string): ApiError {
  return new ApiError("INVALID_SCHEMA", "The setting was refused.", { key, reason });
}

function overlay(env: Env, saved: ReadonlyMap<string, Value>): Env {
  const out: Env = { ...env };
  for (const [key, value] of saved) {
    const spec = BY_KEY.get(key) as Spec;
    out[spec.env as string] = (spec.write ?? text)(value);
  }
  return out;
}

/** The values that fit the environment: all of them together, or else one by one, leaving out those that do not. */
function fitting(env: Env, saved: ReadonlyMap<string, Value>): { config: Config; taken: Map<string, Value>; left: string[] } {
  try {
    return { config: loadConfig(overlay(env, saved)), taken: new Map(saved), left: [] };
  } catch {
    const taken = new Map<string, Value>();
    const left: string[] = [];
    let config = loadConfig(env);
    for (const [key, value] of saved) {
      try {
        config = loadConfig(overlay(env, new Map([...taken, [key, value]])));
        taken.set(key, value);
      } catch {
        left.push(key);
      }
    }
    return { config, taken, left };
  }
}

export interface Change {
  key: string;
  from: Value;
  to: Value;
}

export class ServerSettings {
  /** The configuration in force; a setting that applies at once is changed in it. */
  readonly config: Config;
  private readonly env: Env;
  private readonly file: JsonFile | null;
  private saved: Map<string, Value>;
  /**
   * Saved values this version or installation cannot use (written by a newer version before going back to this one, or
   * not fitting the environment). They stay in the file, so that they are there again after the next update.
   */
  private readonly unused: Map<string, unknown>;

  private constructor(env: Env, config: Config, file: JsonFile | null, saved: Map<string, Value>, unused = new Map<string, unknown>()) {
    this.unused = unused;
    this.env = env;
    this.config = config;
    this.file = file;
    this.saved = saved;
  }

  /**
   * The configuration of a start: what was saved over the environment. A saved file that cannot be used never stops the
   * server: it starts with the environment alone and says so.
   */
  static load(env: Env = process.env, warn: (message: string) => void = console.warn): ServerSettings {
    const folder = env.SYNWAVE_DATA_DIR ?? "";
    const plain = loadConfig(env);
    if (folder === "") return new ServerSettings(env, plain, null, new Map());
    const file = new JsonFile(folder, SETTINGS_FILE);
    const saved = new Map<string, Value>();
    const unused = new Map<string, unknown>();
    try {
      const document = file.read();
      const values = isObject(document) && isObject(document.values) ? document.values : {};
      if (document !== null && !(isObject(document) && isObject(document.values))) throw new Error("not a settings file");
      for (const [key, value] of Object.entries(values)) {
        const spec = BY_KEY.get(key);
        if (spec?.editable === true && problem(spec, value, env) === null) saved.set(key, value as Value);
        else {
          unused.set(key, value);
          warn(`saved setting ${key.slice(0, 64)} is not usable and is left out`);
        }
      }
    } catch {
      warn("the saved server settings cannot be read; they are set aside");
      try {
        file.setAside(Date.now());
      } catch {
        warn("the saved server settings cannot be set aside");
      }
    }
    const fit = fitting(env, saved);
    for (const key of fit.left) {
      unused.set(key, saved.get(key));
      warn(`saved setting ${key} does not fit the environment and is left out`);
    }
    return new ServerSettings(env, fit.config, file, fit.taken, unused);
  }

  /** What a backup carries: the values saved from a client; null without a data folder. */
  document(): { version: 1; values: Record<string, Value> } | null {
    return this.file === null ? null : { version: 1, values: Object.fromEntries(this.saved) };
  }

  /**
   * Puts back the values of a backup in place of the saved ones. A value this installation cannot take (another
   * environment, another version) is left out and named; the rest is restored.
   */
  restore(values: Readonly<Record<string, unknown>>): string[] {
    if (this.file === null) return Object.keys(values);
    const wanted = new Map<string, Value>();
    const left: string[] = [];
    for (const [key, value] of Object.entries(values)) {
      const spec = BY_KEY.get(key);
      if (spec?.editable === true && problem(spec, value, this.env) === null) wanted.set(key, value as Value);
      else left.push(key.slice(0, 64));
    }
    const fit = fitting(this.env, wanted);
    this.put(fit.taken, fit.config);
    return [...left, ...fit.left];
  }

  /** Forgets a saved value, so that the environment speaks again, only when it is the given one. */
  forget(key: string, value: Value): void {
    if (this.saved.get(key) === value) this.change({ [key]: null });
  }

  /** Writes the values in use and, unless the change named them, those this version leaves alone. */
  private write(saved: Map<string, Value>): void {
    this.file?.write({ version: 1, values: { ...Object.fromEntries(this.unused), ...Object.fromEntries(saved) } });
    this.saved = saved;
  }

  private put(saved: Map<string, Value>, next: Config): void {
    this.write(saved);
    for (const spec of SPECS) spec.apply?.(this.config, next);
  }

  view(): { groups: { id: string; items: Record<string, unknown>[] }[]; restart_pending: boolean } {
    let next = this.config;
    try {
      next = loadConfig(overlay(this.env, this.saved));
    } catch {
      // A file of the environment that went away since the start: show what runs.
    }
    const factory = loadConfig({});
    let pending = false;
    const item = (spec: Spec): Record<string, unknown> => {
      // What is shown only is what runs; what may be changed is what has been chosen.
      const shownFrom = spec.editable === true ? next : this.config;
      const value = spec.get(shownFrom);
      const whole = spec.raw ?? spec.get;
      if (spec.editable === true && spec.apply === undefined && whole(shownFrom) !== whole(this.config)) pending = true;
      return {
        key: spec.key, type: spec.type, value, default: spec.get(factory),
        // More is saved than is shown: the path or query of an address, which may hold a secret.
        ...(spec.raw === undefined ? {} : { redacted: beyondOrigin(spec.raw(shownFrom) as string) }),
        ...(spec.min === undefined ? {} : { min: spec.min }),
        ...(spec.max === undefined || spec.type !== "integer" ? {} : { max: spec.max }),
        ...(spec.choices === undefined ? {} : { choices: spec.choices }),
        ...(spec.unit === undefined ? {} : { unit: spec.unit }),
        editable: spec.editable === true && this.file !== null,
        applies: spec.apply === undefined ? "restart" : "now",
        source: this.saved.has(spec.key) ? "saved" : (this.env[spec.env as string] ?? "") !== "" ? "environment" : "default",
      };
    };
    const groups = GROUPS.map((id) => ({ id, items: SPECS.filter((spec) => spec.group === id).map(item) }));
    return { groups, restart_pending: pending };
  }

  /** All of the changes or none; null takes a setting back to what the environment or the factory say. */
  change(changes: unknown): Change[] {
    if (!isObject(changes) || Object.keys(changes).length === 0 || Object.keys(changes).length > SPECS.length) {
      throw refused("changes", "wrong_type");
    }
    const saved = new Map(this.saved);
    for (const [key, value] of Object.entries(changes)) {
      const spec = BY_KEY.get(key);
      if (spec === undefined) throw refused(key.slice(0, 64), "unknown_key");
      if (spec.editable !== true) throw refused(key, "read_only");
      if (this.file === null) throw refused(key, "no_data_folder");
      if (value === null) saved.delete(key);
      else {
        const wrong = problem(spec, value, this.env);
        if (wrong !== null) throw refused(key, wrong);
        saved.set(key, value as Value);
      }
    }
    let next: Config;
    try {
      next = loadConfig(overlay(this.env, saved));
    } catch {
      throw refused(Object.keys(changes)[0] as string, "conflict");
    }
    const before = loadConfig(overlay(this.env, this.saved));
    for (const key of Object.keys(changes)) this.unused.delete(key);
    this.write(saved);
    return Object.keys(changes).map((key) => {
      const spec = BY_KEY.get(key) as Spec;
      spec.apply?.(this.config, next);
      return { key, from: spec.get(before), to: spec.get(next) };
    });
  }
}
