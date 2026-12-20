// =============================================================================
// SYNWAVE - src/config.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
export interface Config {
  host: string;
  port: number;
  /** Empty: no MQTT connection is made. */
  mqttUrl: string;
  /** Empty: there are no users, so only health and information answer. */
  securityFile: string;
  /** Lets an authorised user inject faults into the simulator. */
  simulatorControl: boolean;
  /** How often the simulator takes a reading. */
  samplePeriodMs: number;
  /** A reading older than this is STALE. A simulator value, not an engineering limit. */
  freshnessMs: number;
  /** Time a configuration transaction has to be committed. */
  transactionTtlMs: number;
  /** A command whose time differs more than this from the server's is refused. */
  commandMaxAgeMs: number;
  /** Failed authentications from one address, per minute, before it is held back. */
  authFailuresPerMinute: number;
  /** Web origins that may open the WebSocket; none by default. */
  allowedOrigins: string[];
}

type Env = Record<string, string | undefined>;

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function flag(env: Env, name: string): boolean {
  const raw = env[name] ?? "";
  if (!["", "0", "1"].includes(raw)) throw new Error(`${name} must be 0 or 1`);
  return raw === "1";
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
    securityFile: env.SYNWAVE_SECURITY_FILE ?? "",
    simulatorControl: flag(env, "SYNWAVE_SIMULATOR_CONTROL"),
    samplePeriodMs,
    freshnessMs,
    transactionTtlMs: integer(env, "SYNWAVE_TXN_TTL_MS", 60_000, 1000, 3_600_000),
    commandMaxAgeMs: integer(env, "SYNWAVE_COMMAND_MAX_AGE_MS", 60_000, 1000, 600_000),
    authFailuresPerMinute: integer(env, "SYNWAVE_AUTH_FAILURES_PER_MINUTE", 10, 1, 1000),
    allowedOrigins: (env.SYNWAVE_ALLOWED_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
  };
}
