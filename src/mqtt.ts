// =============================================================================
// SYNWAVE - src/mqtt.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import mqtt from "mqtt";
import type { MqttSecurity } from "./mqttSecurity.ts";
import { status } from "./status.ts";
import type { System } from "./system.ts";

/** Draft topics, described in docs/API.md. */
export const TOPICS = {
  status: "synwave/server/status",
  events: "synwave/server/events",
  alarms: "synwave/server/alarms",
  telemetry: "synwave/server/telemetry",
} as const;

/** Version of the topics and their messages; the contract of SYNWAVE-CORE says when each number goes up. */
export const MQTT_CONTRACT = "1.0";

/** The retained status, and the last will with `offline`. */
export const mqttStatus = () => ({ ...status(), contract: MQTT_CONTRACT });

/** Publishes what the server knows. It subscribes to nothing: no order arrives by MQTT. */
export function startMqtt(url: string, system: System, security: MqttSecurity = {}) {
  // Only the status is retained: a retained reading would look current after the server is gone.
  const client = mqtt.connect(url, {
    ...security,
    // Said here so that nothing in the address can switch the check of the certificate off.
    rejectUnauthorized: true,
    will: { topic: TOPICS.status, payload: Buffer.from(JSON.stringify({ ...mqttStatus(), status: "offline" })), retain: true, qos: 1 },
  });
  client.on("connect", () => {
    client.publish(TOPICS.status, JSON.stringify(mqttStatus()), { retain: true, qos: 1 });
  });
  client.on("error", (error) => {
    console.error(`MQTT: ${error.message}`);
  });
  const publish = (topic: string, message: unknown, qos: 0 | 1) => {
    if (client.connected) client.publish(topic, JSON.stringify(message), { qos });
  };
  system.subscribe((event) => publish(TOPICS.events, event, 1));
  system.onTick(() => {
    const boot_id = system.bootId;
    const timestamp_utc = system.clock.wall().toISOString();
    publish(TOPICS.telemetry, { boot_id, timestamp_utc, readings: system.simulator.telemetry() }, 0);
    publish(TOPICS.alarms, { boot_id, timestamp_utc, alarms: [...system.alarms.values()].filter((alarm) => alarm.active) }, 1);
  });
  return client;
}
