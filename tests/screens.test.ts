// =============================================================================
// SYNWAVE - tests/screens.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Reception switches, level calibration, the further fields of an audio source,
// pairing by QR, discovery, the multiplex at a glance and the level stream. The
// reception, the analyzer and the services are stand-ins on this computer.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { sourcesProblem } from "../src/chainSources.ts";
import { DiscoveryResponder, localAddress, parseQuestion } from "../src/discovery.ts";
import { Levels } from "../src/levels.ts";
import { LogBook } from "../src/logbook.ts";
import { MuxStatus, stationSound } from "../src/muxStatus.ts";
import { cleanOrigin, PAIRING_CODE_TTL_MS } from "../src/pairing.ts";
import { ServiceStats, serviceUnitsFrom } from "../src/serviceStats.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-screens-"));
after(() => removeFolder(folder));

const listen = (server: Server) => new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

/** A stand-in on this computer that answers with JSON what `reply` says. */
async function standIn(context: TestContext, reply: (request: IncomingMessage, body: string) => [number, unknown]) {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const [status, document] = reply(request, body);
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(document));
    });
  });
  const port = await listen(server);
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${port}`;
}

async function bench(context: TestContext, env: Record<string, string> = {}) {
  const built = build(env);
  const server = createSynwaveServer(built.api, undefined, { log: new LogBook() });
  const port = await listen(server);
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const call = async (method: "GET" | "POST", path: string, role: keyof typeof TOKENS | null, body?: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(role === null ? {} : { authorization: `Bearer ${TOKENS[role]}` }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, any> };
  };
  const audit = () => built.system.audit.map((entry) => `${entry.action} ${entry.outcome}`);
  return { ...built, port, call, audit };
}

test("pairing is off and discovery on from the factory; an administrator switches them and a code works once", async (context) => {
  const data = join(folder, "pairing");
  const { call, system, advance, audit } = await bench(context, { SYNWAVE_DATA_DIR: data });
  const settings = await call("GET", "/api/pairing/settings", "administrator");
  assert.deepEqual([settings.body.data.pairing, settings.body.data.discovery, settings.body.data.discovery_port], [false, true, 18546]);
  assert.equal(build({ SYNWAVE_DISCOVERY: "0" }).system.pairing.state.discovery, false);
  assert.equal((await call("GET", "/api/pairing/settings", "engineer")).status, 403);
  assert.equal((await call("POST", "/api/pairing/code", "administrator", {})).status, 404);
  assert.equal((await call("POST", "/api/pairing/settings", "engineer", { pairing: true })).status, 403);
  assert.equal((await call("POST", "/api/pairing/settings", "administrator", { pairing: "yes" })).status, 400);
  assert.equal((await call("POST", "/api/pairing/settings", "administrator", { pairing: true })).body.data.pairing, true);
  assert.equal((await call("POST", "/api/pairing/settings", "administrator", { discovery: false })).body.data.discovery, false);
  assert.equal((await call("POST", "/api/pairing/code", "administrator", { origin: "http://unit.local" })).status, 400);
  const made = (await call("POST", "/api/pairing/code", "administrator", { origin: "https://unit.local" })).body.data;
  assert.equal(made.origin, "https://unit.local");
  const read = await call("GET", `/api/pairing/${made.code}`, null);
  assert.deepEqual(read.body.data, { origin: "https://unit.local", cert_fingerprint: "" });
  assert.equal((await call("GET", `/api/pairing/${made.code}`, null)).status, 404);
  const late = (await call("POST", "/api/pairing/code", "administrator", { origin: "https://unit.local" })).body.data;
  advance(PAIRING_CODE_TTL_MS + 1);
  assert.equal((await call("GET", `/api/pairing/${late.code}`, null)).status, 404);
  assert.ok(audit().includes("pairing.settings ACCEPTED") && audit().includes("pairing.used ACCEPTED"));
  // Kept: a server started again on the same folder has it on.
  assert.deepEqual(build({ SYNWAVE_DATA_DIR: data }).system.pairing.state, { pairing: true, discovery: false });
  system.closeDatabase();
});

test("only an https address with nothing else is an origin", () => {
  assert.equal(cleanOrigin("https://unit.local:8443"), "https://unit.local:8443");
  for (const bad of ["http://unit.local", "https://a:b@unit.local", "https://unit.local/x", "https://unit.local?x=1", 4]) assert.equal(cleanOrigin(bad), null);
});

test("discovery answers a question of the local network and nothing else", async (context) => {
  assert.equal(parseQuestion(Buffer.from('{"service":"synwave","v":1,"discover":"0123456789abcdef"}')), "0123456789abcdef");
  for (const bad of ['{"service":"nexuswave","v":1,"discover":"0123456789abcdef"}', "x", '{"service":"synwave","v":1,"discover":"zz"}']) {
    assert.equal(parseQuestion(Buffer.from(bad)), null);
  }
  assert.ok(localAddress("192.168.1.4") && localAddress("127.0.0.1") && !localAddress("8.8.8.8"));
  const responder = new DiscoveryResponder(0, () => ({ name: "unit", port: 443, version: "0.0.0", cert: "" }));
  responder.set(true);
  const client = createSocket("udp4");
  context.after(() => {
    client.close();
    responder.set(false);
  });
  while (responder.boundPort === 0) await new Promise((done) => setTimeout(done, 10));
  const answer = new Promise<Record<string, unknown>>((done) => client.once("message", (data) => done(JSON.parse(data.toString()))));
  client.send('{"service":"synwave","v":1,"discover":"0123456789abcdef"}', responder.boundPort, "127.0.0.1");
  assert.deepEqual(await answer, { service: "synwave", v: 1, reply: "0123456789abcdef", name: "unit", port: 443, version: "0.0.0", cert: "" });
});

test("the reception is off without an address; its switches are passed on to the page", async (context) => {
  const orders: unknown[] = [];
  const url = await standIn(context, (request, body) => {
    if (request.url === "/config.json") return [200, { control: true }];
    if (request.url === "/switch") {
      assert.equal(request.headers["x-synwave"], "1");
      orders.push(JSON.parse(body));
      return [200, { ok: true }];
    }
    return [200, {
      status: "receiving", frames: 12, switches: { multicast: false, format: "coded" }, ensemble: { label: "Lab" },
      services: [{ sid: "4001", label: "One", address: "239.69.10.1:5004", selected: true }], issues: [],
    }];
  });
  const off = await bench(context);
  assert.deepEqual((await off.call("GET", "/api/reception", "viewer")).body.data, { enabled: false, link: "off", reading: null });
  assert.equal((await off.call("POST", "/api/reception/switch", "engineer", { name: "multicast", value: true })).status, 422);

  const on = await bench(context, { SYNWAVE_RECEPTION_URL: url });
  const seen = (await on.call("GET", "/api/reception", "engineer")).body.data;
  assert.deepEqual([seen.link, seen.reading.control, seen.reading.services[0].address], ["ok", true, "239.69.10.1:5004"]);
  assert.equal((await on.call("GET", "/api/reception", "viewer")).body.data.reading.services[0].address, null);
  assert.equal((await on.call("POST", "/api/reception/switch", "viewer", { name: "multicast", value: true })).status, 403);
  for (const bad of [{ name: "group", value: true }, { name: "format", value: "mp3" }, { name: "send", value: true }, { name: "multicast", value: 1 }]) {
    assert.equal((await on.call("POST", "/api/reception/switch", "engineer", bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await on.call("POST", "/api/reception/switch", "engineer", { name: "send", value: true, sid: "4001" })).status, 200);
  assert.deepEqual(orders, [{ name: "send", value: true, sid: "4001" }]);
  assert.ok(on.audit().includes("reception.switch ACCEPTED"));
  assert.throws(() => build({ SYNWAVE_RECEPTION_URL: "http://192.0.2.1:8080" }), /this computer/);
});

test("the calibration is read by every reader and changed by who configures; a saved profile spans 5 MHz unless said", async (context) => {
  const orders: unknown[] = [];
  let status = 200;
  const url = await standIn(context, (request, body) => {
    if (request.method === "POST") orders.push(JSON.parse(body));
    return [request.method === "POST" ? status : 200, { calibration_profiles: { enabled: false, profile: null, profiles: {}, draft: {} } }];
  });
  const { call, audit } = await bench(context, { SYNWAVE_ANALYZER_URL: url });
  assert.equal((await call("GET", "/api/analyzer/calibration", "viewer")).body.data.calibration_profiles.enabled, false);
  assert.equal((await call("POST", "/api/analyzer/calibration", "viewer", { action: "discard" })).status, 403);
  for (const bad of [{}, { action: "format" }, { action: "enable" }, { action: "enable", enabled: "yes" }, { action: "select" }, { action: "save", gain: 1 }]) {
    assert.equal((await call("POST", "/api/analyzer/calibration", "engineer", bad)).status, 400, JSON.stringify(bad));
  }
  await call("POST", "/api/analyzer/calibration", "engineer", { action: "save", name: "roof" });
  await call("POST", "/api/analyzer/calibration", "engineer", { action: "save", name: "lab", span_hz: 1_000_000 });
  assert.deepEqual(orders, [{ action: "save", name: "roof", span_hz: 5_000_000 }, { action: "save", name: "lab", span_hz: 1_000_000 }]);
  status = 409;
  const refused = await call("POST", "/api/analyzer/calibration", "engineer", { action: "measure_level", reference_hz: 1e8, reference_dbm: -30 });
  assert.equal(refused.body.error.details.reason, "not_measured");
  assert.ok(audit().includes("analyzer.calibration ACCEPTED") && audit().includes("analyzer.calibration not_measured"));
});

test("the further fields of a source are checked", () => {
  const source = (more: Record<string, unknown>) => sourcesProblem([{ subchannel: 1, codec: "aac", input: "file:a.raw", ...more }]);
  assert.equal(source({ psy_model: "tuned", resample: true, input_rate: 44_100 }), null);
  assert.match(source({ psy_model: "best" })!, /psy_model/);
  assert.match(source({ input_rate: 44_100 })!, /input_rate/);
  assert.match(source({ resample: true, input_rate: 4000 })!, /input_rate/);
  assert.match(sourcesProblem([{ subchannel: 1, codec: "aac", input: "rtp:239.0.0.1:5004", resample: true }])!, /file:/);
});

test("they are handed to a chain service only when it says it takes them", () => {
  const statistics = join(folder, "statistics.json");
  const write = (fields: string[] | undefined) => writeFileSync(statistics, JSON.stringify({
    schema_version: "1.3", service: "synwave-chain", origin: "SIMULATED", timestamp: "2000-01-01T00:00:00Z",
    state: "running", uptime_s: 1, sources: [], processes: [], mux: null, encoders: [],
    apply: { request_id: null, action: null, state: "idle", detail: "", revision: null, can_revert: false, takes_sources: true, ...(fields === undefined ? {} : { source_fields: fields }) },
  }));
  const { get, post, command } = build({ SYNWAVE_DAB_CHAIN_FILE: statistics, SYNWAVE_DAB_APPLY_FILE: join(folder, "request.json") });
  const send = () => post("/api/v1/dab/multiplex", "engineer", command("engineer", "multiplex.apply", "multiplex", {
    confirm: true, sources: [{ subchannel: 1, codec: "aac", input: "file:a.wav", psy_model: "tuned" }],
  }));
  write(undefined);
  const refused = send();
  assert.deepEqual([refused.status, (refused.body.error as any).details.reason], [409, "source_field_not_taken"]);
  write(["psy_model", "something_else"]);
  assert.deepEqual((get("/api/v1/dab/multiplex").body.data as any).source_fields, ["psy_model"]);
  assert.equal(send().status, 200);
});

test("processor and memory of a service, from its control group", () => {
  const root = join(folder, "cgroup");
  const unit = join(root, "system.slice", "synwave-stations.service");
  mkdirSync(unit, { recursive: true });
  writeFileSync(join(unit, "memory.current"), "1048576\n");
  writeFileSync(join(unit, "cpu.stat"), "usage_usec 1000000\nuser_usec 1\n");
  mkdirSync(join(root, "system.slice", "system-synwave\\x2dchain.slice", "synwave-chain@2.service"), { recursive: true });
  let now = 0;
  const stats = new ServiceStats(["synwave-stations.service", "synwave-chain@2.service", "synwave-server.service"], root, () => now);
  assert.deepEqual(stats.read().map((item) => [item.state, item.memory_bytes, item.cpu_percent]), [["running", 1048576, null], ["running", null, null], ["not_running", null, null]]);
  now = 2000;
  writeFileSync(join(unit, "cpu.stat"), "usage_usec 2000000\n");
  assert.equal(stats.read()[0]!.cpu_percent, 50);
  assert.equal(new ServiceStats(["synwave-server.service"], join(folder, "nowhere"), () => 0).read()[0]!.state, "unknown");
  assert.deepEqual(serviceUnitsFrom("none"), []);
  assert.throws(() => serviceUnitsFrom("../x"));
});

test("the multiplex at a glance: sound, levels and the growth of the files", async (context) => {
  const eti = join(folder, "out.eti");
  writeFileSync(eti, Buffer.alloc(6144));
  const url = await standIn(context, () => [200, {
    output: true, channel: "12B", chain: { state: "running" }, outputs: { eti_file: eti, edi_file: join(folder, "out.edi") },
    stations: [
      { id: 1, name: "One", enabled: true, on_air: "main", levels: { rms_l: -18, rms_r: -19, silent: false }, alarms: [] },
      { id: 2, name: "Two", enabled: true, on_air: "silence", levels: null, alarms: [{ code: "SILENCE" }] },
    ],
  }]);
  const token = join(folder, "stations-token");
  writeFileSync(token, "key\n");
  const { system, advance, call } = await bench(context, { SYNWAVE_STATIONS_URL: url, SYNWAVE_STATIONS_TOKEN_FILE: token });
  const status = new MuxStatus(system);
  const first = await status.view();
  assert.deepEqual([first.stations.total, first.stations.with_sound], [2, 1]);
  assert.deepEqual(first.outputs.map((item) => [item!.name, item!.bytes, item!.bytes_per_s]), [["out.eti", 6144, null], ["out.edi", null, null]]);
  appendFileSync(eti, Buffer.alloc(256_000));
  advance(1000);
  assert.equal((await status.view()).outputs[0]!.bytes_per_s, 256_000);
  assert.equal((await call("GET", "/api/mux-status", "viewer")).status, 200);
  assert.equal((await call("GET", "/api/mux-status", "auditor")).status, 403);
  assert.deepEqual(stationSound({ on_air: "external", levels: null }), { sound: null, rms_dbfs: null });
});

test("the pretend audio leaves headroom: around -18 dBFS and no peak above -9", () => {
  const { system, advance } = build();
  const levels = new Levels(system);
  const peaks: number[] = [];
  const rms: number[] = [];
  for (let step = 0; step < 1500; step++) {
    advance(40);
    for (const meter of levels.frame().meters.filter((item) => item.kind === "fm_audio")) {
      peaks.push(...(meter.peak_dbfs as number[]));
      rms.push(...(meter.rms_dbfs as number[]));
    }
  }
  assert.ok(peaks.length > 0 && Math.max(...peaks) <= -9);
  const mean = rms.reduce((total, value) => total + value, 0) / rms.length;
  assert.ok(mean > -19.5 && mean < -16.5, String(mean));
});

test("levels for meters: one look and a stream, simulated readings marked", async (context) => {
  const url = await standIn(context, (request) => [200, request.url === "/status" ? { stations: [{ id: 1, name: "One" }] }
    : { stations: [{ id: 1, on_air: "main", levels: { peak_l: -3, peak_r: -4, rms_l: -14, rms_r: -15, hold_l: -2, hold_r: -2, clip_l: false, clip_r: false, silent: false } }] }]);
  const token = join(folder, "levels-token");
  writeFileSync(token, "key\n");
  const { call, port } = await bench(context, { SYNWAVE_STATIONS_URL: url, SYNWAVE_STATIONS_TOKEN_FILE: token });
  await call("GET", "/api/levels", "viewer");
  const one = (await call("GET", "/api/levels?kinds=station", "viewer")).body.data;
  assert.deepEqual(one.meters, [{
    id: "station:1", kind: "station", label: "One", simulated: false, source_interval_ms: 24,
    peak_dbfs: [-3, -4], rms_dbfs: [-14, -15], hold_dbfs: [-2, -2], clip: [false, false], silent: false,
  }]);
  const simulated = (await call("GET", "/api/levels?kinds=fm_audio,mpx", "viewer")).body.data.meters as Record<string, unknown>[];
  assert.ok(simulated.length > 0 && simulated.every((meter) => meter.simulated === true));
  assert.equal((await call("GET", "/api/levels?rate=31", "viewer")).status, 400);
  assert.equal((await call("GET", "/api/levels/stream?rate=31", "viewer")).status, 400);
  assert.equal((await call("GET", "/api/levels/stream", null)).status, 401);

  const stop = new AbortController();
  const answer = await fetch(`http://127.0.0.1:${port}/api/levels/stream?rate=30&kinds=mpx`, {
    headers: { authorization: `Bearer ${TOKENS.viewer}` }, signal: stop.signal,
  });
  assert.match(answer.headers.get("content-type")!, /event-stream/);
  let text = "";
  for await (const chunk of answer.body!) {
    text += Buffer.from(chunk).toString("utf8");
    if (text.split("event: levels").length > 3) break;
  }
  stop.abort();
  assert.ok(text.includes("event: hello") && text.includes('"kind":"mpx"') && !text.includes('"kind":"station"'));

  const none = await bench(context, { SYNWAVE_LEVEL_STREAMS: "0" });
  assert.equal((await none.call("GET", "/api/levels/stream", "viewer")).status, 422);
  rmSync(token, { force: true });
});
