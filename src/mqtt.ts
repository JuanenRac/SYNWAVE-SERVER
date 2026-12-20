// =============================================================================
// SYNWAVE - src/mqtt.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import mqtt from "mqtt";
import { status } from "./status.ts";
import type { System } from "./system.ts";

/** Draft topics, described in docs/API.md. */
export const TOPICS = {
  status: "synwave/server/status",
  events: "synwave/server/events",
  alarms: "synwave/server/alarms",
  telemetry: "synwave/server/telemetry",
} as const;

/** Publishes what the server knows. It subscribes to nothing: no order arrives by MQTT. */
export function startMqtt(url: string, system: System) {
  // Only the status is retained: a retained reading would look current after the server is gone.
  const client = mqtt.connect(url, {
    will: { topic: TOPICS.status, payload: Buffer.from(JSON.stringify({ ...status(), status: "offline" })), retain: true, qos: 1 },
  });
  client.on("connect", () => {
    client.publish(TOPICS.status, JSON.stringify(status()), { retain: true, qos: 1 });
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
