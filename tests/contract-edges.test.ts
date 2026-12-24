// =============================================================================
// SYNWAVE - tests/contract-edges.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Edges of the contract functions, of the simulator and of what the server
// keeps in memory: exact limits of ages, every cell of the RF condition, one
// guard at a time in the commit, the order of keys in a digest, and what is
// dropped when the history is full. No network; a fake clock drives the time.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import * as contract from "../src/contract.ts";
import { loadConfig } from "../src/config.ts";
import { Simulator, type Clock } from "../src/simulator.ts";
import { digestOf, System } from "../src/system.ts";

function fakeClock() {
  let now = 0;
  const clock: Clock = { mono: () => now, wall: () => new Date(Date.UTC(2000, 0, 1) + now) };
  return { clock, set: (value: number) => { now = value; } };
}

test("the age of a reading is good up to the limit, stale one millisecond after and unknown without a value", () => {
  assert.equal(contract.qualityAt(0, 100), "VALID");
  assert.equal(contract.qualityAt(100, 100), "VALID");
  assert.equal(contract.qualityAt(101, 100), "STALE");
  assert.equal(contract.qualityAt(-1, 100), "UNAVAILABLE");
  assert.equal(contract.qualityAt(null, 100, "SENSOR_FAULT"), "UNAVAILABLE");
  for (const reported of ["INVALID", "OUT_OF_RANGE", "SATURATED", "SENSOR_FAULT"] as const) {
    assert.equal(contract.qualityAt(10_000, 100, reported), reported, `${reported} is never turned into STALE`);
  }
  assert.equal(contract.healthAt(0, 100, "DEGRADED"), "DEGRADED");
  assert.equal(contract.healthAt(100, 100, "CRITICAL"), "CRITICAL");
  assert.equal(contract.healthAt(101, 100, "ONLINE"), "UNKNOWN");
  assert.equal(contract.healthAt(-1, 100, "ONLINE"), "UNKNOWN");
  assert.equal(contract.healthAt(null, 100, "ONLINE"), "UNKNOWN");
});

test("every cell of the RF condition table", () => {
  const table: [contract.TransmitterState | null, boolean | null, string][] = [
    [null, true, "UNKNOWN"], [null, false, "UNKNOWN"], [null, null, "UNKNOWN"],
    ["TX_ACTIVE", null, "UNKNOWN"], ["STOPPED", null, "UNKNOWN"],
    ["TX_ACTIVE", false, "ACTIVE"], ["TX_ACTIVE", true, "UNKNOWN"],
    ["STOPPED", false, "UNKNOWN"], ["FAULT_MUTED", false, "UNKNOWN"], ["READY_MUTED", false, "UNKNOWN"],
    ["STOPPED", true, "MUTED"], ["READY_MUTED", true, "MUTED"], ["STOPPING", true, "MUTED"], ["RECOVERY_REQUIRED", true, "MUTED"],
    ["FAULT_MUTED", true, "FAULT-MUTED"],
  ];
  for (const [state, mute, expected] of table) assert.equal(contract.rfCondition(state, mute), expected, `${state} ${mute}`);
  // Only the physical mute feedback can say ACTIVE: no state alone does.
  for (const state of contract.TRANSMITTER_STATES) {
    for (const mute of [true, null] as const) assert.notEqual(contract.rfCondition(state, mute), "ACTIVE", `${state} ${mute}`);
  }
});

