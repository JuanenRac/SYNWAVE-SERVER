// =============================================================================
// SYNWAVE - tests/api.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Api } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { ROLES } from "../src/contract.ts";
import { API_ERRORS } from "../src/errors.ts";
import { loadSecurity, parseSecurity } from "../src/security.ts";
import { checkSchema } from "../src/schema.ts";
import { build, data, error, resource, securityDocument, TOKENS } from "./helpers.ts";

test("without a security file nobody gets in", () => {
  const { api } = build();
  assert.deepEqual(loadSecurity("").users, []);
  const answer = api.handle({ method: "GET", url: "/api/v1/system", address: "local" });
  assert.equal(answer.status, 401);
  assert.equal(error(answer).code, "UNAUTHENTICATED");
});

test("the security file refuses what it does not understand", () => {
  const good = securityDocument().tokens[0] as Record<string, unknown>;
  for (const wrong of [{}, { tokens: [{ ...good, role: "root" }] }, { tokens: [{ ...good, token_sha256: "plain-text" }] },
    { tokens: [], permissions: { launch: ["viewer"] } }, { tokens: [], permissions: { read: ["nobody"] } }]) {
    assert.throws(() => parseSecurity(wrong), JSON.stringify(wrong));
  }
});

test("the defaults are conservative and refuse to listen in clear text outside this computer", () => {
  const config = loadConfig({});
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.securityFile, "");
  assert.equal(config.simulatorControl, false);
  assert.deepEqual(config.allowedOrigins, []);
  assert.throws(() => loadConfig({ SYNWAVE_HOST: "0.0.0.0" }));
  assert.equal(loadConfig({ SYNWAVE_HOST: "0.0.0.0", SYNWAVE_ALLOW_PLAINTEXT_REMOTE: "1" }).host, "0.0.0.0");
  assert.throws(() => loadConfig({ SYNWAVE_FRESHNESS_MS: "100", SYNWAVE_SAMPLE_PERIOD_MS: "1000" }));
  assert.throws(() => loadConfig({ SYNWAVE_SIMULATOR_CONTROL: "yes" }));
});

test("each role does only what its list allows", () => {
  const allowed: Record<string, string[]> = {
    "alarm.acknowledge": ["operator", "engineer", "service", "administrator"],
    "config.create": ["engineer"],
    "rf.inhibit": ["operator", "engineer", "service", "administrator"],
    "fault.clear": ["service", "administrator"],
    "sim.fault": ["engineer", "service"],
  };
  const routes: Record<string, string> = {
    "alarm.acknowledge": "/api/v1/alarms/none/acknowledge",
    "config.create": "/api/v1/config-transactions",
    "rf.inhibit": "/api/v1/rf/inhibit",
    "fault.clear": "/api/v1/maintenance/clear-fault",
    "sim.fault": "/api/v1/sim/faults",
  };
  const bench = build();
  for (const role of ROLES) {
    assert.equal(bench.get("/api/v1/system", role).status, role === "auditor" ? 403 : 200);
    assert.equal(bench.get("/api/v1/audit/events", role).status, ["administrator", "auditor"].includes(role) ? 200 : 403);
    for (const [action, url] of Object.entries(routes)) {
      const answer = bench.post(url, role, bench.command(role, action, "none"));
      assert.equal(answer.status !== 403, (allowed[action] as string[]).includes(role), `${role} ${action}`);
    }
  }
});

test("the caller learns its user, role and permissions, and nothing about its token", () => {
  const bench = build();
  const expected: Record<string, string[]> = {
    viewer: ["read"],
    operator: ["read", "acknowledge", "inhibit", "programme", "arm", "transmit"],
    engineer: ["read", "acknowledge", "configure", "inhibit", "simulate", "programme"],
    service: ["read", "acknowledge", "inhibit", "clear_fault", "simulate"],
    administrator: ["read", "acknowledge", "inhibit", "clear_fault", "audit", "programme", "administer", "level_ceiling"],
    auditor: ["audit"],
  };
  for (const role of ROLES) {
    const answer = bench.get("/api/v1/me", role);
    assert.equal(answer.status, 200);
    assert.deepEqual(data(answer), { actor: `${role}-1`, role, permissions: expected[role] });
    assert.ok(!JSON.stringify(answer.body).includes(TOKENS[role]));
  }
  assert.equal(bench.api.handle({ method: "GET", url: "/api/v1/me", address: "local" }).status, 401);
  assert.equal(bench.api.handle({ method: "GET", url: "/api/v1/me", authorization: "Bearer wrong", address: "local" }).status, 401);
});

