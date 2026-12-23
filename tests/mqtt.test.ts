// =============================================================================
// SYNWAVE - tests/mqtt.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The settings of the broker and the publisher against a stand-in broker of this computer, which only reads what the server
// sends and accepts the connection. The keys and certificates of the TLS test are made for each run with openssl.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer as createTlsServer } from "node:tls";
import { loadConfig } from "../src/config.ts";
import { MQTT_CONTRACT, startMqtt, TOPICS } from "../src/mqtt.ts";
import { build } from "./helpers.ts";

const folder = () => mkdtempSync(join(tmpdir(), "synwave-mqtt-"));

test("no broker and nothing to protect by default", () => {
  const config = loadConfig({});
  assert.equal(config.mqttUrl, "");
  assert.deepEqual(config.mqttSecurity, {});
});

test("an unencrypted link stays on this computer unless it is allowed", () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) loadConfig({ SYNWAVE_MQTT_URL: `mqtt://${host}:1883` });
  assert.throws(() => loadConfig({ SYNWAVE_MQTT_URL: "mqtt://broker.invalid" }), /ALLOW_PLAINTEXT/);
  assert.throws(() => loadConfig({ SYNWAVE_MQTT_URL: "ws://broker.invalid" }), /ALLOW_PLAINTEXT/);
  loadConfig({ SYNWAVE_MQTT_URL: "mqtt://broker.invalid", SYNWAVE_MQTT_ALLOW_PLAINTEXT: "1" });
  loadConfig({ SYNWAVE_MQTT_URL: "mqtts://broker.invalid" });
  assert.throws(() => loadConfig({ SYNWAVE_MQTT_ALLOW_PLAINTEXT: "yes" }), /0 or 1/);
});

