// =============================================================================
// SYNWAVE - tests/level-ceiling.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The stored ceiling of the output level. The figures are invented for the tests.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Role } from "../src/contract.ts";
import { build, data, error, removeFolder, resource } from "./helpers.ts";

const URL_CEILING = "/api/v1/transmitter/level-ceiling";
type Bench = ReturnType<typeof build>;

const set = (bench: Bench, role: Role, parameters: Record<string, unknown>) =>
  bench.post(URL_CEILING, role, bench.command(role, "ceiling.set", "transmitter", parameters));
const view = (bench: Bench) => data(bench.get(URL_CEILING));
const reading = (bench: Bench) => (data(bench.get("/api/v1/telemetry")).readings as Record<string, unknown>[])
  .find((item) => item.metric_id === "frequency.level_ceiling");

test("without a ceiling none is invented", () => {
  const bench = build();
  assert.deepEqual(view(bench), { level_dbm: null, set_by: null, set_at: null, simulated: true });
  assert.equal(reading(bench)?.value, null);
  assert.equal(reading(bench)?.quality, "UNAVAILABLE");
});

test("any change needs the permission; the first ceiling and a raise also a confirmation", () => {
  const bench = build();
  assert.equal(error(set(bench, "operator", { level_dbm: 10, confirm: true })).code, "PERMISSION_DENIED");
  assert.equal(error(set(bench, "administrator", { level_dbm: 10 })).details.reason, "confirmation_required");
  assert.equal(view(bench).level_dbm, null);
  assert.equal(resource(set(bench, "administrator", { level_dbm: 10, confirm: true })).level_dbm, 10);
  assert.equal(reading(bench)?.value, 10);
  assert.equal(error(set(bench, "operator", { level_dbm: 10.1, confirm: true })).code, "PERMISSION_DENIED");
  assert.equal(error(set(bench, "administrator", { level_dbm: 11 })).details.reason, "confirmation_required");
  // Stopping is not enough to lower it either.
  assert.equal(error(set(bench, "operator", { level_dbm: -20 })).code, "PERMISSION_DENIED");
  assert.equal(resource(set(bench, "administrator", { level_dbm: -3.25 })).level_dbm, -3.2);
  assert.equal(view(bench).set_by, "administrator-1");
  const audit = bench.system.audit.filter((entry) => entry.action.startsWith("ceiling."));
  assert.ok(audit.some((entry) => entry.outcome === "PERMISSION_DENIED"));
  assert.deepEqual(audit.filter((entry) => entry.action === "ceiling.value").map((entry) => entry.reason), ["none -> 10 dBm", "10 -> -3.2 dBm"]);
});

test("a value outside the range or that is no number is refused", () => {
  const bench = build();
  for (const level of [41, -101, "10", null, undefined]) {
    assert.equal(error(set(bench, "administrator", { level_dbm: level, confirm: true })).code, "INVALID_SCHEMA", String(level));
  }
});

test("it changes only with the RF read as off", () => {
  const carrier = build({ SYNWAVE_SIM_CARRIER: "1" });
  assert.equal(error(set(carrier, "administrator", { level_dbm: 0, confirm: true })).details.reason, "rf_not_off");
  const lost = build();
  lost.fault("link_lost");
  lost.advance(60_000);
  assert.equal(error(set(lost, "administrator", { level_dbm: 0, confirm: true })).code, "BUSY");
  assert.equal(view(lost).level_dbm, null);
});

test("the ceiling outlives a restart", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-ceiling-"));
  try {
    const env = { SYNWAVE_DATA_DIR: folder };
    set(build(env), "administrator", { level_dbm: 7, confirm: true });
    const again = build(env);
    assert.equal(view(again).level_dbm, 7);
    assert.equal(view(again).set_by, "administrator-1");
  } finally {
    removeFolder(folder);
  }
});
