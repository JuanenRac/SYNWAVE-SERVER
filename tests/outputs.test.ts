// =============================================================================
// SYNWAVE - tests/outputs.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// 8 FM and 4 DAB at once: the overview of every output, the figures of each
// channel in use and one chain service for each multiplex. One output alone is
// served as before. The chain services are played by the test.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { build, data } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-outputs-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const START = Date.parse("2000-01-01T00:00:00Z");
const file = (name: string) => join(folder, name);
const CONF = "[ensemble]\nid = 4FFE\nlabel = Two\n\n[subchannel 1]\nbitrate_kbps = 64\nlevel = 3\n\n[service 4001]\nlabel = One\ncomponent = 1 dab+\n";
beforeEach(() => rmSync(file("request-2.json"), { force: true }));

function service(channel: number, label: string) {
  writeFileSync(file(`statistics-${channel}.json`), JSON.stringify({
    schema_version: "1.1", service: "synwave-chain", origin: "SIMULATED", timestamp: new Date(START).toISOString(),
    state: "running", uptime_s: 1, sources: [], processes: [], mux: null, encoders: [], ensemble: { eid: "4FFF", label, short_label: label },
    apply: { request_id: null, action: null, state: "idle", detail: "", revision: "0".repeat(64), can_revert: false },
  }));
}

const two = () => build({
  SYNWAVE_DAB_CHAIN_FILE: file("statistics-1.json"), SYNWAVE_DAB_CHAIN_FILE_2: file("statistics-2.json"),
  SYNWAVE_DAB_APPLY_FILE_2: file("request-2.json"),
});

test("all eight FM and four DAB outputs are always listed, off from the factory", () => {
  const outputs = data(build().get("/api/v1/outputs"));
  assert.equal(outputs.origin, "SIMULATED");
  assert.deepEqual(outputs.fm.map((item: any) => [item.channel, item.enabled, item.on_air]), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, false, null]));
  assert.deepEqual(outputs.dab.map((item: any) => [item.channel, item.enabled, item.chain]), [1, 2, 3, 4].map((n) => [n, false, null]));
});

test("with everything switched on each output has its own figures and readings", () => {
  const bench = build();
  for (let channel = 1; channel <= 8; channel += 1) {
    bench.system.simulator.values[`fm.${channel}.enabled`] = true;
    bench.system.simulator.values[`fm.${channel}.frequency_hz`] = 87_500_000 + channel * 1_000_000;
  }
  for (let channel = 1; channel <= 4; channel += 1) bench.system.simulator.values[`dab.${channel}.enabled`] = true;
  bench.system.tick();
  const outputs = data(bench.get("/api/v1/outputs"));
  assert.ok(outputs.fm.every((item: any) => item.enabled && item.quality !== null && item.deviation_peak_hz > 0));
  assert.deepEqual(outputs.dab.map((item: any) => item.label), ["Simulated", "Simulated 2", "Simulated 3", "Simulated 4"]);
  const readings = data(bench.get("/api/v1/telemetry")).readings as { metric_id: string; instance?: string; value: number }[];
  const carriers = readings.filter((item) => item.metric_id === "frequency.carrier");
  assert.deepEqual(carriers.map((item) => item.value), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => 87_500_000 + n * 1_000_000));
  assert.equal(readings.filter((item) => item.metric_id === "dab.capacity_used").length, 4);
  assert.equal(data(bench.get("/api/v1/telemetry/fm")).channels.length, 8);
});

test("each multiplex has a chain service of its own and the first one is served as before", () => {
  service(1, "One");
  service(2, "Two");
  const bench = two();
  const telemetry = data(bench.get("/api/v1/telemetry/dab"));
  assert.equal(telemetry.chain.ensemble.label, "One");
  assert.deepEqual(telemetry.chains.map((item: any) => [item.channel, item.ensemble.label]), [[1, "One"], [2, "Two"]]);
  const only = data(build({ SYNWAVE_DAB_CHAIN_FILE: file("statistics-1.json") }).get("/api/v1/telemetry/dab"));
  assert.equal("chains" in only, false);
  assert.equal(data(bench.get("/api/v1/dab/multiplex")).channel, 1);
  assert.equal(data(bench.get("/api/v1/dab/multiplex")).enabled, false);
  assert.equal(data(bench.get("/api/v1/dab/multiplex?channel=2")).can_apply, true);
  assert.equal(bench.get("/api/v1/dab/multiplex?channel=5").status, 400);
});

test("an order goes to the chain of the multiplex it names", () => {
  service(2, "Two");
  const bench = two();
  const send = (parameters: Record<string, unknown>) =>
    bench.post("/api/v1/dab/multiplex", "engineer", bench.command("engineer", "multiplex.apply", "multiplex", parameters));
  assert.equal(send({ multiplex: CONF, confirm: true }).status, 409);
  assert.equal(send({ multiplex: CONF, confirm: true, channel: 9 }).status, 400);
  const answer = send({ multiplex: CONF, confirm: true, channel: 2 });
  assert.equal(answer.status, 200);
  assert.equal(JSON.parse(readFileSync(file("request-2.json"), "utf8")).multiplex, CONF);
  assert.equal(existsSync(file("request-1.json")), false);
});

test("two multiplexes never share a file", () => {
  assert.throws(() => loadConfig({ SYNWAVE_DAB_CHAIN_FILE: file("a"), SYNWAVE_DAB_CHAIN_FILE_2: file("a") }), /of its own/);
  assert.throws(() => loadConfig({ SYNWAVE_DAB_APPLY_FILE_3: file("b") }), /SYNWAVE_DAB_CHAIN_FILE_3/);
});
