// =============================================================================
// SYNWAVE - tests/node-alarm-clock.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The alarm numbers of a node that nothing knows, and GET /api/v1/clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, data } from "./helpers.ts";

const unknownAlarms = (built: ReturnType<typeof build>) =>
  [...built.system.alarms.values()].filter((alarm) => alarm.code === "NODE_ALARM_UNKNOWN" && alarm.active);

test("an unknown alarm number of a node warns with the node and the number, once, and latches nothing", () => {
  const built = build();
  const unit = built.system.nodeSource.units[0]!;
  unit.alarms = [260, 999];
  built.advance(100);
  built.advance(100);
  const found = unknownAlarms(built);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.severity, found[0]!.latched, found[0]!.source, found[0]!.instance_id], ["WARNING", false, "pa-1", "999"]);
  assert.match(found[0]!.activation_condition!, /999/);
  assert.throws(() => built.system.clearFault(found[0]!.alarm_id), /still there/);
  unit.alarms = [];
  built.advance(100);
  assert.equal(unknownAlarms(built).length, 0);
});

test("a node that falls silent keeps its warning, and numbers that are no alarm number are ignored", () => {
  const built = build();
  const unit = built.system.nodeSource.units[1]!;
  unit.alarms = [999, 1000, -1, 1.5, 70000];
  built.advance(100);
  assert.deepEqual(unknownAlarms(built).map((alarm) => alarm.instance_id).sort(), ["1000", "999"]);
  built.system.nodeSource.units.splice(1, 1);
  built.advance(60_000);
  assert.equal(unknownAlarms(built).length, 2);
});

test("GET /api/v1/clock gives the reference and the tuning of the oscillator", async () => {
  const built = build();
  built.advance(100);
  const clock = data(await built.get("/api/v1/clock"));
  assert.equal(clock.simulated, true);
  assert.equal(clock.reference.source, "GNSS");
  assert.equal(clock.time_quality, "SYNCED");
  assert.equal(clock.ocxo.tune_used_percent, 58);
  // 42 % left at 0.01 % a day: 4200 days.
  assert.equal(clock.ocxo.exhaustion_date, new Date(built.clock.wall().getTime() + 4200 * 86_400_000).toISOString().slice(0, 10));
});

test("no drift, a date too far or a stale reading leave the date empty", async () => {
  const built = build();
  built.advance(100);
  const read = async () => data(await built.get("/api/v1/clock")).ocxo;
  for (const percent_per_day of [0, 1e-6]) {
    built.system.simulator.oscillator = { used_percent: 58, percent_per_day };
    assert.deepEqual(await read(), { tune_used_percent: 58, exhaustion_date: null });
  }
  built.system.simulator.faults.add("link_lost");
  built.advance(60_000);
  assert.deepEqual(await read(), { tune_used_percent: null, exhaustion_date: null });
});

test("the time of day is holdover for a while without a reference and then unsynchronised", async () => {
  const built = build({ SYNWAVE_TIME_HOLDOVER_S: "60" });
  built.advance(100);
  const quality = async () => data(await built.get("/api/v1/clock")).time_quality;
  built.system.simulator.faults.add("reference_lost");
  built.advance(1000);
  assert.equal(await quality(), "HOLDOVER");
  built.advance(120_000);
  assert.equal(await quality(), "UNSYNCED");
  built.system.simulator.faults.delete("reference_lost");
  built.advance(1000);
  assert.equal(await quality(), "SYNCED");
});