test("a transmit condition holds only with true and an age from zero to the limit", () => {
  const signal = (value: boolean | null, ageMs: number | null, limitMs = 10) => ({ value, ageMs, limitMs });
  const blocked = (s: ReturnType<typeof signal>) => contract.txBlockers({ SYSTEM_READY: s }).includes("SYSTEM_READY");
  assert.equal(blocked(signal(true, 0)), false);
  assert.equal(blocked(signal(true, 10)), false);
  assert.equal(blocked(signal(true, 11)), true);
  assert.equal(blocked(signal(true, -1)), true);
  assert.equal(blocked(signal(true, null)), true);
  assert.equal(blocked(signal(false, 0)), true);
  assert.equal(blocked(signal(null, 0)), true);
  assert.equal(blocked(signal(true, Number.NaN)), true, "an age that is not a number never holds");
  assert.equal(blocked(signal(true, 0, 0)), false, "a limit of zero accepts an age of zero");
  assert.equal(blocked(signal(true, 1, 0)), true);
  // The answer follows the order of the contract, whatever the order the signals were given in.
  const all = Object.fromEntries(contract.TX_CONDITIONS.map((name) => [name, signal(false, 0)]));
  assert.deepEqual(contract.txBlockers(all), [...contract.TX_CONDITIONS]);
  const reversed = Object.fromEntries([...contract.TX_CONDITIONS].reverse().map((name) => [name, signal(false, 0)]));
  assert.deepEqual(contract.txBlockers(reversed), [...contract.TX_CONDITIONS]);
});

test("each commit guard blocks alone, and a null reading blocks like a false one", () => {
  const txn: contract.Transaction = {
    txn_id: "t", boot_id: "b", base_generation: 4, target_generation: 5, payload_digest: "d", state: "PREPARED",
  };
  const good: contract.CommitContext = {
    bootId: "b", activeGeneration: 4, stagedDigest: "d", expired: false, muteConfirmed: true, disarmed: true, hardwareCompatible: true,
    latchedFault: false,
  };
  assert.deepEqual(contract.commitBlockers(txn, good), []);
  const cases: [contract.CommitGuard, contract.Transaction, contract.CommitContext][] = [
    ["VALIDATED_AND_PREPARED", { ...txn, state: "VALIDATED" }, good],
    ["NOT_EXPIRED", txn, { ...good, expired: true }],
    ["NOT_EXPIRED", txn, { ...good, expired: null }],
    ["SAME_BOOT", txn, { ...good, bootId: "other" }],
    ["BASE_GENERATION", txn, { ...good, activeGeneration: 5 }],
    ["BASE_GENERATION", txn, { ...good, activeGeneration: 3 }],
    ["TARGET_GENERATION", { ...txn, target_generation: 6 }, good],
    ["TARGET_GENERATION", { ...txn, target_generation: 4 }, good],
    ["SAME_DIGEST", txn, { ...good, stagedDigest: "e" }],
    ["SAME_DIGEST", txn, { ...good, stagedDigest: null }],
    ["MUTE_CONFIRMED", txn, { ...good, muteConfirmed: false }],
    ["MUTE_CONFIRMED", txn, { ...good, muteConfirmed: null }],
    ["DISARMED", txn, { ...good, disarmed: false }],
    ["DISARMED", txn, { ...good, disarmed: null }],
    ["HARDWARE_COMPATIBLE", txn, { ...good, hardwareCompatible: false }],
    ["HARDWARE_COMPATIBLE", txn, { ...good, hardwareCompatible: null }],
    ["NO_LATCHED_FAULT", txn, { ...good, latchedFault: true }],
    ["NO_LATCHED_FAULT", txn, { ...good, latchedFault: null }],
  ];
  for (const [guard, t, context] of cases) {
    assert.deepEqual(contract.commitBlockers(t, context), [guard], `${guard} ${JSON.stringify(context)}`);
  }
  // Several at once come in the order of the contract.
  const many = contract.commitBlockers({ ...txn, state: "CREATED" }, { ...good, latchedFault: true, expired: true });
  assert.deepEqual(many, ["VALIDATED_AND_PREPARED", "NOT_EXPIRED", "NO_LATCHED_FAULT"]);
});