test("a setting that would be ignored or cannot be used stops the start, without repeating a secret", () => {
  const secret = randomUUID();
  const dir = folder();
  try {
    const bad = join(dir, "bad.pem");
    writeFileSync(bad, "not a certificate");
    const local = "mqtts://localhost";
    const wrong: Record<string, string>[] = [
      { SYNWAVE_MQTT_USERNAME: "server" },
      { SYNWAVE_MQTT_URL: local, SYNWAVE_MQTT_PASSWORD: secret },
      { SYNWAVE_MQTT_URL: `http://user:${secret}@localhost` },
      { SYNWAVE_MQTT_URL: secret },
      { SYNWAVE_MQTT_URL: "mqtt://localhost", SYNWAVE_MQTT_CA_FILE: bad },
      { SYNWAVE_MQTT_URL: local, SYNWAVE_MQTT_CA_FILE: bad },
      { SYNWAVE_MQTT_URL: local, SYNWAVE_MQTT_CA_FILE: join(dir, "missing.pem") },
    ];
    for (const env of wrong) {
      assert.throws(() => loadConfig(env), (error: Error) => /MQTT/.test(error.message) && !error.message.includes(secret), Object.keys(env).join());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The packets of MQTT 3.1.1 that have arrived whole. */
function packets(data: Buffer): { type: number; flags: number; body: Buffer }[] {
  const out: { type: number; flags: number; body: Buffer }[] = [];
  let at = 0;
  while (at < data.length) {
    let length = 0;
    let shift = 0;
    let next = at + 1;
    let byte = 0x80;
    while (byte >= 0x80 && next < data.length) {
      byte = data[next++] as number;
      length += (byte % 0x80) * 0x80 ** shift++;
    }
    if (byte >= 0x80 || next + length > data.length) break;
    out.push({ type: (data[at] as number) >> 4, flags: (data[at] as number) & 0x0f, body: data.subarray(next, next + length) });
    at = next + length;
  }
  return out;
}

/** Accepts the connection, acknowledges the status and hands back the first two packets: CONNECT and PUBLISH. */
function broker(server: Server, secure: boolean) {
  const sockets: Socket[] = [];
  const seen = new Promise<ReturnType<typeof packets>>((resolve) => {
    server.on(secure ? "secureConnection" : "connection", (socket: Socket) => {
      sockets.push(socket);
      let data = Buffer.alloc(0);
      let answered = false;
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        data = Buffer.concat([data, chunk as Buffer]);
        const got = packets(data);
        if (got.length > 0 && !answered) {
          answered = true;
          socket.write(Buffer.from([0x20, 2, 0, 0]));
        }
        if (got.length > 1) resolve(got.slice(0, 2));
      });
    });
  });
  const listen = () => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
  const close = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return { seen, listen, close };
}

/** The text fields of a packet body from `at`, each with its two bytes of length. */
function texts(body: Buffer, at: number): string[] {
  const out: string[] = [];
  while (at < body.length) {
    const length = body.readUInt16BE(at);
    out.push(body.subarray(at + 2, at + 2 + length).toString("utf8"));
    at += 2 + length;
  }
  return out;
}

test("the server sends its user, its last will and the retained status with the version of the contract", async () => {
  const password = randomUUID();
  const stand = broker(createServer(), false);
  const port = await stand.listen();
  const config = loadConfig({ SYNWAVE_MQTT_URL: `mqtt://127.0.0.1:${port}`, SYNWAVE_MQTT_USERNAME: "server", SYNWAVE_MQTT_PASSWORD: password });
  const client = startMqtt(config.mqttUrl, build().system, config.mqttSecurity);
  try {
    const [connect, publish] = await stand.seen;
    assert.equal(connect?.type, 1);
    // Protocol name (6 bytes), level, flags and keep alive; then client id, will topic, will message, user and password.
    const [, willTopic, will, user, sent] = texts(connect?.body as Buffer, 10);
    assert.deepEqual([willTopic, user, sent], [TOPICS.status, "server", password]);
    assert.deepEqual([JSON.parse(will as string).status, JSON.parse(will as string).contract], ["offline", MQTT_CONTRACT]);
    assert.equal(publish?.type, 3);
    assert.equal((publish?.flags as number) & 1, 1);
    const body = publish?.body as Buffer;
    const topic = body.readUInt16BE(0);
    assert.equal(body.subarray(2, 2 + topic).toString(), TOPICS.status);
    const status = JSON.parse(body.subarray(4 + topic).toString()) as Record<string, unknown>;
    assert.deepEqual([status.status, status.transmit, status.contract], ["ok", "inhibited", MQTT_CONTRACT]);
  } finally {
    client.end(true);
    stand.close();
  }
});

let openssl = true;
try {
  execFileSync("openssl", ["version"], { stdio: "ignore" });
} catch {
  openssl = false;
}

test("over mqtts the broker has to be vouched for by the authority of the installation", { skip: openssl ? false : "openssl is not here" }, async (context) => {
  const dir = folder();
  // Its own configuration, so that the one of the machine plays no part.
  const settings = join(dir, "openssl.cnf");
  writeFileSync(settings, "[req]\ndistinguished_name = name\n[name]\n[ca]\nbasicConstraints = critical, CA:true\n");
  const make = (name: string) => {
    const key = join(dir, `${name}.key`);
    const certificate = join(dir, `${name}.pem`);
    execFileSync("openssl", ["req", "-config", settings, "-extensions", "ca", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", certificate], { stdio: "ignore" });
    return { key, certificate };
  };
  try {
    const own = make("own");
    const other = make("other");
    const stand = broker(createTlsServer({ key: readFileSync(own.key), cert: readFileSync(own.certificate) }), true);
    const port = await stand.listen();
    const url = `mqtts://localhost:${port}?rejectUnauthorized=false`;
    const system = build().system;
    context.mock.method(console, "error", () => {});
    const connect = (ca: string) => startMqtt(url, system, loadConfig({ SYNWAVE_MQTT_URL: url, SYNWAVE_MQTT_CA_FILE: ca }).mqttSecurity);
    const refused = connect(other.certificate);
    const reason = await new Promise<Error>((resolve) => refused.once("error", resolve));
    refused.end(true);
    assert.match(reason.message, /certificate|self.signed/i);
    const trusted = connect(own.certificate);
    const [first] = await stand.seen;
    assert.equal(first?.type, 1);
    trusted.end(true);
    stand.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