test("the permissions told to a caller are those of the security file", () => {
  const security = parseSecurity({ ...securityDocument(), permissions: { inhibit: ["viewer"], acknowledge: [] } });
  const api = new Api(build().system, security);
  const me = (role: "viewer" | "operator") =>
    data(api.handle({ method: "GET", url: "/api/v1/me", authorization: `Bearer ${TOKENS[role]}`, address: "local" })).permissions;
  assert.deepEqual(me("viewer"), ["read", "inhibit"]);
  assert.deepEqual(me("operator"), ["read", "programme", "arm", "transmit"]);
});

test("a command names the user that sends it and the route it goes to", () => {
  const bench = build();
  const other = bench.post("/api/v1/rf/inhibit", "operator", bench.command("engineer", "rf.inhibit", "rf"));
  assert.equal(other.status, 403);
  const action = bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "config.commit", "rf"));
  assert.equal(error(action).code, "INVALID_SCHEMA");
  assert.equal(error(bench.post("/api/v1/rf/inhibit", "operator", undefined)).code, "INVALID_SCHEMA");
  assert.equal(bench.get("/api/v1/nothing").status, 404);
});

test("repeating a command gives the same answer and does nothing again", () => {
  const bench = build();
  const order = bench.command("engineer", "config.create", "config", { txn_id: "t-1", base_generation: 0, settings: { alpha: 1 } });
  const first = bench.post("/api/v1/config-transactions", "engineer", order);
  assert.equal(first.status, 201);
  assert.equal(data(first).command.outcome, "ACCEPTED");
  assert.deepEqual(checkSchema(data(first).command, "command-result"), []);
  const events = bench.system.events.length;
  assert.deepEqual(bench.post("/api/v1/config-transactions", "engineer", order), first);
  assert.equal(bench.system.events.length, events);
  const changed = bench.post("/api/v1/config-transactions", "engineer", { ...order, parameters: { txn_id: "t-2", base_generation: 0, settings: { alpha: 1 } } });
  assert.equal(error(changed).code, "ID_CONFLICT");
  assert.equal(data(changed).command.outcome, "CONFLICT");
  const operation = bench.get(`/api/v1/operations/${data(first).command.operation_id}`);
  assert.equal(data(operation).http_status, 201);
});

test("an old command is refused and cannot be replayed once forgotten; a mute is never held back by its age", () => {
  const bench = build();
  const create = bench.command("engineer", "config.create", "config", { txn_id: "t-1", base_generation: 0, settings: { alpha: 1 } });
  bench.post("/api/v1/config-transactions", "engineer", create);
  const mute = bench.command("operator", "rf.inhibit", "rf");
  bench.advance(10 * 60_000);
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  assert.equal(error(bench.post("/api/v1/config-transactions", "engineer", create)).code, "STALE_COMMAND");
  assert.equal(bench.post("/api/v1/rf/inhibit", "operator", mute).status, 202);
});

test("a transaction completes only after a matching readback and never arms", () => {
  const bench = build();
  assert.equal(resource(bench.prepared("t-1")).state, "PREPARED");
  const done = bench.step("t-1", "commit");
  assert.equal(resource(done).state, "COMPLETE");
  assert.deepEqual(checkSchema(Object.fromEntries(Object.entries(resource(done)).filter(([key]) => key !== "report")), "config-transaction"), []);
  assert.equal(bench.system.generation, 1);
  assert.deepEqual(data(bench.get("/api/v1/configs")).settings, { alpha: 1, beta: "two" });
  const transmitter = data(bench.get("/api/v1/transmitter"));
  assert.equal(transmitter.state, "STOPPED");
  assert.equal(transmitter.transmit, "inhibited");
  assert.ok(transmitter.blockers.includes("INTERLOCK_OK"));
  assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
});

test("no route leads to transmission", () => {
  const bench = build();
  for (const url of ["/api/v1/tx/enable", "/api/v1/tx/arm-request", "/api/v1/transmitter/activate"]) {
    assert.equal(bench.post(url, "engineer", bench.command("engineer", "tx", "tx")).status, 404);
  }
});