test("the number of lost events is never negative and a first contact or a reboot needs a snapshot", () => {
  assert.equal(contract.eventsMissed("a", 5, "a", 6), 0);
  assert.equal(contract.eventsMissed("a", 5, "a", 5), 0, "the same sequence again");
  assert.equal(contract.eventsMissed("a", 9, "a", 5), 0, "a client that claims to be ahead");
  assert.equal(contract.eventsMissed("a", 0, "a", 1001), 1000);
  assert.equal(contract.eventsMissed("a", 0, "a", 0), 0);
  assert.equal(contract.eventsMissed(null, 3, "a", 6), null);
  assert.equal(contract.eventsMissed("a", null, "a", 6), null);
  assert.equal(contract.eventsMissed("A", 3, "a", 6), null, "the boot identifier is compared as it is");
});

test("transitions only lead to known states, end where they must and never leave the terminal ones", () => {
  const states = new Set<string>(contract.CONFIG_STATES);
  for (const [from, targets] of Object.entries(contract.CONFIG_TRANSITIONS)) {
    assert.ok(states.has(from));
    for (const to of targets ?? []) assert.ok(states.has(to), `${from} -> ${to}`);
    assert.equal(new Set(targets).size, targets?.length, `${from} lists a target twice`);
  }
  for (const end of ["COMPLETE", "REJECTED", "ABORTED", "EXPIRED", "ROLLBACK_REQUIRED"] as const) {
    for (const to of contract.CONFIG_STATES) assert.equal(contract.canMoveConfig(end, to), false, `${end} -> ${to}`);
  }
  for (const state of contract.CONFIG_STATES) assert.equal(contract.canMoveConfig(state, state), false, `${state} to itself`);
  // After the commit started, the only ways out are the end or the rollback.
  assert.equal(contract.canMoveConfig("COMMITTED", "ABORTED"), false);
  assert.equal(contract.canMoveConfig("COMMITTED", "EXPIRED"), false);
  assert.equal(contract.canMoveConfig("COMMITTED", "REJECTED"), false);
  assert.equal(contract.canMoveConfig("CREATED", "COMMITTED"), false, "no step may be skipped");
  assert.equal(contract.canMoveConfig("VALIDATED", "COMMITTED"), false);
  const transmitter = new Set<string>(contract.TRANSMITTER_STATES);
  for (const [from, targets] of Object.entries(contract.TRANSMITTER_TRANSITIONS)) {
    for (const to of targets) assert.ok(transmitter.has(to), `${from} -> ${to}`);
    assert.ok(!targets.includes(from as contract.TransmitterState), `${from} to itself`);
  }
  // A fault is left only through the recovery, and never straight to transmitting.
  assert.deepEqual(contract.TRANSMITTER_TRANSITIONS.FAULT_MUTED, ["RECOVERY_REQUIRED"]);
  for (const [from, targets] of Object.entries(contract.TRANSMITTER_TRANSITIONS)) {
    if (from !== "READY_MUTED") assert.ok(!targets.includes("TX_ACTIVE"), `${from} reaches TX_ACTIVE`);
  }
});

test("a digest does not depend on the order of the keys and tells types apart", () => {
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.equal(digestOf({}), createHash("sha256").update("[]").digest("hex"));
  assert.notEqual(digestOf({ a: 1 }), digestOf({ a: "1" }));
  assert.notEqual(digestOf({ a: true }), digestOf({ a: 1 }));
  assert.notEqual(digestOf({ a: "b" }), digestOf({ b: "a" }));
  assert.notEqual(digestOf({ a: 1 }), digestOf({ a: 1, b: 1 }));
  assert.notEqual(digestOf({ a: 0 }), digestOf({ a: false }));
  assert.match(digestOf({ z: 1 }), /^[0-9a-f]{64}$/);
  // Upper case sorts before lower case: the same code unit order on every machine.
  assert.equal(digestOf({ b: 1, B: 2, a: 3 }), digestOf({ a: 3, B: 2, b: 1 }));
});

