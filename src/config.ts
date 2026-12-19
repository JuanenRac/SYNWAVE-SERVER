// =============================================================================
// SYNWAVE - src/config.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D)
// GPL-3.0-or-later - see LICENSE
// =============================================================================
export interface Config {
  host: string;
  port: number;
  /** Empty: no MQTT connection is made. */
  mqttUrl: string;
}

/** The settings come from the environment; the defaults listen on this computer only and connect to no broker. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.SYNWAVE_PORT ?? "8470");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SYNWAVE_PORT must be a port number");
  }
  return { host: env.SYNWAVE_HOST ?? "127.0.0.1", port, mqttUrl: env.SYNWAVE_MQTT_URL ?? "" };
}
