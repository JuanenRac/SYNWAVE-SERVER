// =============================================================================
// SYNWAVE - tests/transactions.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The switch, the limits and the revert of the configuration transactions.
// Everything runs on the simulator and a fake clock; there is no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { parseLimits, violations } from "../src/limits.ts";
import { build, data, error, resource } from "./helpers.ts";

const LIMITS = { rules: { alpha: { type: "number", min: 0, max: 10 }, beta: { type: "string", values: ["one", "two"] }, gamma: { type: "boolean" } } };

function withLimitsFile<T>(document: unknown, body: (path: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), "synwave-limits-"));
  try {
    const path = join(folder, "limits.json");
    writeFileSync(path, typeof document === "string" ? document : JSON.stringify(document));
    return body(path);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("by default transactions are on, with the limits of the contract and no revert", () => {
  const config = loadConfig({});
  assert.equal(config.transactionsEnabled, true);
  assert.equal(config.transactionMaxSettings, 64);
  assert.equal(config.transactionMaxOpen, 8);
  assert.equal(config.transactionAutoRevert, false);
  assert.equal(config.transactionLimits, null);
});

test("the settings of the transactions are checked when the server starts", () => {
  for (const env of [{ SYNWAVE_TXN_ENABLED: "yes" }, { SYNWAVE_TXN_MAX_SETTINGS: "65" }, { SYNWAVE_TXN_MAX_OPEN: "0" },
    { SYNWAVE_TXN_AUTO_REVERT: "true" }, { SYNWAVE_TXN_LIMITS_FILE: join(tmpdir(), "synwave-no-such-limits.json") }]) {
    assert.throws(() => loadConfig(env), JSON.stringify(env));
  }
  assert.equal(loadConfig({ SYNWAVE_TXN_ENABLED: "0" }).transactionsEnabled, false);
});

test("the limits file refuses what it does not understand", () => {
  for (const wrong of ["not json", [], {}, { rules: [] }, { rules: { a: { type: "float" } } }, { rules: { a: { type: "number", min: 5, max: 1 } } },
    { rules: { a: { type: "string", values: [] } } }, { rules: { a: { type: "number", max: "9" } } }, { rules: {}, extra: true },
    { rules: {}, allow_unknown: "yes" }]) {
    assert.throws(() => withLimitsFile(wrong, (path) => loadConfig({ SYNWAVE_TXN_LIMITS_FILE: path })), JSON.stringify(wrong));
  }
});

test("a setting is checked against its rule", () => {
  const limits = parseLimits(LIMITS);
  assert.deepEqual(violations({ alpha: 5, beta: "one", gamma: true }, limits), []);
  const reasons = Object.fromEntries(violations({ alpha: 11, beta: "three", gamma: "x", delta: 1 }, limits).map((v) => [v.setting, v.reason]));
  assert.deepEqual(reasons, { alpha: "above the maximum", beta: "not an allowed value", gamma: "expected boolean", delta: "no rule for this setting" });
  assert.deepEqual(violations({ alpha: -1 }, limits).map((v) => v.reason), ["below the minimum"]);
  assert.deepEqual(violations({ delta: 1 }, parseLimits({ ...LIMITS, allow_unknown: true })), []);
});

test("with the switch off no transaction can be created, and what was committed stays", () => {
  const bench = build({ SYNWAVE_TXN_ENABLED: "0" });
  const answer = bench.create("t-1");
  assert.equal(answer.status, 409);
  assert.equal(error(answer).code, "INVALID_STATE");
  assert.equal(data(bench.get("/api/v1/configs")).generation, 0);
});

test("a transaction over the limit of settings or of open ones is refused", () => {
  const bench = build({ SYNWAVE_TXN_MAX_SETTINGS: "2", SYNWAVE_TXN_MAX_OPEN: "2" });
  assert.equal(error(bench.create("t-0", { a: 1, b: 2, c: 3 })).code, "INVALID_SCHEMA");
  assert.ok(bench.create("t-1", { a: 1 }).status < 300);
  assert.ok(bench.create("t-2", { a: 2 }).status < 300);
  assert.equal(error(bench.create("t-3", { a: 3 })).code, "RESOURCE_EXHAUSTED");
  // Ending one frees a place.
  bench.step("t-1", "abort");
  assert.ok(bench.create("t-3", { a: 3 }).status < 300);
  // A repeat of one already on record is not a new one.
  assert.ok(bench.create("t-3", { a: 3 }).status < 300);
});

test("validation rejects a change outside the limits and nothing is applied", () => {
  withLimitsFile(LIMITS, (path) => {
    const bench = build({ SYNWAVE_TXN_LIMITS_FILE: path });
    bench.create("t-1", { alpha: 99, beta: "two" });
    bench.step("t-1", "stage");
    const refused = bench.step("t-1", "validate");
    assert.equal(error(refused).code, "INCOMPATIBLE_HARDWARE");
    assert.deepEqual(error(refused).details.violations, [{ setting: "alpha", reason: "above the maximum" }]);
    const view = data(bench.get("/api/v1/config-transactions/t-1"));
    assert.equal(view.state, "REJECTED");
    assert.equal(view.error_code, "OUT_OF_RANGE");
    assert.equal(error(bench.step("t-1", "prepare")).code, "INVALID_STATE");
    assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
    assert.equal(bench.system.generation, 0);
    assert.deepEqual(data(bench.get("/api/v1/configs")).settings, {});

    bench.create("t-2", { alpha: 3, beta: "two" });
    bench.step("t-2", "stage");
    const passed = bench.step("t-2", "validate");
    assert.equal(resource(passed).state, "VALIDATED");
    assert.ok((resource(passed).report as { rule: string; result: string }[]).some((line) => line.rule === "settings_limits" && line.result === "PASS"));
    bench.step("t-2", "prepare");
    assert.equal(resource(bench.step("t-2", "commit")).state, "COMPLETE");
    assert.deepEqual(data(bench.get("/api/v1/configs")).settings, { alpha: 3, beta: "two" });
  });
});

test("without the revert a failed commit keeps the old settings in the record and raises the alarm", () => {
  const bench = build();
  bench.prepared("t-0");
  bench.step("t-0", "commit");
  bench.prepared("t-1");
  bench.fault("partial_commit");
  assert.equal(resource(bench.step("t-1", "commit")).state, "ROLLBACK_REQUIRED");
  assert.ok(bench.system.activeAlarm("CONFIG_ROLLBACK_REQUIRED"));
  assert.equal(bench.system.generation, 1);
});

test("with the revert a partial commit is undone and read back, and no alarm is left", () => {
  const bench = build({ SYNWAVE_TXN_AUTO_REVERT: "1" });
  bench.create("t-0", { alpha: 1 });
  for (const name of ["stage", "validate", "prepare", "commit"]) bench.step("t-0", name);
  assert.deepEqual(bench.system.settings, { alpha: 1 });
  const seen: string[] = [];
  bench.system.subscribe((event) => seen.push(`${event.event_type}:${JSON.stringify(event.payload?.restored)}`));
  bench.create("t-1", { alpha: 2, beta: "x", gamma: true, delta: 4 });
  for (const name of ["stage", "validate", "prepare"]) bench.step("t-1", name);
  bench.fault("partial_commit");
  const result = bench.step("t-1", "commit");
  assert.equal(resource(result).state, "ROLLBACK_REQUIRED");
  assert.equal(resource(result).error_code, "READBACK_MISMATCH");
  assert.equal(bench.system.generation, 1);
  assert.deepEqual(bench.system.settings, { alpha: 1 });
  assert.deepEqual(bench.system.simulator.readback(), { alpha: 1 });
  assert.equal(bench.system.activeAlarm("CONFIG_ROLLBACK_REQUIRED"), undefined);
  assert.ok(seen.includes("CONFIG_REVERTED:true"));
  // The server is not blocked: the next change goes through once the fault is gone.
  bench.fault("partial_commit", false);
  bench.create("t-2", { alpha: 3 });
  for (const name of ["stage", "validate", "prepare"]) bench.step("t-2", name);
  assert.equal(resource(bench.step("t-2", "commit")).state, "COMPLETE");
});

test("with the revert, when the old settings cannot be read back either, the alarm is raised", () => {
  const bench = build({ SYNWAVE_TXN_AUTO_REVERT: "1" });
  bench.prepared("t-1");
  bench.fault("readback_mismatch");
  assert.equal(resource(bench.step("t-1", "commit")).state, "ROLLBACK_REQUIRED");
  assert.ok(bench.system.activeAlarm("CONFIG_ROLLBACK_REQUIRED"));
  assert.equal(bench.system.generation, 0);
  assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
});
