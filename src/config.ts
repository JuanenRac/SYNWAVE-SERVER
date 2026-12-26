// =============================================================================
// SYNWAVE - src/config.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseAlarmDelays, type AlarmDelays } from "./alarmTiming.ts";
import { analyzerConfigFrom, type AnalyzerConfig } from "./analyzer.ts";
import { parseLimits, type Limits } from "./limits.ts";
import { dabChainsConfigFrom, type DabChainConfig } from "./dabChain.ts";
import { stationsConfigFrom, type StationsConfig } from "./stations.ts";
import { mqttSecurityFrom, type MqttSecurity } from "./mqttSecurity.ts";
import { noticesFrom, type NoticeConfig } from "./noticeConfig.ts";
import { parseTiming, type Timing } from "./reference.ts";
import type { PairingConfig } from "./pairing.ts";
import { receptionConfigFrom, type ReceptionConfig } from "./reception.ts";
import { serviceUnitsFrom } from "./serviceStats.ts";
import type { UpdateConfig } from "./update/manager.ts";
import { muxControlConfigFrom, type MuxControlConfig } from "./muxControl.ts";
import { continuityConfigFrom, type ContinuityConfig } from "./continuity.ts";
import { recorderConfigFrom, type RecorderConfig } from "./recorder.ts";