test("a transaction repeated, stale or changed", () => {
  const bench = build();
  bench.create("t-1");
  assert.equal(resource(bench.create("t-1")).state, "CREATED");
  assert.equal(error(bench.create("t-1", { alpha: 2 })).code, "ID_CONFLICT");
  assert.equal(error(bench.create("t-2", { alpha: 2 }, 7)).code, "STALE_REVISION");
  assert.equal(error(bench.create("t-3", { nested: { a: 1 } })).code, "INVALID_SCHEMA");
  assert.equal(error(bench.create("t-4", {})).code, "INVALID_SCHEMA");
  assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
  assert.equal(resource(bench.step("t-1", "abort")).state, "ABORTED");
  assert.equal(error(bench.step("t-1", "stage")).code, "INVALID_STATE");
});

test("a rule that cannot be evaluated leaves the transaction staged; a blocking one rejects it", () => {
  const bench = build();
  bench.create("t-1");
  bench.step("t-1", "stage");
  bench.fault("unknown_hardware");
  const unknown = bench.step("t-1", "validate");
  assert.equal(error(unknown).code, "INCOMPATIBLE_HARDWARE");
  assert.equal(error(unknown).details.state, "STAGED");
  bench.fault("unknown_hardware", false);
  bench.fault("incompatible_hardware");
  assert.equal(error(bench.step("t-1", "validate")).details.state, "REJECTED");
});

test("every commit guard read from the subsystem blocks", () => {
  for (const [fault, guard] of [["mute_lost", "MUTE_CONFIRMED"], ["armed", "DISARMED"], ["incompatible_hardware", "HARDWARE_COMPATIBLE"],
    ["critical_fault", "NO_LATCHED_FAULT"]] as const) {
    const bench = build();
    bench.prepared("t-1");
    bench.fault(fault);
    const answer = bench.step("t-1", "commit");
    assert.equal(answer.status, 423, fault);
    assert.ok(error(answer).details.blockers.includes(guard), fault);
    assert.equal(bench.system.generation, 0);
  }
});

test("a transaction expires", () => {
  const bench = build();
  bench.prepared("t-1");
  bench.advance(60_000);
  assert.equal(data(bench.get("/api/v1/config-transactions/t-1")).state, "EXPIRED");
  assert.equal(error(bench.step("t-1", "commit")).code, "INVALID_STATE");
});

test("a partial commit or a different readback needs a rollback and blocks until an authorised person clears it", () => {
  for (const fault of ["partial_commit", "readback_mismatch"] as const) {
    const bench = build();
    bench.prepared("t-1");
    bench.fault(fault);
    assert.equal(resource(bench.step("t-1", "commit")).state, "ROLLBACK_REQUIRED", fault);
    assert.equal(bench.system.generation, 0);
    bench.fault(fault, false);
    bench.prepared("t-2");
    assert.ok(error(bench.step("t-2", "commit")).details.blockers.includes("NO_LATCHED_FAULT"));
    const alarm = bench.system.activeAlarm("CONFIG_ROLLBACK_REQUIRED");
    assert.ok(alarm);
    const cleared = bench.post("/api/v1/maintenance/clear-fault", "service",
      bench.command("service", "fault.clear", alarm.alarm_id, { alarm_id: alarm.alarm_id }));
    assert.equal(resource(cleared).active, false);
    assert.equal(resource(bench.step("t-2", "commit")).state, "COMPLETE");
  }
});

test("a critical fault mutes, acknowledging does not clear it, and recovery ends stopped", () => {
  const bench = build();
  bench.fault("critical_fault");
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "FAULT_MUTED");
  assert.equal(data(bench.get("/api/v1/transmitter")).rf_condition, "FAULT-MUTED");
  const [alarm] = data(bench.get("/api/v1/alarms")).alarms as { alarm_id: string }[];
  assert.ok(alarm);
  assert.deepEqual(checkSchema(alarm, "alarm"), []);
  const acknowledged = bench.post(`/api/v1/alarms/${alarm.alarm_id}/acknowledge`, "operator",
    bench.command("operator", "alarm.acknowledge", alarm.alarm_id));
  assert.equal(resource(acknowledged).active, true);
  assert.equal(resource(acknowledged).acknowledged_by, "operator-1");
  const clear = () => bench.post("/api/v1/maintenance/clear-fault", "service",
    bench.command("service", "fault.clear", alarm.alarm_id, { alarm_id: alarm.alarm_id }));
  assert.equal(error(clear()).code, "INTERLOCK_OPEN");
  bench.fault("critical_fault", false);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "FAULT_MUTED");
  assert.equal(resource(clear()).active, false);
  assert.equal(data(bench.get("/api/v1/transmitter")).state, "STOPPED");
});

