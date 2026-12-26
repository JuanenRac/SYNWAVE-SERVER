// =============================================================================
// SYNWAVE - tests/hmi-bridge.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The USB link with the screen, against a real server on a local port. The screen here is written in this file; the
// screen's own code is used in tests/hmi-screen.test.ts.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { loadBridgeConfig } from "../src/hmi/config.ts";
import { cobsDecode, cobsEncode, crc32c, encodeFrame, FrameReader, pieces, TYPE, type Frame } from "../src/hmi/frame.ts";
import { comPortsOf, linuxPorts, relayScript } from "../src/hmi/port.ts";
import { LinkService } from "../src/hmi/service.ts";
import { configPayload, pageFromServer, reportFromServer, settingsCrc, shortText } from "../src/hmi/views.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-hmi-"));
after(() => removeFolder(folder));

/** Made up for each run. */
const BRIDGE = randomUUID();
const TOKEN_FILE = join(folder, "hmi.token");
writeFileSync(TOKEN_FILE, BRIDGE + "\n");

async function bench(env: Record<string, string> = {}) {
  const system = keep(new System(loadConfig({})));
  const document = securityDocument();
  document.tokens.push({ actor: "hmi-bridge", role: "operator", token_sha256: createHash("sha256").update(BRIDGE).digest("hex") });
  const api = new Api(system, parseSecurity(document));
  const server = createSynwaveServer(api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const ticks = setInterval(() => system.tick(), 100);
  system.tick();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = loadBridgeConfig({ SYNWAVE_HMI_USB: "1", SYNWAVE_HMI_SERVER: url, SYNWAVE_HMI_TOKEN_FILE: TOKEN_FILE, SYNWAVE_HMI_POLL_MS: "200", ...env });
  const service = new LinkService({ config });
  service.reset();
  const reader = new FrameReader();
  const got: Frame[] = [];
  let sequence = 0;
  const send = (type: number, payload: unknown = undefined, commandId = 0, version = 1) =>
    service.receive(encodeFrame({ version, type, sequence: sequence++, commandId, payload: payload === undefined ? "" : JSON.stringify(payload) })!);
  const pump = () => {
    service.tick();
    for (let next = service.take(); next !== null; next = service.take()) got.push(...reader.feed(next));
  };
  /** Runs the bridge until the screen has what it looks for. */
  const until = async <T>(look: () => T | undefined, what: string): Promise<T> => {
    for (let turns = 0; turns < 250; turns++) {
      pump();
      const found = look();
      if (found !== undefined) return found;
      if (turns % 25 === 24) send(TYPE.PING);
      await sleep(20);
    }
    throw new Error(`never received: ${what}`);
  };
  const of = (type: number, commandId?: number) => got.filter((frame) => frame.type === type && (commandId === undefined || frame.commandId === commandId))
    .map((frame) => JSON.parse(frame.payload || "{}") as any);
  const close = () => {
    clearInterval(ticks);
    service.close();
    server.closeAllConnections();
    server.close();
  };
  /** The whole answer of an API_REQUEST. */
  const answer = async (id: number) => {
    const last = await until(() => of(TYPE.API_RESPONSE, id).find((item) => item.more !== true), `answer ${id}`);
    if (last.status === 0) return { status: 0, error: last.error as string, body: null as any, parts: 1 };
    const parts = of(TYPE.API_RESPONSE, id);
    return { status: last.status as number, error: "", body: JSON.parse(parts.map((item) => item.body).join("")), parts: parts.length };
  };
  const call = (id: number, method: string, path: string, token?: string, body?: unknown) => {
    send(TYPE.API_REQUEST, { method, path, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, id);
    return answer(id);
  };
  return { system, api, service, send, pump, until, of, got, call, answer, close };
}

test("frames: check value, COBS blocks, noise and pieces that fit", () => {
  assert.equal(crc32c(Buffer.from("123456789")), 0xe3069283);
  for (const size of [0, 1, 253, 254, 255, 500, 4096]) {
    for (const fill of [0x61, 0]) {
      const data = Buffer.alloc(size, fill);
      const coded = cobsEncode(data);
      assert.ok(!coded.includes(0));
      assert.deepEqual(cobsDecode(coded), data);
    }
  }
  assert.equal(encodeFrame({ version: 1, type: 5, sequence: 0, commandId: 0, payload: "a".repeat(4097) }), null);
  const good = encodeFrame({ version: 1, type: 3, sequence: 9, commandId: 4, payload: "{}" })!;
  const reader = new FrameReader();
  assert.equal(reader.feed(Buffer.from("ESP-ROM: boot\r\n\0")).length, 0);
  assert.equal(reader.feed(good.subarray(0, 4)).length, 0);
  assert.equal(reader.feed(Buffer.from([0])).length, 0);
  const damaged = Buffer.from(good);
  damaged[3]! ^= 0x10;
  assert.equal(reader.feed(damaged).length, 0);
  assert.equal(reader.feed(Buffer.concat([Buffer.alloc(20_000, 0x78), Buffer.from([0])])).length, 0);
  assert.deepEqual(reader.feed(good), [{ version: 1, type: 3, sequence: 9, commandId: 4, payload: "{}" }]);
  const text = ("é\u{1F4FB}\"\\\n" + "a".repeat(50)).repeat(300);
  const cut = pieces(text);
  assert.equal(cut.join(""), text);
  assert.ok(cut.every((part) => Buffer.byteLength(JSON.stringify(part)) <= 3800 && !/[\uD800-\uDBFF]$/.test(part)));
  assert.deepEqual(pieces(""), [""]);
});

test("state, lists and settings follow the rules of the screen", () => {
  const ok = (data: unknown) => JSON.stringify({ status: "ok", data });
  const system = (state: string, health = "ONLINE", rf = "MUTED") => ok({ health, simulated: true, transmitter: { state, rf_condition: rf } });
  const telemetry = ok({ readings: [{ age_ms: 10 }, { age_ms: 500 }] });
  const none = ok({ alarms: [] });
  assert.deepEqual(reportFromServer(system("STOPPED"), telemetry, none), { state: "DISARMED_READY", rf: "MUTED", alarm: "NONE", age_ms: 500, simulated: true });
  assert.equal(reportFromServer(system("READY_MUTED"), telemetry, none).state, "ARMED_MUTED");
  assert.equal(reportFromServer(system("STOPPING"), telemetry, none).state, "TX_ACTIVE");
  assert.equal(reportFromServer(system("STOPPED", "ERROR"), telemetry, none).state, "UNKNOWN");
  assert.equal(reportFromServer(system("FAULT_MUTED", "CRITICAL", "FAULT-MUTED"), telemetry, none).alarm, "CRITICAL");
  assert.equal(reportFromServer(system("TX_ACTIVE"), telemetry, ok({ alarms: [{ active: true, severity: "WARNING" }, { active: false, severity: "CRITICAL" }] })).alarm, "WARNING");
  for (const [first, second, third] of [[null, telemetry, none], [system("STOPPED"), ok({ readings: [] }), none], [system("STOPPED"), ok({ readings: [{}] }), none],
    [system("STOPPED"), telemetry, ok({ alarms: [{ severity: "WARNING" }] })], ["{", telemetry, none]] as const) {
    assert.equal(reportFromServer(first, second, third).state, "UNKNOWN");
  }
  const stations = ok({ programs: [{ id: "one", name: "n".repeat(80), kind: "fm", source: "backup" }, { id: "no name" }] });
  const page = JSON.parse(pageFromServer("stations", stations, 0, 8)!);
  assert.equal(page.total, 1);
  assert.equal(page.rows[0].level, 1);
  assert.equal(page.rows[0].title.length, 48);
  assert.equal(shortText("a".repeat(47) + "é"), "a".repeat(47));
  assert.equal(pageFromServer("stations", null, 0, 8), null);
  const settings = { ledEnabled: true, brightness: 64, maxCurrentMa: 400, ledReport: true, sessionIdleS: 300 };
  assert.equal(settingsCrc(settings), crc32c(Buffer.from("1;64;400;1;300")));
  assert.deepEqual(JSON.parse(configPayload(settings)).led, { enabled: true, brightness: 64, max_current_ma: 400, report: true });
});

test("the link is off as shipped and only talks to this computer", () => {
  const factory = loadBridgeConfig({});
  assert.deepEqual([factory.enabled, factory.mute, factory.api, factory.live, factory.panel, factory.port], [false, true, true, false, null, "auto"]);
  assert.equal(factory.server, "http://127.0.0.1:8470");
  assert.throws(() => loadBridgeConfig({ SYNWAVE_HMI_SERVER: "http://192.168.1.2:8470" }));
  assert.throws(() => loadBridgeConfig({ SYNWAVE_HMI_PORT: "COM4; calc" }));
  assert.throws(() => loadBridgeConfig({ SYNWAVE_HMI_API: "yes" }));
  assert.equal(loadBridgeConfig({ SYNWAVE_HMI_API: "0" }).api, false);
  assert.deepEqual(comPortsOf("USB Serial Device (COM4)\r\nUSB JTAG (interface)\r\nOther (COM12)"), ["COM4", "COM12"]);
  assert.throws(() => relayScript("COM4'; Remove-Item x #"));
  const sys = join(folder, "sys");
  for (const [name, vendor] of [["ttyACM0", "303a"], ["ttyACM1", "2341"]] as const) {
    mkdirSync(join(sys, name, "device"), { recursive: true });
    writeFileSync(join(sys, name, "idVendor"), vendor + "\n");
    writeFileSync(join(sys, name, "idProduct"), "1001\n");
  }
  assert.deepEqual(linuxPorts(sys), ["/dev/ttyACM0"]);
  rmSync(sys, { recursive: true });
});

test("greeting, live state and heartbeat", async () => {
  const link = await bench();
  try {
    link.send(TYPE.HELLO);
    const state = await link.until(() => link.of(TYPE.STATE).find((item) => item.state !== "UNKNOWN"), "a state");
    assert.equal(state.state, "DISARMED_READY");
    assert.equal(state.rf, "MUTED");
    assert.equal(state.simulated, true);
    assert.equal(state.mute_requested, false);
    assert.deepEqual(link.of(TYPE.HELLO_ACK)[0], { protocol: 1, api: 1, audio: 1, token: 1 });
    link.send(TYPE.PING);
    await link.until(() => link.of(TYPE.PONG)[0], "a pong");
    // nothing is offered that is switched off
    assert.equal((await link.call(1, "GET", "/api/v1/me", TOKENS.viewer)).error, "off");
    link.send(TYPE.SUBSCRIBE, { topic: "events", authorization: `Bearer ${TOKENS.viewer}` }, 2);
    assert.equal((await link.until(() => link.of(TYPE.LIVE, 2)[0], "a refusal")).ended, "off");
  } finally {
    link.close();
  }
});

test("a list of the server is paged to the screen", async () => {
  const link = await bench();
  try {
    link.send(TYPE.HELLO);
    link.send(TYPE.VIEW, { view: "alarms", item: null });
    link.send(TYPE.PAGE_REQ, { list: "alarms", offset: 0, limit: 8 });
    const page = await link.until(() => link.of(TYPE.PAGE)[0], "a page");
    assert.equal(page.list, "alarms");
    assert.ok(Array.isArray(page.rows), JSON.stringify(page));
  } finally {
    link.close();
  }
});

test("the mute is the order of the web: permission, confirmation and audit, once", async () => {
  const link = await bench();
  try {
    link.send(TYPE.HELLO);
    link.send(TYPE.COMMAND, { action: "mute" }, 7);
    link.send(TYPE.COMMAND, { action: "mute" }, 7);
    const done = await link.until(() => link.of(TYPE.COMMAND_RESULT, 7).find((item) => item.status === "completed"), "a confirmed mute");
    assert.ok(done);
    assert.equal(link.of(TYPE.COMMAND_RESULT, 7)[0].status, "accepted");
    const lines = () => link.system.audit.filter((line: any) => line.action === "rf.inhibit" && line.actor === "hmi-bridge");
    assert.equal(lines().length, 1);
    link.send(TYPE.COMMAND, { action: "mute" }, 7);
    link.send(TYPE.COMMAND, { action: "arm" }, 8);
    assert.equal((await link.until(() => link.of(TYPE.COMMAND_RESULT, 8)[0], "a refusal")).status, "rejected");
    assert.equal(lines().length, 1);
  } finally {
    link.close();
  }
});

test("a mute that is switched off or has no server is never claimed", async () => {
  const off = await bench({ SYNWAVE_HMI_MUTE: "0" });
  try {
    off.send(TYPE.HELLO);
    off.send(TYPE.COMMAND, { action: "mute" }, 1);
    assert.equal((await off.until(() => off.of(TYPE.COMMAND_RESULT, 1)[0], "a result")).status, "failed");
    assert.equal(off.system.audit.filter((line: any) => line.action === "rf.inhibit").length, 0);
  } finally {
    off.close();
  }
  const gone = await bench({ SYNWAVE_HMI_SERVER: "http://127.0.0.1:1" });
  try {
    gone.send(TYPE.HELLO);
    gone.send(TYPE.COMMAND, { action: "mute" }, 1);
    const result = await gone.until(() => gone.of(TYPE.COMMAND_RESULT, 1)[0], "a result");
    assert.equal(result.status, "failed");
    assert.match(result.reason, /physical button/);
    assert.equal(gone.of(TYPE.STATE)[0].state, "UNKNOWN");
  } finally {
    gone.close();
  }
});

test("requests of the screen have the rights of the person, else those of the bridge", async () => {
  const link = await bench({ SYNWAVE_HMI_API: "1" });
  try {
    link.send(TYPE.HELLO);
    await link.until(() => link.of(TYPE.HELLO_ACK)[0], "a greeting");
    assert.equal(link.of(TYPE.HELLO_ACK)[0].api, 1);
    assert.equal(link.of(TYPE.HELLO_ACK)[0].token, 1);
    assert.equal((await link.call(1, "GET", "/api/v1/me", TOKENS.viewer)).body.data.actor, "viewer-1");
    // without a session the request goes with the token of the bridge: the screen holds none
    assert.equal((await link.call(2, "GET", "/api/v1/me")).body.data.actor, "hmi-bridge");
    // a route with "streams" in its name is no stream
    assert.notEqual((await link.call(20, "GET", "/api/v1/streams")).error, "path_not_allowed");
    // an order without the permission is refused and audited, as from the web
    const order = { command_id: randomUUID(), actor: "viewer-1", target: "transmitter", action: "transmitter.stop", timestamp_utc: new Date().toISOString() };
    assert.equal((await link.call(3, "POST", "/api/v1/transmitter/stop", TOKENS.viewer, order)).status, 403);
    assert.ok(link.system.audit.some((line: any) => line.actor === "viewer-1" && line.outcome === "PERMISSION_DENIED"));
    // the same order by somebody who may, in two halves
    const body = JSON.stringify({ ...order, command_id: randomUUID(), actor: "operator-1" });
    link.send(TYPE.API_REQUEST, { method: "POST", path: "/api/v1/transmitter/stop", authorization: `Bearer ${TOKENS.operator}`, body: body.slice(0, 20), more: true }, 4);
    link.send(TYPE.API_REQUEST, { body: body.slice(20) }, 4);
    assert.equal((await link.answer(4)).status, 202);
    const count = link.of(TYPE.API_RESPONSE, 4).length;
    link.send(TYPE.API_REQUEST, { method: "POST", path: "/api/v1/transmitter/stop", authorization: `Bearer ${TOKENS.operator}`, body }, 4);
    await sleep(200);
    link.pump();
    assert.equal(link.of(TYPE.API_RESPONSE, 4).length, count, "an identifier is used once");
    // a long answer comes in pieces
    const long = await link.call(5, "GET", "/api/v1/settings/catalog", TOKENS.viewer);
    assert.equal(long.status, 200);
    assert.ok(long.parts > 1);
    for (const [id, path] of [[6, "/metrics"], [7, "http://example.org/api/v1/me"], [8, "//example.org/api/v1/me"], [9, "/api/levels/stream"], [10, "/api/../metrics"]] as const) {
      assert.equal((await link.call(id, "GET", path, TOKENS.viewer)).error, "path_not_allowed", path);
    }
    assert.equal((await link.call(11, "DELETE", "/api/v1/me", TOKENS.viewer)).error, "bad_request");
  } finally {
    link.close();
  }
});

test("the token of the bridge for the screen can be switched off", async () => {
  const link = await bench({ SYNWAVE_HMI_API: "1", SYNWAVE_HMI_API_TOKEN: "0", SYNWAVE_HMI_LIVE: "1" });
  try {
    link.send(TYPE.HELLO);
    await link.until(() => link.of(TYPE.HELLO_ACK)[0], "a greeting");
    assert.deepEqual(link.of(TYPE.HELLO_ACK)[0], { protocol: 1, api: 1, live: 1, audio: 1 });
    assert.equal((await link.call(1, "GET", "/api/v1/me")).status, 401);
    link.send(TYPE.SUBSCRIBE, { topic: "levels" }, 2);
    await link.until(() => link.of(TYPE.LIVE, 2).find((item) => item.ended === "bad_request"), "a refused subscription");
  } finally {
    link.close();
  }
});

test("levels are pushed to a screen that holds no token", async () => {
  const link = await bench({ SYNWAVE_HMI_API: "1", SYNWAVE_HMI_LIVE: "1" });
  try {
    link.send(TYPE.HELLO);
    link.send(TYPE.SUBSCRIBE, { topic: "levels", rate: 10 }, 7);
    await link.until(() => link.of(TYPE.LIVE, 7).find((item) => typeof item.data === "string"), "a level message");
  } finally {
    link.close();
  }
});

test("guessing from the screen is held back before it locks out this computer", async () => {
  const link = await bench({ SYNWAVE_HMI_API: "1" });
  try {
    link.send(TYPE.HELLO);
    for (let id = 1; id <= 4; id++) assert.equal((await link.call(id, "GET", "/api/v1/me", "wrong")).status, 401);
    assert.equal((await link.call(5, "GET", "/api/v1/me", "wrong")).error, "held_back");
    const state = await link.until(() => link.of(TYPE.STATE).slice(-1).find((item) => item.state !== "UNKNOWN"), "the state goes on");
    assert.equal(state.state, "DISARMED_READY");
  } finally {
    link.close();
  }
});

test("events and levels are pushed while the session of the screen may read", async () => {
  const link = await bench({ SYNWAVE_HMI_LIVE: "1" });
  try {
    link.send(TYPE.HELLO);
    const authorization = `Bearer ${TOKENS.viewer}`;
    link.send(TYPE.SUBSCRIBE, { topic: "events", authorization }, 20);
    const whole = (id: number) => {
      const parts = link.of(TYPE.LIVE, id);
      const texts: string[] = [];
      let text = "";
      for (const part of parts) {
        if (part.data === undefined) continue;
        text += part.data;
        if (!part.more) {
          texts.push(text);
          text = "";
        }
      }
      return texts.map((item) => JSON.parse(item));
    };
    await link.until(() => whole(20).find((message) => message.type === "telemetry"), "telemetry");
    assert.ok(whole(20).some((message) => message.type === "snapshot"));
    link.send(TYPE.SUBSCRIBE, { topic: "levels", authorization, rate: 10 }, 21);
    await link.until(() => whole(21).find((message) => Array.isArray(message.meters)), "levels");
    link.send(TYPE.SUBSCRIBE, { topic: "events", authorization: "Bearer wrong" }, 22);
    assert.equal((await link.until(() => link.of(TYPE.LIVE, 22).find((item) => item.ended !== undefined), "the end")).ended, "authentication failed");
    link.send(TYPE.SUBSCRIBE, { topic: "none" }, 23);
    link.pump();
    const count = link.of(TYPE.LIVE, 21).length;
    await sleep(400);
    link.pump();
    assert.equal(link.of(TYPE.LIVE, 21).length, count);
  } finally {
    link.close();
  }
});