export interface Config {
  host: string;
  port: number;
  /** Empty: no MQTT connection is made. */
  mqttUrl: string;
  /** User, password and authority for the broker; none by default. */
  mqttSecurity: MqttSecurity;
  /** Empty: there are no users, so only health and information answer. */
  securityFile: string;
  /** Folder for the state and the users; empty: everything is kept in memory and there are no users with a password. */
  dataDir: string;
  /** The data sources of RDS: internal hosts they may reach and the folder of the file ones. */
  rdsSources: { hosts: string[]; folder: string };
  /** A file that exists while the clock is synchronised; "" trusts the clock. */
  clockSyncFile: string;
  /** Key that encrypts the secrets of the one-time codes; empty: secret.key in the data folder. */
  secretKeyFile: string;
  /** How long a session lasts after signing in with a password. */
  sessionTtlMs: number;
  /** Signing in on the screen of the equipment with a PIN; off unless switched on. */
  panelPin: boolean;
  /** A PIN session of the screen may arm and activate, when the role may. */
  panelArm: boolean;
  /** How long a session signed in with a PIN lasts. */
  panelSessionMs: number;
  /** The emergency warning (ews.ts): whether it may be launched, its audio, its text and its longest time. */
  ews: { enabled: boolean; audio: boolean; text: string; minutes: number; file: string; area: string; resume: boolean; folder: string };
  /** Entries of the audit kept in memory, in the state file and in backups; without a data folder, all there is. */
  auditKept: number;
  /** Days a line of the audit stays in the database; 0: it is never removed. */
  auditRetentionDays: number;
  /** Ed25519 key that signs audit exports; null: exports are not signed. */
  auditSigningKey: KeyObject | null;
  /** Backups made by the server itself; off without a folder. */
  backup: { dir: string; passphraseFile: string; hours: number; keep: number };
  /** SHA-256 of the token that may read /metrics; empty: there is no such route. */
  metricsTokenSha256: string;
  /** Who is asked about the RF and told to mute: the simulator, or the supervisor through its socket. */
  backend: "simulator" | "supervisor";
  /** The local socket of the supervisor; used with the supervisor backend only. */
  supervisorSocket: string;
  /** Accepts the orders to arm and to activate, towards the simulated supervisor only. Off unless asked for. */
  armEnabled: boolean;
  /** Nothing is armed while no ceiling of the output level is in force. On unless switched off. */
  requireCeiling: boolean;
  /** Lets an authorised user inject faults into the simulator. */
  simulatorControl: boolean;
  /** The simulated readings show a carrier (power, deviation on air). Nothing is emitted; off unless asked for. */
  simulatorCarrier: boolean;
  /** How often the simulator takes a reading. */
  samplePeriodMs: number;
  /** How often a line of the history of the readings is kept. */
  historyIntervalMs: number;
  /** Days of history kept in the data folder. */
  historyDays: number;
  /** Whether SYNWAVE_HISTORY_DAYS was given. */
  historyDaysChosen: boolean;
  /** A reading older than this is STALE. A simulator value, not an engineering limit. */
  freshnessMs: number;
  /** Time a configuration transaction has to be committed. */
  transactionTtlMs: number;
  /** Switch of the configuration transactions; off, none can be created. */
  transactionsEnabled: boolean;
  /** Most settings one transaction may carry. */
  transactionMaxSettings: number;
  /** Most transactions that may be open (not yet committed or ended) at once. */
  transactionMaxOpen: number;
  /** After a commit that failed, put the settings that were in force back and read them back. */
  transactionAutoRevert: boolean;
  /** Limits the settings are checked against before a transaction is prepared; null: no limits file. */
  transactionLimits: Limits | null;
  /** Times of the reference, from the private file of the installation; empty: no time without a reference. */
  timing: Timing;
  /** How long the time of day is called HOLDOVER without a reference, before UNSYNCED. */
  timeHoldoverS: number;
  /** Time a request to mute has to be confirmed by a mute reading before the alarm. A simulator value. */
  muteConfirmMs: number;
  /** How long the alarms that do not protect the RF wait; empty: none waits. */
  alarmDelays: AlarmDelays;
  /** The channels that tell of alarms; each one is off until it has an address. */
  notices: NoticeConfig;
  /** A command whose time differs more than this from the server's is refused. */
  commandMaxAgeMs: number;
  /** Failed authentications from one address, per minute, before it is held back. */
  authFailuresPerMinute: number;
  /** Failed sign-ins from one address, whatever the names, per minute; 0: only the limit of each name. */
  loginFailuresPerAddress: number;
  /** Sessions one account holds at once, the next sign in ends its oldest; 0: only the limit of all of them. */
  sessionsPerAccount: number;
  /** Security headers on every answer. */
  securityHeaders: boolean;
  /** The login of a status channel is looked at again before an event is sent to it. */
  eventsRecheck: boolean;
  /** Status channels open at once; 0: no limit. */
  wsMaxClients: number;
  /** Lets an administrator restart the server; needs a service manager that starts it again. */
  restartEnabled: boolean;
  /** A proxy of this computer says in X-Forwarded-For who the client is. */
  trustProxy: boolean;
  /** Station orders one address may send per minute. */
  stationOrdersPerMinute: number;
  /** Web origins that may open the WebSocket; none by default. */
  allowedOrigins: string[];
  /** The read only link to the RF analyzer; off without an address. */
  analyzer: AnalyzerConfig;
  /** The statistics file of the DAB chain service of this computer; off without a file. */
  dabChain: DabChainConfig;
  /** The chain service of each multiplex, by channel; the first one is dabChain. */
  dabChains: DabChainConfig[];
  /** The DAB+ streaming station service of this computer; off without an address. */
  stations: StationsConfig;
  /** The EDI reception page of SYNWAVE-TOOLS of this computer; off without an address. */
  reception: ReceptionConfig;
  /** Pairing by QR, off unless switched on, and discovery on the network, on unless switched off. */
  pairing: PairingConfig;
  /** Level streams for meters open at once; 0: there is no stream. */
  levelStreams: number;
  /** ETI and EDI files to look at besides those the station service names. */
  outputFiles: string[];
  /** The status file of synwave-fm (SYNWAVE-BROADCAST); empty: none. */
  broadcastStatusFile: string;
  /** The status file of synwave-broadcastd, the supervision of the inputs; empty: none. */
  broadcastInputsFile: string;
  /** The remote control of the multiplexer of each channel; off unless switched on. */
  muxControl: MuxControlConfig;
  /** Changing the roles of the actions from a client; off unless switched on, and the air actions apart. */
  rolesEdit: { enabled: boolean; air: boolean };
  /** The offers after a mains cut and as the reserve unit; off unless switched on. */
  continuity: ContinuityConfig;
  /** Lets the factory fix the equipment profile; off unless switched on, and it also needs the permission "factory". */
  factoryMode: boolean;
  /** The recorder of what goes on the air; off unless switched on. */
  recorder: RecorderConfig;
  /** The folder of the captures of the black box; empty: they are not shown. */
  blackboxDir: string;
  /** The services whose processor and memory are shown, and where the control groups are. */
  serviceUnits: string[];
  cgroupRoot: string;
  /** Updating the programs; every way is off unless switched on. */
  update: UpdateConfig;
}

