// =============================================================================
// SYNWAVE - tests/watch.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits of the readings: the shared cases of SYNWAVE-CORE and the alarms they raise in the server.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { QUANTITIES } from "../src/catalog.ts";
import { checkSchema } from "../src/schema.ts";
import { LimitMonitor, withOverrides } from "../src/watch.ts";
import { build, data, error, resource } from "./helpers.ts";

const shared = JSON.parse(readFileSync(new URL("../schemas/catalog/alarm-cases.json", import.meta.url), "utf8")) as {
  cases: (Record<string, any> & { name: string; steps: { at_ms: number; value: number | null; level: string | null }[] })[];
};

test("every shared case of SYNWAVE-CORE is reproduced", () => {
  assert.ok(shared.cases.length >= 5);
  for (const item of shared.cases) {
    const monitor = new LimitMonitor(item as never);
    for (const step of item.steps) assert.equal(monitor.update(step.value, step.at_ms), step.level, `${item.name} at ${step.at_ms}`);
  }
});

test("limits of an installation replace those of the catalog, and nonsense is refused", () => {
  const vswr = QUANTITIES.find((quantity) => quantity.id === "pa.vswr")!;
  assert.equal(withOverrides(vswr, { "alarm.pa.vswr.high_warning": 1.7 }).limits.high_warning, 1.7);
  assert.equal(vswr.limits.high_warning, 1.5, "the catalog is not changed");
  assert.throws(() => withOverrides(vswr, { "alarm.pa.vswr.high_warning": 3 }), /order/);
  assert.throws(() => withOverrides(vswr, { "alarm.pa.vswr.hysteresis": -1 }));
  assert.throws(() => withOverrides(vswr, { "alarm.pa.vswr.unit": "x" }));
});

const limitAlarms = (bench: ReturnType<typeof build>) =>
  data(bench.get("/api/v1/alarms")).alarms.filter((alarm: Record<string, unknown>) => alarm.activation_condition !== undefined && alarm.active);

const pass = (bench: ReturnType<typeof build>, seconds: number) => {
  for (let index = 0; index < seconds; index += 1) bench.advance(1000);
};

test("nothing is out of limits at rest, with or without a pretend carrier", () => {
  for (const env of [{}, { SYNWAVE_SIM_CARRIER: "1" }] as Record<string, string>[]) {
    const bench = build(env);
    pass(bench, 120);
    assert.deepEqual(limitAlarms(bench), []);
  }
});

test("a fan that stops raises an alarm per quantity and instance, which can be acknowledged and clears by itself", () => {
  const bench = build();
  bench.fault("fan_failure");
  pass(bench, 8);
  const [alarm] = limitAlarms(bench);
  assert.equal(alarm.code, "FAN_FAILED");
  assert.equal(alarm.source, "fans.speed");
  assert.equal(alarm.instance_id, "1");
  assert.equal(alarm.latched, false);
  assert.deepEqual(checkSchema(alarm, "alarm"), []);
  const seen = bench.post(`/api/v1/alarms/${alarm.alarm_id}/acknowledge`, "operator", bench.command("operator", "alarm.acknowledge", alarm.alarm_id));
  assert.equal(resource(seen).acknowledged_by, "operator-1");
  bench.fault("fan_failure", false);
  pass(bench, 8);
  assert.deepEqual(limitAlarms(bench), []);
});

test("a critical limit mutes, and the transmitter is stopped again when the cause is gone; a latched one waits to be cleared", () => {
  const bench = build();
  bench.fault("over_temperature");
  pass(bench, 8);
  const hot = limitAlarms(bench).find((alarm: Record<string, unknown>) => alarm.source === "pa.module_temperature");
  assert.equal(hot.code, "PA_OVERTEMPERATURE");
  assert.equal(hot.severity, "CRITICAL");
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "FAULT_MUTED");
  bench.fault("over_temperature", false);
  pass(bench, 15);
  assert.deepEqual(limitAlarms(bench), []);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "STOPPED");
});

test("a latched limit alarm stays after its cause until the authorised procedure", () => {
  const bench = build({ SYNWAVE_SIM_CARRIER: "1" });
  bench.fault("high_vswr");
  pass(bench, 3);
  const [alarm] = limitAlarms(bench).filter((item: Record<string, unknown>) => item.code === "PA_VSWR_HIGH");
  assert.equal(alarm.latched, true);
  const clear = () => bench.post("/api/v1/maintenance/clear-fault", "service", bench.command("service", "fault.clear", alarm.alarm_id, { alarm_id: alarm.alarm_id }));
  assert.equal(error(clear()).code, "INTERLOCK_OPEN");
  bench.fault("high_vswr", false);
  pass(bench, 10);
  assert.ok(limitAlarms(bench).some((item: Record<string, unknown>) => item.alarm_id === alarm.alarm_id), "latched");
  assert.equal(clear().status, 200);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "STOPPED");
});

test("a lost link neither raises nor clears, and an alarm outlives a restart", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "synwave-watch-"));
  try {
    const bench = build({ SYNWAVE_DATA_DIR: dataDir });
    bench.fault("fan_failure");
    pass(bench, 8);
    const before = limitAlarms(bench);
    bench.fault("link_lost");
    pass(bench, 20);
    assert.equal(limitAlarms(bench).length, before.length);
    const again = build({ SYNWAVE_DATA_DIR: dataDir });
    assert.equal(limitAlarms(again)[0].alarm_id, before[0].alarm_id);
    pass(again, 8);
    assert.deepEqual(limitAlarms(again), [], "the pretend fault is gone after the restart, and the alarm clears");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
