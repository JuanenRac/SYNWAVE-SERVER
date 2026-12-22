// =============================================================================
// SYNWAVE - tests/transaction-gaps.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Gaps of the configuration transactions: the edges of the limits, values that
// are not finite as they arrive on the wire, all-or-nothing on every way to
// fail, and the trail left in the events and in the audit.
// Everything runs on the simulator and a fake clock; there is no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, data, error, resource } from "./helpers.ts";

const settingsOf = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`s${index}`, index]));

const eventsOf = (bench: ReturnType<typeof build>, txn: string) =>
  bench.system.events.filter((event) => event.correlation_id === txn) as unknown as Record<string, any>[];

test("exactly the largest number of settings is accepted and one more is refused", () => {
  const bench = build();
  assert.equal(resource(bench.create("t-max", settingsOf(64))).state, "CREATED");
  const over = bench.create("t-over", settingsOf(65));
  assert.equal(over.status, 400);
  assert.equal(error(over).code, "INVALID_SCHEMA");
  assert.equal(error(bench.step("t-over", "stage")).code, "NOT_FOUND");
});

test("a lower limit of settings holds at its edge", () => {
  const bench = build({ SYNWAVE_TXN_MAX_SETTINGS: "3" });
  assert.equal(resource(bench.create("t-1", settingsOf(3))).state, "CREATED");
  assert.equal(error(bench.create("t-2", settingsOf(4))).code, "INVALID_SCHEMA");
});

test("the limit of open transactions frees a place when one ends, and a repeat does not take one", () => {
  const bench = build({ SYNWAVE_TXN_MAX_OPEN: "2" });
  bench.create("t-1", { alpha: 1 });
  bench.create("t-2", { alpha: 2 });
  assert.equal(resource(bench.create("t-2", { alpha: 2 })).state, "CREATED");
  assert.equal(error(bench.create("t-3", { alpha: 3 })).code, "RESOURCE_EXHAUSTED");
  bench.step("t-1", "abort");
  assert.equal(resource(bench.create("t-3", { alpha: 3 })).state, "CREATED");
  assert.equal(error(bench.create("t-4", { alpha: 4 })).code, "RESOURCE_EXHAUSTED");
});

test("a value that is not finite is refused as it arrives on the wire, and nothing is recorded", () => {
  const bench = build();
  for (const text of ['{"alpha":1e999}', '{"alpha":-1e999}', '{"alpha":1,"beta":1e400}']) {
    const settings = JSON.parse(text) as Record<string, unknown>;
    const answer = bench.create("t-wire", settings);
    assert.equal(answer.status, 400, text);
    assert.equal(error(answer).code, "INVALID_SCHEMA", text);
  }
  assert.equal(error(bench.step("t-wire", "stage")).code, "NOT_FOUND");
  assert.equal(resource(bench.create("t-wire", { alpha: 1.5 })).state, "CREATED");
});

test("one setting that is not valid refuses the whole set", () => {
  const bench = build();
  for (const settings of [{ alpha: 1, beta: Number.NaN }, { alpha: 1, beta: undefined }, { alpha: 1, beta: [1] }, { alpha: 1, "bad key": 2 }]) {
    assert.equal(error(bench.create("t-1", settings as Record<string, unknown>)).code, "INVALID_SCHEMA");
  }
  assert.equal(error(bench.step("t-1", "stage")).code, "NOT_FOUND");
  assert.equal(data(bench.get("/api/v1/configs")).generation, 0);
});

test("all or nothing: every way to fail leaves the settings and the generation as they were", () => {
  const limits = { SYNWAVE_TXN_MAX_OPEN: "8" };
  const outcomes: Record<string, (bench: ReturnType<typeof build>) => void> = {
    aborted: (bench) => bench.step("t", "abort"),
    expired: (bench) => bench.advance(60_000),
    rejected: (bench) => {
      bench.step("t", "stage");
      bench.fault("incompatible_hardware");
      bench.step("t", "validate");
    },
    blocked: (bench) => {
      bench.step("t", "stage");
      bench.step("t", "validate");
      bench.step("t", "prepare");
      bench.fault("mute_lost");
      bench.step("t", "commit");
    },
    mismatch: (bench) => {
      bench.step("t", "stage");
      bench.step("t", "validate");
      bench.step("t", "prepare");
      bench.fault("readback_mismatch");
      bench.step("t", "commit");
    },
  };
  for (const [name, fail] of Object.entries(outcomes)) {
    const bench = build(limits);
    bench.create("t", { alpha: 9, beta: "x" });
    fail(bench);
    assert.equal(bench.system.generation, 0, name);
    assert.deepEqual(data(bench.get("/api/v1/configs")).settings, {}, name);
  }
});

test("a completed transaction applies the whole set at once and the next one builds on the new generation", () => {
  const bench = build();
  bench.prepared("t-1");
  assert.equal(resource(bench.step("t-1", "commit")).state, "COMPLETE");
  assert.equal(data(bench.get("/api/v1/configs")).generation, 1);
  assert.deepEqual(data(bench.get("/api/v1/configs")).settings, { alpha: 1, beta: "two" });
  assert.equal(error(bench.create("t-2", { alpha: 2 }, 0)).code, "STALE_REVISION");
  assert.equal(resource(bench.create("t-2", { alpha: 2 }, 1)).target_generation, 2);
});

test("a commit repeated after it completed is refused and changes nothing", () => {
  const bench = build();
  bench.prepared("t-1");
  bench.step("t-1", "commit");
  assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
  assert.equal(bench.system.generation, 1);
});

test("each state a transaction goes through is an event with the identifier of the transaction", () => {
  const bench = build();
  bench.prepared("t-1");
  bench.step("t-1", "commit");
  const states = eventsOf(bench, "t-1").filter((event) => event.event_type === "CONFIG_TRANSACTION").map((event) => event.payload.state);
  assert.deepEqual(states, ["CREATED", "STAGED", "VALIDATED", "PREPARED", "COMMITTED", "COMPLETE"]);
});

test("a failed readback is an event of severity ERROR", () => {
  const bench = build();
  bench.prepared("t-1");
  bench.fault("readback_mismatch");
  bench.step("t-1", "commit");
  const last = eventsOf(bench, "t-1").filter((event) => event.event_type === "CONFIG_TRANSACTION").pop();
  assert.equal(last?.payload.state, "ROLLBACK_REQUIRED");
  assert.equal(last?.severity, "ERROR");
});

test("the audit records each step with who, what and the outcome, and the refused ones too", () => {
  const bench = build();
  bench.create("t-1");
  bench.step("t-1", "stage");
  bench.step("t-1", "commit");
  const entries = (data(bench.get("/api/v1/audit/events", "engineer")).entries as Record<string, any>[]).filter((entry) => entry.action.startsWith("config."));
  assert.deepEqual(entries.map((entry) => entry.action), ["config.create", "config.stage", "config.commit"]);
  assert.ok(entries.every((entry) => entry.actor === "engineer-1" && entry.role === "engineer"));
  assert.equal(entries[2]?.target, "t-1");
  assert.notEqual(entries[2]?.outcome, entries[0]?.outcome);
});

test("a viewer or an operator cannot create or end a transaction, and the transaction stays as it was", () => {
  const bench = build();
  bench.create("t-1");
  for (const role of ["viewer", "operator"] as const) {
    const answer = bench.post("/api/v1/config-transactions/t-1/abort", role, bench.command(role, "config.abort", "t-1"));
    assert.equal(answer.status, 403, role);
  }
  assert.equal(data(bench.get("/api/v1/config-transactions/t-1")).state, "CREATED");
});