type Env = Record<string, string | undefined>;

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  // Plain decimal digits only: `Number()` would also take 0x1F90, 1e4, signs, spaces and a blank as 0.
  if (raw !== undefined && raw !== "" && !/^[0-9]{1,15}$/.test(raw)) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/** The radio text of an emergency warning: at most the 64 characters of RDS. */
function warningText(raw: string): string {
  const text = raw === "" ? "EMERGENCY WARNING" : raw;
  // eslint-disable-next-line no-control-regex
  if (text.length > 64 || /[\u0000-\u001f\u007f]/.test(text)) throw new Error("SYNWAVE_EWS_TEXT must be at most 64 characters without control codes");
  return text;
}

/** The name of the area a warning is for, added to its text; empty as shipped. */
function warningArea(area: string): string {
  // eslint-disable-next-line no-control-regex
  if (area.length > 32 || /[\u0000-\u001f\u007f]/.test(area)) throw new Error("SYNWAVE_EWS_AREA must be at most 32 characters without control codes");
  return area;
}

function flag(env: Env, name: string): boolean {
  const raw = env[name] ?? "";
  if (!["", "0", "1"].includes(raw)) throw new Error(`${name} must be 0 or 1`);
  return raw === "1";
}

/** Reads the limits file; a file that is missing or not understood stops the start, so no change goes unchecked. */
function limitsFrom(path: string): Limits | null {
  if (path === "") return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("SYNWAVE_TXN_LIMITS_FILE cannot be read");
  }
  try {
    return parseLimits(JSON.parse(text));
  } catch (error) {
    throw new Error(error instanceof SyntaxError ? "SYNWAVE_TXN_LIMITS_FILE is not valid JSON" : (error as Error).message);
  }
}

function timingFrom(path: string): Timing {
  if (path === "") return {};
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("SYNWAVE_TIMING_FILE cannot be read");
  }
  try {
    return parseTiming(JSON.parse(text));
  } catch (error) {
    throw new Error(error instanceof SyntaxError ? "SYNWAVE_TIMING_FILE is not valid JSON" : (error as Error).message);
  }
}

function delaysFrom(path: string): AlarmDelays {
  if (path === "") return {};
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error("SYNWAVE_ALARM_DELAYS_FILE cannot be read");
  }
  try {
    return parseAlarmDelays(JSON.parse(text));
  } catch (error) {
    throw new Error(error instanceof SyntaxError ? "SYNWAVE_ALARM_DELAYS_FILE is not valid JSON" : (error as Error).message);
  }
}