test("before the first reading the simulator reports nothing it could invent", () => {
  const { clock } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  assert.equal(simulator.ageMs(), null);
  assert.equal(simulator.health(), "UNKNOWN");
  assert.equal(simulator.muteConfirmed(), null);
  assert.equal(simulator.disarmed(), null);
  assert.equal(simulator.hardwareCompatible(), null);
  for (const reading of simulator.telemetry()) {
    assert.equal(reading.quality, "UNAVAILABLE");
    assert.equal(reading.value, null);
    assert.equal("timestamp" in reading, false);
    assert.equal("sequence" in reading, false);
    assert.equal("age_ms" in reading, false);
  }
});

test("freshness holds up to the limit, a stale value is kept and marked, and a fault gives no value", () => {
  const { clock, set } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  simulator.sample();
  set(3000);
  assert.equal(simulator.health(), "ONLINE");
  assert.equal(simulator.muteConfirmed(), true);
  const given = (quality: string) => simulator.telemetry().filter((reading) => reading.value !== null).every((reading) => reading.quality === quality);
  assert.ok(given("VALID"));
  set(3001);
  assert.equal(simulator.health(), "UNKNOWN");
  assert.equal(simulator.muteConfirmed(), null);
  assert.equal(simulator.disarmed(), null);
  assert.equal(simulator.hardwareCompatible(), null);
  assert.ok(given("STALE") && simulator.telemetry().every((reading) => reading.age_ms === 3001));
  simulator.faults.add("sensor_fault");
  const faulty = simulator.telemetry();
  const heat = faulty.find((reading) => reading.metric_id === "pa.module_temperature");
  assert.equal(heat?.quality, "SENSOR_FAULT", "a fault outranks staleness");
  assert.equal(heat?.value, null);
  assert.equal(faulty[0]?.quality, "STALE");
  simulator.sample();
  assert.equal(simulator.health(), "DEGRADED");
  assert.equal(simulator.telemetry()[1]?.quality, "VALID");
  simulator.faults.add("critical_fault");
  assert.equal(simulator.health(), "CRITICAL", "critical outranks degraded");
});

test("the age is rounded, never negative, and a lost link does not refresh it", () => {
  const { clock, set } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  set(10);
  simulator.sample();
  set(11.4);
  assert.equal(simulator.ageMs(), 1);
  set(11.5);
  assert.equal(simulator.ageMs(), 2);
  set(5);
  assert.equal(simulator.ageMs(), 0, "a clock that went back does not give a negative age");
  simulator.faults.add("link_lost");
  set(100);
  simulator.sample();
  assert.equal(simulator.ageMs(), 90);
  assert.equal(simulator.readback(), null);
  const reading = simulator.telemetry()[0] as Record<string, unknown>;
  assert.equal(reading.sequence, 1, "no new sequence number while the link is lost");
});

test("a partial commit keeps half of the settings, rounded down, but a restore is whole", () => {
  const { clock } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  simulator.sample();
  simulator.faults.add("partial_commit");
  simulator.apply({});
  assert.deepEqual(simulator.readback(), {});
  simulator.apply({ a: 1 });
  assert.deepEqual(simulator.readback(), {}, "one setting: half rounded down is none");
  simulator.apply({ a: 1, b: 2, c: 3 });
  assert.deepEqual(simulator.readback(), { a: 1 });
  simulator.apply({ a: 1, b: 2, c: 3, d: 4 });
  assert.deepEqual(simulator.readback(), { a: 1, b: 2 });
  simulator.restore({ a: 1, b: 2, c: 3 });
  assert.deepEqual(simulator.readback(), { a: 1, b: 2, c: 3 });
  simulator.faults.add("readback_mismatch");
  assert.deepEqual(simulator.readback(), { a: 1, b: 2, c: 3, sim_unexpected: true });
});

test("a settings object handed to the simulator is copied, not shared", () => {
  const { clock } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  simulator.sample();
  const given = { a: 1 };
  simulator.restore(given);
  given.a = 2;
  const read = simulator.readback() as Record<string, unknown>;
  assert.equal(read.a, 1);
  read.a = 3;
  assert.equal((simulator.readback() as Record<string, unknown>).a, 1);
});

