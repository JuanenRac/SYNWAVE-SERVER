// =============================================================================
// SYNWAVE - src/mqttSecurity.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// User, password and authority of the MQTT broker. A mistake here stops the start, so the server never talks in clear text
// while its owner believes the link is protected. No message of this file repeats the address: it may hold a password.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";

export interface MqttSecurity {
  username?: string;
  password?: string;
  /** PEM of the authority of the installation; when there is one, no other is trusted. */
  ca?: string;
}

const HERE = new Set(["127.0.0.1", "[::1]", "localhost"]);

function authorityFrom(path: string): string {
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
  } catch {
    throw new Error("SYNWAVE_MQTT_CA_FILE cannot be read");
  }
  try {
    new X509Certificate(pem);
  } catch {
    throw new Error("SYNWAVE_MQTT_CA_FILE is not a certificate in PEM");
  }
  return pem;
}

export function mqttSecurityFrom(env: Record<string, string | undefined>): MqttSecurity {
  const address = env.SYNWAVE_MQTT_URL ?? "";
  const username = env.SYNWAVE_MQTT_USERNAME ?? "";
  const password = env.SYNWAVE_MQTT_PASSWORD ?? "";
  const caFile = env.SYNWAVE_MQTT_CA_FILE ?? "";
  const allow = env.SYNWAVE_MQTT_ALLOW_PLAINTEXT ?? "";
  if (!["", "0", "1"].includes(allow)) throw new Error("SYNWAVE_MQTT_ALLOW_PLAINTEXT must be 0 or 1");
  if (address === "") {
    if (username !== "" || password !== "" || caFile !== "") throw new Error("the MQTT settings need SYNWAVE_MQTT_URL");
    return {};
  }
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error("SYNWAVE_MQTT_URL is not an address");
  }
  const encrypted = url.protocol === "mqtts:" || url.protocol === "wss:";
  if (!encrypted && url.protocol !== "mqtt:" && url.protocol !== "ws:") throw new Error("SYNWAVE_MQTT_URL must start with mqtt, mqtts, ws or wss");
  if (!encrypted && !HERE.has(url.hostname) && allow !== "1") {
    throw new Error("an unencrypted SYNWAVE_MQTT_URL outside this computer needs SYNWAVE_MQTT_ALLOW_PLAINTEXT=1; use mqtts");
  }
  if (password !== "" && username === "") throw new Error("SYNWAVE_MQTT_PASSWORD needs SYNWAVE_MQTT_USERNAME");
  if (caFile !== "" && !encrypted) throw new Error("SYNWAVE_MQTT_CA_FILE needs an mqtts or wss SYNWAVE_MQTT_URL");
  return {
    ...(username === "" ? {} : { username }),
    ...(password === "" ? {} : { password }),
    ...(caFile === "" ? {} : { ca: authorityFrom(caFile) }),
  };
}