/** The key that signs audit exports. Its path and content are never repeated in an error. */
function signingKeyFrom(path: string): KeyObject | null {
  if (path === "") return null;
  let key: KeyObject;
  try {
    key = createPrivateKey(readFileSync(path));
  } catch {
    throw new Error("SYNWAVE_AUDIT_SIGNING_KEY_FILE cannot be read as a private key");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error("SYNWAVE_AUDIT_SIGNING_KEY_FILE must hold an Ed25519 key");
  return key;
}

/** The scheduled backup needs both the folder and the file with its passphrase. */
function backupFrom(env: Env): Config["backup"] {
  const dir = env.SYNWAVE_BACKUP_DIR ?? "";
  const passphraseFile = env.SYNWAVE_BACKUP_PASSPHRASE_FILE ?? "";
  if (dir !== "" && passphraseFile === "") throw new Error("SYNWAVE_BACKUP_DIR needs SYNWAVE_BACKUP_PASSPHRASE_FILE");
  return { dir, passphraseFile, hours: integer(env, "SYNWAVE_BACKUP_HOURS", 24, 1, 720), keep: integer(env, "SYNWAVE_BACKUP_KEEP", 7, 1, 365) };
}

function metricsDigest(value: string): string {
  if (value !== "" && !/^[0-9a-f]{64}$/.test(value)) throw new Error("SYNWAVE_METRICS_TOKEN_SHA256 must be 64 lowercase hexadecimal digits");
  return value;
}

/** A protection that is on unless it is set to 0. */
function protection(env: Env, name: string): boolean {
  return (env[name] ?? "") === "" || flag(env, name);
}

function backendFrom(env: Env): Pick<Config, "backend" | "supervisorSocket"> {
  const backend = env.SYNWAVE_BACKEND || "simulator";
  if (backend !== "simulator" && backend !== "supervisor") throw new Error("SYNWAVE_BACKEND must be simulator or supervisor");
  const supervisorSocket = env.SYNWAVE_SUPERVISOR_SOCKET ?? "";
  if (backend === "supervisor" && supervisorSocket === "") throw new Error("SYNWAVE_BACKEND=supervisor needs SYNWAVE_SUPERVISOR_SOCKET");
  return { backend, supervisorSocket };
}

function armFrom(env: Env): boolean {
  const on = flag(env, "SYNWAVE_ARM_ENABLED");
  if (on && env.SYNWAVE_BACKEND !== "supervisor") throw new Error("SYNWAVE_ARM_ENABLED=1 needs SYNWAVE_BACKEND=supervisor");
  return on;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** The settings come from the environment; the defaults listen on this computer only and connect to no broker. */
export function loadConfig(env: Env = process.env): Config {
  const host = env.SYNWAVE_HOST || "127.0.0.1";
  // The server speaks plain HTTP: tokens would cross a network in clear text.
  if (!LOOPBACK.has(host) && !flag(env, "SYNWAVE_ALLOW_PLAINTEXT_REMOTE")) {
    throw new Error("SYNWAVE_HOST outside this computer needs SYNWAVE_ALLOW_PLAINTEXT_REMOTE=1, behind a TLS proxy");
  }
  const samplePeriodMs = integer(env, "SYNWAVE_SAMPLE_PERIOD_MS", 1000, 100, 60_000);
  const freshnessMs = integer(env, "SYNWAVE_FRESHNESS_MS", 3000, 100, 600_000);
  if (freshnessMs < samplePeriodMs) throw new Error("SYNWAVE_FRESHNESS_MS cannot be shorter than SYNWAVE_SAMPLE_PERIOD_MS");
  return {
    host,
    port: integer(env, "SYNWAVE_PORT", 8470, 1, 65535),
    mqttUrl: env.SYNWAVE_MQTT_URL ?? "",
    mqttSecurity: mqttSecurityFrom(env),
    securityFile: env.SYNWAVE_SECURITY_FILE ?? "",
    dataDir: env.SYNWAVE_DATA_DIR ?? "",
    clockSyncFile: env.SYNWAVE_CLOCK_SYNC_FILE ?? "",
    rdsSources: {
      hosts: (env.SYNWAVE_RDS_SOURCE_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean),
      folder: env.SYNWAVE_RDS_SOURCE_DIR ?? "",
    },
    secretKeyFile: env.SYNWAVE_SECRET_KEY_FILE ?? "",
    sessionTtlMs: integer(env, "SYNWAVE_SESSION_TTL_MS", 43_200_000, 60_000, 604_800_000),
    panelPin: flag(env, "SYNWAVE_PANEL_PIN"),
    panelArm: flag(env, "SYNWAVE_PANEL_ARM"),
    panelSessionMs: integer(env, "SYNWAVE_PANEL_SESSION_S", 300, 60, 1800) * 1000,
    ews: {
      enabled: flag(env, "SYNWAVE_EWS"),
      audio: flag(env, "SYNWAVE_EWS_AUDIO"),
      text: warningText(env.SYNWAVE_EWS_TEXT ?? ""),
      minutes: integer(env, "SYNWAVE_EWS_MINUTES", 30, 1, 240),
      file: env.SYNWAVE_EWS_FILE ?? "",
      area: warningArea(env.SYNWAVE_EWS_AREA ?? ""),
      resume: flag(env, "SYNWAVE_EWS_RESUME"),
      folder: env.SYNWAVE_DATA_DIR ?? "",
    },
    auditKept: integer(env, "SYNWAVE_AUDIT_KEPT", 1000, 100, 10_000),
    auditRetentionDays: integer(env, "SYNWAVE_AUDIT_RETENTION_DAYS", 365, 0, 3650),
    auditSigningKey: signingKeyFrom(env.SYNWAVE_AUDIT_SIGNING_KEY_FILE ?? ""),
    backup: backupFrom(env),
    metricsTokenSha256: metricsDigest(env.SYNWAVE_METRICS_TOKEN_SHA256 ?? ""),
    ...backendFrom(env),
    armEnabled: armFrom(env),
    requireCeiling: (env.SYNWAVE_REQUIRE_CEILING ?? "") === "" || flag(env, "SYNWAVE_REQUIRE_CEILING"),
    simulatorControl: flag(env, "SYNWAVE_SIMULATOR_CONTROL"),
    simulatorCarrier: flag(env, "SYNWAVE_SIM_CARRIER"),
    samplePeriodMs,
    historyIntervalMs: integer(env, "SYNWAVE_HISTORY_INTERVAL_MS", 10_000, 1000, 3_600_000),
    historyDaysChosen: (env.SYNWAVE_HISTORY_DAYS ?? "") !== "",
    historyDays: integer(env, "SYNWAVE_HISTORY_DAYS", 1, 1, 365),
    freshnessMs,
    muteConfirmMs: integer(env, "SYNWAVE_MUTE_CONFIRM_MS", Math.max(3000, 2 * samplePeriodMs), samplePeriodMs, 600_000),
    transactionTtlMs: integer(env, "SYNWAVE_TXN_TTL_MS", 60_000, 1000, 3_600_000),
    transactionsEnabled: (env.SYNWAVE_TXN_ENABLED ?? "") === "" ? true : flag(env, "SYNWAVE_TXN_ENABLED"),
    transactionMaxSettings: integer(env, "SYNWAVE_TXN_MAX_SETTINGS", 64, 1, 64),
    transactionMaxOpen: integer(env, "SYNWAVE_TXN_MAX_OPEN", 8, 1, 1000),
    transactionAutoRevert: flag(env, "SYNWAVE_TXN_AUTO_REVERT"),
    transactionLimits: limitsFrom(env.SYNWAVE_TXN_LIMITS_FILE ?? ""),
    timing: timingFrom(env.SYNWAVE_TIMING_FILE ?? ""),
    timeHoldoverS: integer(env, "SYNWAVE_TIME_HOLDOVER_S", 86_400, 0, 604_800),
    alarmDelays: delaysFrom(env.SYNWAVE_ALARM_DELAYS_FILE ?? ""),
    notices: noticesFrom(env),
    commandMaxAgeMs: integer(env, "SYNWAVE_COMMAND_MAX_AGE_MS", 60_000, 1000, 600_000),
    authFailuresPerMinute: integer(env, "SYNWAVE_AUTH_FAILURES_PER_MINUTE", 10, 1, 1000),
    loginFailuresPerAddress: integer(env, "SYNWAVE_LOGIN_FAILURES_PER_ADDRESS", 30, 0, 10_000),
    sessionsPerAccount: integer(env, "SYNWAVE_SESSIONS_PER_ACCOUNT", 16, 0, 1000),
    securityHeaders: protection(env, "SYNWAVE_SECURITY_HEADERS"),
    eventsRecheck: protection(env, "SYNWAVE_EVENTS_RECHECK"),
    wsMaxClients: integer(env, "SYNWAVE_WS_MAX_CLIENTS", 64, 0, 10_000),
    trustProxy: flag(env, "SYNWAVE_TRUST_PROXY"),
    stationOrdersPerMinute: integer(env, "SYNWAVE_STATION_ORDERS_PER_MINUTE", 60, 1, 1000),
    restartEnabled: flag(env, "SYNWAVE_RESTART_ENABLED"),
    allowedOrigins: (env.SYNWAVE_ALLOWED_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
    analyzer: analyzerConfigFrom(env),
    dabChain: dabChainsConfigFrom(env)[0] as DabChainConfig,
    dabChains: dabChainsConfigFrom(env),
    stations: stationsConfigFrom(env),
    reception: receptionConfigFrom(env),
    pairing: {
      pairing: flag(env, "SYNWAVE_PAIRING"),
      discovery: protection(env, "SYNWAVE_DISCOVERY"),
      publicPort: integer(env, "SYNWAVE_PUBLIC_PORT", 443, 1, 65535),
      discoveryPort: integer(env, "SYNWAVE_DISCOVERY_PORT", 18546, 1, 65535),
      certFile: env.SYNWAVE_CERT_FILE ?? "",
    },
    levelStreams: integer(env, "SYNWAVE_LEVEL_STREAMS", 16, 0, 256),
    broadcastStatusFile: env.SYNWAVE_BROADCAST_STATUS_FILE ?? "",
    broadcastInputsFile: env.SYNWAVE_BROADCASTD_STATUS_FILE ?? "",
    muxControl: muxControlConfigFrom(env),
    rolesEdit: { enabled: flag(env, "SYNWAVE_ROLES_EDIT"), air: flag(env, "SYNWAVE_ROLES_EDIT_AIR") },
    continuity: continuityConfigFrom(env),
    factoryMode: flag(env, "SYNWAVE_FACTORY_MODE"),
    recorder: recorderConfigFrom(env),
    blackboxDir: env.SYNWAVE_BLACKBOX_DIR ?? "",
    outputFiles: (env.SYNWAVE_OUTPUT_FILES ?? "").split(",").map((path) => path.trim()).filter(Boolean),
    serviceUnits: serviceUnitsFrom(env.SYNWAVE_SERVICE_UNITS ?? ""),
    cgroupRoot: env.SYNWAVE_CGROUP_ROOT || "/sys/fs/cgroup",
    update: {
      upload: flag(env, "SYNWAVE_UPDATE_UPLOAD"),
      github: flag(env, "SYNWAVE_UPDATE_GITHUB"),
      system: flag(env, "SYNWAVE_UPDATE_SYSTEM"),
      simulate: flag(env, "SYNWAVE_UPDATE_SIMULATE"),
      dir: env.SYNWAVE_UPDATE_DIR ?? "",
      stateDir: env.SYNWAVE_UPDATE_STATE_DIR ?? "",
      prefix: env.SYNWAVE_UPDATE_PREFIX || "/opt/synwave",
      publicKey: env.SYNWAVE_UPDATE_PUBLIC_KEY ?? "",
      maxBytes: integer(env, "SYNWAVE_UPDATE_MAX_MB", 50, 1, 200) * 1024 * 1024,
      checkHours: integer(env, "SYNWAVE_UPDATE_CHECK_HOURS", 0, 0, 720),
    },
  };
}