test("a lost link makes readings stale, the state unknown and drops what was not committed", () => {
  const bench = build();
  bench.prepared("t-1");
  bench.fault("link_lost");
  bench.advance(5000);
  assert.equal(data(bench.get("/api/v1/system")).health, "UNKNOWN");
  assert.equal(data(bench.get("/api/v1/transmitter")).rf_condition, "UNKNOWN");
  for (const reading of data(bench.get("/api/v1/telemetry")).readings) {
    // A figure that there never was stays unavailable; every other one is kept and marked old.
    assert.equal(reading.quality, reading.value === null ? "UNAVAILABLE" : "STALE");
    assert.deepEqual(checkSchema(reading, "telemetry"), []);
  }
  assert.equal(data(bench.get("/api/v1/config-transactions/t-1")).state, "ABORTED");
  assert.ok(bench.system.activeAlarm("TELEMETRY_STALE"));
  bench.fault("link_lost", false);
  assert.equal(bench.system.activeAlarm("TELEMETRY_STALE"), undefined);
});

test("a faulty sensor gives no value", () => {
  const bench = build();
  bench.fault("sensor_fault");
  const reading = data(bench.get("/api/v1/telemetry")).readings
    .find((item: Record<string, unknown>) => item.metric_id === "pa.module_temperature");
  assert.equal(reading.quality, "SENSOR_FAULT");
  assert.equal(reading.value, null);
  assert.deepEqual(checkSchema(reading, "telemetry"), []);
});

test("events follow a sequence, and a gap or another boot asks for a snapshot", () => {
  const bench = build();
  bench.create("t-1");
  bench.step("t-1", "stage");
  const boot = bench.system.bootId;
  for (const event of bench.system.events) assert.deepEqual(checkSchema(event, "event"), []);
  const after = data(bench.get(`/api/v1/events?boot_id=${boot}&sequence=0`));
  assert.equal(after.snapshot_required, false);
  assert.deepEqual(after.events.map((event: { sequence: number }) => event.sequence), [1, 2], "sequence 0 gives every event of the boot");
  assert.equal(data(bench.get("/api/v1/events")).snapshot_required, true);
  assert.equal(data(bench.get("/api/v1/events?boot_id=other&sequence=0")).snapshot_required, true);
  for (let index = 0; index < 1100; index += 1) bench.system.inhibit();
  assert.equal(data(bench.get(`/api/v1/events?boot_id=${boot}&sequence=0`)).snapshot_required, true);
});

test("the audit keeps who did what, refusals included", () => {
  const bench = build();
  bench.post("/api/v1/rf/inhibit", "viewer", bench.command("viewer", "rf.inhibit", "rf"));
  bench.create("t-1");
  const entries = data(bench.get("/api/v1/audit/events", "auditor")).entries as { actor: string; outcome: string }[];
  assert.deepEqual(entries.map((entry) => [entry.actor, entry.outcome]), [["viewer-1", "PERMISSION_DENIED"], ["engineer-1", "ACCEPTED"]]);
  assert.ok(!JSON.stringify(entries).includes(TOKENS.engineer));
});

test("repeated wrong tokens hold an address back, except to ask for a mute with a good one", () => {
  const bench = build({ SYNWAVE_AUTH_FAILURES_PER_MINUTE: "2" });
  const wrong = () => bench.api.handle({ method: "GET", url: "/api/v1/system", authorization: "Bearer wrong", address: "a" });
  wrong();
  wrong();
  assert.equal(wrong().status, 429);
  assert.equal(bench.post("/api/v1/config-transactions", "engineer", {}, "a").status, 429);
  assert.equal(bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"), "a").status, 202);
  bench.advance(60_000);
  assert.equal(bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"), "a").status, 202);
  assert.equal(wrong().status, 401);
});

test("simulator control does not exist unless it is switched on", () => {
  const bench = build({ SYNWAVE_SIMULATOR_CONTROL: "0" });
  assert.equal(bench.fault("critical_fault").status, 404);
});

test("docs/API.md names every route, error code and topic", async () => {
  const bench = build();
  const document = readFileSync(new URL("../docs/API.md", import.meta.url), "utf8");
  const routes = (bench.api as unknown as { routes(): { method: string; path: string }[] }).routes();
  for (const { method, path } of routes) {
    assert.ok(document.includes(`${method} ${path.replaceAll(":id", "{id}")}`), `${method} ${path}`);
  }
  for (const code of Object.keys(API_ERRORS)) assert.ok(document.includes(`\`${code}\``), code);
  for (const name of ["status", "events", "alarms", "telemetry"]) assert.ok(document.includes(`synwave/server/${name}`), name);
});
