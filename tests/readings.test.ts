// =============================================================================
// SYNWAVE - tests/readings.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The live readings of the catalog of SYNWAVE-CORE and the FM and DAB snapshots.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createSynwaveServer } from "../src/app.ts";
import { QUANTITIES } from "../src/catalog.ts";
import { reportedInstances } from "../src/plant.ts";
import { checkSchema } from "../src/schema.ts";
import { build, data, TOKENS } from "./helpers.ts";

type Item = Record<string, any>;
const readings = (bench: ReturnType<typeof build>): Item[] => data(bench.get("/api/v1/telemetry")).readings;
const one = (bench: ReturnType<typeof build>, id: string, instance?: string): Item =>
  readings(bench).find((item) => item.metric_id === id && item.instance === instance) as Item;

test("every quantity of the catalog is read, says it is simulated and fits the contract", () => {
  const bench = build();
  const all = readings(bench);
  assert.equal(all.length, QUANTITIES.reduce((total, quantity) => total + reportedInstances(quantity).length, 0));
  for (const reading of all) {
    assert.equal(reading.origin, "SIMULATED", reading.metric_id);
    assert.deepEqual(checkSchema(reading, "telemetry"), [], reading.metric_id);
    assert.equal(reading.quality === "VALID", reading.value !== null, reading.metric_id);
  }
  assert.deepEqual(checkSchema(data(bench.get("/api/v1/telemetry/catalog")), "quantity-catalog"), []);
});

test("the quantities of the catalog 1.2 have a simulated figure", () => {
  const bench = build();
  for (const [id, instance] of [["supply.load_shed"], ["thermal.heatsink_base_temperature"], ["fans.running_hours", "1"], ["fans.running_hours", "2"], ["frequency.level_ceiling"]] as [string, string?][]) {
    assert.equal(one(bench, id, instance).quality, "VALID", id);
  }
});

test("without a pretend carrier there is no power on air and what cannot be known is null, not zero", () => {
  const bench = build();
  assert.equal(one(bench, "pa.forward_power", "1").value, 0);
  assert.equal(one(bench, "pa.vswr", "1").value, null);
  assert.equal(one(bench, "pa.vswr", "1").quality, "UNAVAILABLE");
  assert.equal(data(bench.get("/api/v1/telemetry/fm")).channels[0].on_air, false);
  assert.ok(one(bench, "thermal.board_temperature").value > 0);
  assert.equal(data(bench.get("/api/v1/transmitter")).transmit, "inhibited");
});

test("a pretend carrier gives power figures, drops them on a request to mute and never moves the transmitter", () => {
  const bench = build({ SYNWAVE_SIM_CARRIER: "1" });
  assert.ok(one(bench, "pa.forward_power", "1").value > 250);
  assert.ok(one(bench, "pa.vswr", "1").value > 1);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "STOPPED");
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  bench.advance(1000);
  assert.equal(one(bench, "pa.forward_power", "1").value, 0);
  assert.equal(data(bench.get("/api/v1/telemetry/fm")).channels[0].on_air, false);
});

test("the faults of the pretend equipment show in the readings", () => {
  const bench = build({ SYNWAVE_SIM_CARRIER: "1" });
  bench.fault("over_temperature");
  bench.fault("fan_failure");
  bench.fault("high_vswr");
  assert.ok(one(bench, "pa.module_temperature", "1").value > 85);
  assert.equal(one(bench, "fans.speed", "1").value, 0);
  assert.ok(one(bench, "fans.speed", "2").value > 0);
  assert.ok(one(bench, "pa.vswr", "1").value > 2);
  bench.fault("psu_failure");
  assert.equal(one(bench, "psu.dc_ok", "1").value, 0);
  assert.equal(one(bench, "pa.forward_power", "1").value, 0);
});

test("the FM and DAB snapshots fit their contracts, live and stale", () => {
  const bench = build();
  for (const [band, schema] of [["fm", "fm-telemetry"], ["dab", "dab-telemetry"]] as const) {
    const [channel] = data(bench.get(`/api/v1/telemetry/${band}`)).channels;
    assert.equal(channel.origin, "SIMULATED");
    assert.equal(channel.quality, "VALID");
    assert.deepEqual(checkSchema(channel, schema), []);
  }
  bench.system.simulator.values = {
    ...bench.system.simulator.values, "fm.1.rds_enabled": true, "fm.1.rds_ps": "SIM", "fm.1.rds_af_mhz": "100.5,101", "dab.1.eti_output": true,
    "dab.1.edi_enabled": true, "dab.1.tist_enabled": true,
  };
  bench.advance(5000);
  const fm = data(bench.get("/api/v1/telemetry/fm")).channels[0];
  assert.deepEqual(checkSchema(fm, "fm-telemetry"), []);
  assert.deepEqual(fm.rds.af_hz, [100_500_000, 101_000_000]);
  const dab = data(bench.get("/api/v1/telemetry/dab")).channels[0];
  assert.deepEqual(checkSchema(dab, "dab-telemetry"), []);
  assert.equal(dab.eti.frame_bytes, 6144);
  bench.fault("link_lost");
  bench.advance(5000);
  assert.equal(data(bench.get("/api/v1/telemetry/fm")).channels[0].quality, "STALE");
});

test("the WebSocket telemetry message carries the readings and both snapshots", async () => {
  const bench = build();
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`);
  try {
    const message = await new Promise<Item>((resolve, reject) => {
      socket.on("error", reject);
      socket.on("message", (raw) => {
        const item = JSON.parse(raw.toString()) as Item;
        if (item.status === "ok") socket.send(JSON.stringify({ type: "auth", token: TOKENS.viewer }));
        if (item.type === "snapshot") bench.advance(1000);
        if (item.type === "telemetry") resolve(item);
      });
    });
    assert.ok(message.readings.length > 40);
    assert.deepEqual(checkSchema(message.fm[0], "fm-telemetry"), []);
    assert.deepEqual(checkSchema(message.dab[0], "dab-telemetry"), []);
  } finally {
    socket.terminate();
    server.closeAllConnections();
    server.close();
  }
});
