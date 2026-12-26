// =============================================================================
// SYNWAVE - tests/asyncapi.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The WebSocket and the MQTT topics against the AsyncAPI contract of SYNWAVE-CORE (schemas/synwave-server-async.yaml):
// a topic, a message type or a field that differs fails here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createSynwaveServer } from "../src/app.ts";
import { MQTT_CONTRACT, mqttStatus, TOPICS } from "../src/mqtt.ts";
import { checkSchema } from "../src/schema.ts";
import { status } from "../src/status.ts";
import { build, TOKENS } from "./helpers.ts";

const text = readFileSync(new URL("../schemas/synwave-server-async.yaml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const lines = text.split("\n");
const mqttSource = readFileSync(new URL("../src/mqtt.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");

const list = (value: string): string[] => value.replace(/^\[|\]$/g, "").split(",").map((item) => item.trim()).filter(Boolean);

/** The lines under `<indent>name:` that are deeper than it. */
function under(name: string, indent: number): string[] {
  const start = lines.indexOf(`${" ".repeat(indent)}${name}:`);
  assert.ok(start >= 0, `${name} is not in the contract`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.length - line.trimStart().length <= indent) break;
    out.push(line);
  }
  return out;
}

const required = (schema: string): string[] => {
  const line = under(schema, 4).find((item) => item.startsWith("      required:"));
  assert.ok(line, `${schema} has no required list`);
  return list(line.replace("      required:", "").trim());
};

/** Entries at the first depth under a section, with the lines of each. */
function entries(section: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of under(section, 0)) {
    const match = /^ {2}([A-Za-z]+):$/.exec(line);
    if (match !== null) {
      current = [];
      found.set(match[1] as string, current);
    } else current.push(line);
  }
  return found;
}

const addressOf = new Map([...entries("channels")].map(([name, body]) => [name, /^ {4}address: (\S+)$/m.exec(body.join("\n"))?.[1] ?? ""]));

/** What the contract says about each published topic. */
function published(): Map<string, { qos: number; retain: boolean }> {
  const found = new Map<string, { qos: number; retain: boolean }>();
  for (const [, body] of entries("operations")) {
    const joined = body.join("\n");
    const channel = /\$ref: "#\/channels\/(\w+)"/.exec(joined)?.[1] ?? "";
    const address = addressOf.get(channel) ?? "";
    if (!address.startsWith("synwave/")) continue;
    assert.match(joined, /^ {4}action: send$/m, address);
    found.set(address, { qos: Number(/qos: (\d)/.exec(joined)?.[1]), retain: /retain: (true|false)/.exec(joined)?.[1] === "true" });
  }
  return found;
}

async function listening(server: Server, run: (port: number) => Promise<void>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function reader(socket: WebSocket) {
  const messages: Record<string, unknown>[] = [];
  const waiting: ((message: Record<string, unknown>) => void)[] = [];
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString()) as Record<string, unknown>;
    const take = waiting.shift();
    if (take === undefined) messages.push(message);
    else take(message);
  });
  return () => {
    const message = messages.shift();
    return message === undefined ? new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve)) : Promise.resolve(message);
  };
}

test("the copy of the AsyncAPI contract was not edited here (tools/sync_contracts.py)", () => {
  const record = JSON.parse(readFileSync(new URL("../schemas/SOURCE.json", import.meta.url), "utf8")) as { openapi: Record<string, string> };
  assert.equal(createHash("sha256").update(text).digest("hex"), record.openapi["synwave-server-async.yaml"]);
});

test("the MQTT topics of the contract are those of the server", () => {
  const described = [...addressOf.values()].filter((address) => address.startsWith("synwave/")).sort();
  assert.deepEqual(described, Object.values(TOPICS).sort());
  assert.equal(addressOf.get("ws"), "/ws");
});