test("hardware compatibility is false, unknown or true by the fault that is set", () => {
  const { clock } = fakeClock();
  const simulator = new Simulator(clock, 3000, 1000);
  simulator.sample();
  assert.equal(simulator.hardwareCompatible(), true);
  simulator.faults.add("incompatible_hardware");
  assert.equal(simulator.hardwareCompatible(), false);
  simulator.faults.add("unknown_hardware");
  assert.equal(simulator.hardwareCompatible(), null, "unknown outranks incompatible");
  simulator.faults.delete("unknown_hardware");
  simulator.faults.delete("incompatible_hardware");
  simulator.faults.add("mute_lost");
  assert.equal(simulator.muteConfirmed(), false);
  simulator.faults.add("armed");
  assert.equal(simulator.disarmed(), false);
});

function newSystem(env: Record<string, string> = {}) {
  const fake = fakeClock();
  const system = new System(loadConfig(env), fake.clock);
  return { system, ...fake };
}

test("the events kept are the last thousand and a client behind them is told to take a snapshot", () => {
  const { system } = newSystem();
  for (let index = 0; index < 1100; index += 1) system.emit("TEST", "INFO");
  assert.equal(system.events.length, 1000);
  const oldest = system.events[0]?.sequence as number;
  const newest = system.events[999]?.sequence as number;
  assert.equal(newest - oldest, 999);
  assert.equal(oldest, 100);
  const behind = system.eventsAfter(system.bootId, oldest - 2);
  assert.equal(behind.snapshot_required, true);
  assert.deepEqual(behind.events, []);
  const edge = system.eventsAfter(system.bootId, oldest - 1);
  assert.equal(edge.snapshot_required, false, "the event just before the oldest is the last one that can be continued from");
  assert.equal(edge.events.length, 1000);
  const last = system.eventsAfter(system.bootId, newest);
  assert.deepEqual(last, { snapshot_required: false, events: [] });
  const one = system.eventsAfter(system.bootId, newest - 1);
  assert.equal(one.events.length, 1);
  assert.equal(one.events[0]?.sequence, newest);
});

test("the events after a point need the same boot and a number, and never repeat the one seen", () => {
  const { system } = newSystem();
  system.emit("A", "INFO");
  system.emit("B", "INFO");
  assert.equal(system.eventsAfter(null, null).snapshot_required, true);
  assert.equal(system.eventsAfter(system.bootId, null).snapshot_required, true);
  assert.equal(system.eventsAfter("another", 0).snapshot_required, true);
  assert.equal(system.eventsAfter(null, 0).snapshot_required, true);
  const first = system.events[0]?.sequence as number;
  const after = system.eventsAfter(system.bootId, first);
  assert.equal(after.snapshot_required, false);
  assert.ok(after.events.every((event) => event.sequence > first));
  assert.equal(system.eventsAfter(system.bootId, first - 1).events.length, system.events.length);
});

test("with no event yet, a client that saw none gets an empty continuation", () => {
  const { system } = newSystem();
  assert.equal(system.events.length, 0);
  assert.deepEqual(system.eventsAfter(system.bootId, -1), { snapshot_required: false, events: [] });
  assert.equal(system.eventsAfter(system.bootId, null).snapshot_required, true);
});

test("the sequence of the events grows by one and keeps the optional fields only when given", () => {
  const { system } = newSystem();
  system.emit("A", "INFO");
  system.emit("B", "WARNING", { x: 1 }, "corr");
  system.emit("C", "ERROR", undefined, "");
  const [a, b, c] = system.events;
  assert.deepEqual([a?.sequence, b?.sequence, c?.sequence], [0, 1, 2]);
  assert.equal("payload" in (a as object), false);
  assert.equal("correlation_id" in (a as object), false);
  assert.deepEqual(b?.payload, { x: 1 });
  assert.equal(b?.correlation_id, "corr");
  assert.equal(c?.correlation_id, "", "an empty correlation is still one that was given");
  assert.equal(new Set(system.events.map((event) => event.event_id)).size, 3);
  assert.equal(a?.boot_id, system.bootId);
});

