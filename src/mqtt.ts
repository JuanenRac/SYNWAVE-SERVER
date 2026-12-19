// =============================================================================
// SYNWAVE - src/mqtt.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D)
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import mqtt from "mqtt";
import { status } from "./app.ts";

export const STATUS_TOPIC = "synwave/server/status";

/** Publishes the status of the server, retained. It subscribes to nothing: no order arrives by MQTT. */
export function startMqtt(url: string) {
  const client = mqtt.connect(url);
  client.on("connect", () => {
    client.publish(STATUS_TOPIC, JSON.stringify(status()), { retain: true, qos: 1 });
  });
  client.on("error", (error) => {
    console.error(`MQTT: ${error.message}`);
  });
  return client;
}