test("quality of service and retention of each topic are what the server publishes with", () => {
  const described = published();
  assert.deepEqual([...described.keys()].sort(), Object.values(TOPICS).sort());
  const source = new Map<string, { qos: number; retain: boolean }>();
  for (const match of mqttSource.matchAll(/publish\(TOPICS\.(\w+),.*, ([01])\)/g)) {
    const topic = TOPICS[match[1] as keyof typeof TOPICS];
    source.set(topic, { qos: Number(match[2]), retain: false });
  }
  // The status is the only retained topic, and its last will is retained too.
  const retained = [...mqttSource.matchAll(/client\.publish\((TOPICS\.\w+),[^\n]*retain: true, qos: (\d)/g)];
  assert.equal(retained.length, 1);
  assert.equal(retained[0]?.[1], "TOPICS.status");
  assert.match(mqttSource, /will: \{ topic: TOPICS\.status, [^\n]*retain: true, qos: 1/);
  assert.equal((mqttSource.match(/retain: true/g) ?? []).length, 2);
  source.set(TOPICS.status, { qos: Number(retained[0]?.[2]), retain: true });
  assert.deepEqual(Object.fromEntries([...described].sort()), Object.fromEntries([...source].sort()));
});

test("the server subscribes to nothing, as the contract says: no operation receives from the broker", () => {
  assert.doesNotMatch(mqttSource, /client\.subscribe\(/);
  assert.doesNotMatch(mqttSource, /client\.on\("message"/);
  for (const [name, body] of entries("operations")) {
    const channel = /\$ref: "#\/channels\/(\w+)"/.exec(body.join("\n"))?.[1] ?? "";
    if (channel !== "ws") assert.match(body.join("\n"), /action: send/, name);
  }
});

test("the fields of the MQTT messages are those of the contract", () => {
  const publishing = (topic: string) => {
    const match = new RegExp(`publish\\(TOPICS\\.${topic}, \\{ ([^}]*) \\}`).exec(mqttSource);
    assert.ok(match, topic);
    return (match[1] as string).split(",").map((item) => item.split(":")[0]?.trim() ?? "");
  };
  assert.deepEqual(publishing("telemetry"), required("MqttTelemetryPayload"));
  assert.deepEqual(publishing("alarms"), required("MqttAlarmsPayload"));
  assert.deepEqual(required("ServerStatus").sort(), Object.keys(status()).sort());
  assert.deepEqual(required("MqttStatusPayload").sort(), Object.keys(mqttStatus()).sort());
  assert.ok(under("MqttStatusPayload", 4).includes(`          const: "${MQTT_CONTRACT}"`));
});

test("the WebSocket sends the messages of the contract, in its order, with the fields it lists", async () => {
  const bench = build();
  await listening(createSynwaveServer(bench.api), async (port) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const next = reader(socket);
    const status = await next();
    assert.deepEqual(Object.keys(status).sort(), required("ServerStatus").sort());
    assert.ok(!("type" in status));
    socket.send(JSON.stringify({ type: "auth", token: TOKENS.viewer }));
    const snapshot = (await next()) as { type: string; data: Record<string, unknown> };
    assert.equal(snapshot.type, "snapshot");
    assert.deepEqual(Object.keys(snapshot).sort(), required("WsSnapshotPayload").sort());
    assert.deepEqual(Object.keys(snapshot.data).sort(), required("Snapshot").sort());
    for (const alarm of snapshot.data.alarms as unknown[]) assert.deepEqual(checkSchema(alarm, "alarm"), []);
    for (const reading of snapshot.data.telemetry as unknown[]) assert.deepEqual(checkSchema(reading, "telemetry"), []);
    bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
    const event = (await next()) as { type: string; event: unknown };
    assert.equal(event.type, "event");
    assert.deepEqual(Object.keys(event).sort(), required("WsEventPayload").sort());
    assert.deepEqual(checkSchema(event.event, "event"), []);
    bench.advance(1000);
    let telemetry = await next();
    while (telemetry.type !== "telemetry") telemetry = await next();
    assert.deepEqual(Object.keys(telemetry).sort(), required("WsTelemetryPayload").sort());
    for (const reading of telemetry.readings as unknown[]) assert.deepEqual(checkSchema(reading, "telemetry"), []);
    socket.terminate();
  });
});

test("the message types of the contract are the only ones the WebSocket takes or sends", () => {
  const types = [...text.matchAll(/^ {10}const: (\w+)$/gm)].map((match) => match[1]).filter((value) => ["auth", "snapshot", "event", "telemetry", "meters", "processor"].includes(value as string));
  assert.deepEqual(types.sort(), ["auth", "event", "meters", "processor", "snapshot", "telemetry"]);
  const app = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.deepEqual([...app.matchAll(/type: "(\w+)"/g)].map((match) => match[1]).sort(), ["event", "snapshot", "telemetry"]);
  assert.deepEqual([...app.matchAll(/message\.type === "(\w+)"/g)].map((match) => match[1]).sort(), ["auth", "meters"]);
});