test("the audit keeps the last thousand entries, in order, and stamps the time of the clock", () => {
  const { system, set } = newSystem();
  for (let index = 0; index < 1005; index += 1) {
    set(index);
    system.record({ actor: "a", role: "viewer", action: `act-${index}`, target: "t", outcome: "ok" });
  }
  assert.equal(system.audit.length, 1000);
  assert.equal(system.audit[0]?.action, "act-5");
  assert.equal(system.audit[999]?.action, "act-1004");
  assert.equal(system.audit[0]?.timestamp_utc, new Date(Date.UTC(2000, 0, 1) + 5).toISOString());
  system.record({ actor: "a", role: "viewer", action: "x", target: "t", outcome: "ok", reason: "because" });
  assert.equal(system.audit.at(-1)?.reason, "because");
});

test("the closed alarms kept as history are limited and the open one is never dropped", () => {
  const { system } = newSystem();
  for (let index = 0; index < 1100; index += 1) {
    system.setFault("sensor_fault", true);
    system.setFault("sensor_fault", false);
  }
  const all = [...system.alarms.values()];
  assert.equal(all.length, 1000);
  assert.ok(all.every((alarm) => !alarm.active));
  system.setFault("sensor_fault", true);
  assert.equal(system.activeAlarm("SIM_SENSOR_FAULT")?.active, true);
  assert.equal([...system.alarms.values()].filter((alarm) => alarm.active).length, 1);
  system.setFault("sensor_fault", true);
  assert.equal([...system.alarms.values()].filter((alarm) => alarm.active).length, 1, "the same fault again raises nothing new");
});

test("raising a code that does not exist, or one already active, does nothing", () => {
  const { system } = newSystem();
  const before = system.events.length;
  system.raise("NO_SUCH_CODE");
  assert.equal(system.alarms.size, 0);
  system.raise("SIM_SENSOR_FAULT");
  system.raise("SIM_SENSOR_FAULT");
  assert.equal(system.alarms.size, 1);
  assert.equal(system.events.length, before + 1);
});

test("the listeners can leave, and a tick tells those that publish telemetry", () => {
  const { system, set } = newSystem();
  let seen = 0;
  let ticks = 0;
  const stop = system.subscribe(() => { seen += 1; });
  const stopTicks = system.onTick(() => { ticks += 1; });
  system.emit("A", "INFO");
  assert.equal(seen, 1);
  stop();
  stop();
  system.emit("B", "INFO");
  assert.equal(seen, 1);
  set(10);
  system.tick();
  assert.equal(ticks, 1);
  stopTicks();
  system.tick();
  assert.equal(ticks, 1);
});

test("a critical fault mutes the transmitter once and a second critical alarm does not repeat it", () => {
  const { system } = newSystem();
  assert.equal(system.transmitter, "STOPPED");
  system.setFault("critical_fault", true);
  assert.equal(system.transmitter, "FAULT_MUTED");
  const muted = system.events.filter((event) => event.event_type === "FAULT_MUTED").length;
  assert.equal(muted, 1);
  system.setFault("critical_fault", true);
  assert.equal(system.events.filter((event) => event.event_type === "FAULT_MUTED").length, 1);
  assert.equal(system.latchedFault(), true);
  const view = system.transmitterView();
  assert.equal(view.transmit, "inhibited");
  assert.equal(view.rf_condition, "FAULT-MUTED");
  assert.ok(view.blockers.includes("NO_LATCHED_FAULT"));
  assert.equal(view.blockers.length, contract.TX_CONDITIONS.length, "nothing the simulator does lets a transmission through");
});
