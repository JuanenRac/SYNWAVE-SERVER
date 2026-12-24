// =============================================================================
// SYNWAVE - tests/supervisor-link.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link with the supervisor: the mute reaches it, and without it nothing reads as muted. A stand-in answers on a local
// socket. With SYNWAVE_SUPERVISOR_SIM and SYNWAVE_SUPERVISOR_LIMITS set, the same is done against synwave-supervisor-sim.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import { parseState } from "../src/subsystem.ts";
import { build, data, error, removeFolder } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const socketPath = () => {
  const dir = mkdtempSync(join(tmpdir(), "syn-"));
  return { dir, path: process.platform === "win32" ? `\\\\.\\pipe\\${dir.replaceAll(/[\\:]/g, "-")}` : join(dir, "s.sock") };
};

/** A supervisor that is on air until it is told to mute. */
class Stand {
  orders: string[] = [];
  onAir = true;
  obeys = true;
  fault = "";
  service: Record<string, unknown> = {};
  /** The ceiling it holds; undefined: it is a supervisor that says nothing of it. */
  ceiling: number | null | undefined = undefined;
  ceilingAnswer: "take" | "refuse" | "silent" = "take";
  requests: Record<string, unknown>[] = [];
  private server: Server | null = null;

  async listen(path: string) {
    this.server = createServer((client) => {
      client.once("data", (chunk) => {
        const request = JSON.parse(chunk.toString()) as { action?: string; type?: string; level_dbm?: number };
        this.orders.push(request.action ?? request.type ?? "?");
        if (request.action === "ceiling") {
          this.requests.push(request);
          if (this.ceilingAnswer === "silent") return void client.destroy();
          if (this.ceilingAnswer === "refuse") return void client.end('{"v":1,"status":"rejected","reason":"state FAULT_LATCHED"}\n');
          this.ceiling = request.level_dbm!;
          return void client.end('{"v":1,"status":"completed","reason":"ceiling stored"}\n');
        }
        if (request.action === "mute" && this.obeys) this.onAir = false;
        client.end(request.action === "mute" ? '{"v":1,"status":"completed","reason":"RF reads muted"}\n' : this.line());
      });
      client.on("error", () => {});
    });
    await new Promise<void>((resolve) => this.server!.listen(path, resolve));
  }

  line() {
    return `${JSON.stringify({
      v: 1, status: "completed", state: this.fault !== "" ? "FAULT_LATCHED" : this.onAir ? "TX_ACTIVE" : "DISARMED_READY",
      rf_requested: this.onAir, fault: this.fault, command_mute: !this.onAir, rf_permit: this.onAir, rf_silent: !this.onAir, simulated: true,
      level_ceiling_dbm: this.ceiling, ...this.service,
    })}\n`;
  }

  async close() {
    await new Promise<void>((resolve) => (this.server === null ? resolve() : this.server.close(() => resolve())));
    this.server = null;
  }
}

const connect = (path: string) => build({ SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_MUTE_CONFIRM_MS: "3000" });
const step = async (bench: Bench, ms = 1000) => {
  bench.advance(ms);
  await bench.system.supervisor!.settled();
};
const view = (bench: Bench) => data(bench.get("/api/v1/transmitter"));
const mute = (bench: Bench) => bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
const lost = (bench: Bench) => bench.system.activeAlarm("SUPERVISOR_HEARTBEAT_LOST");

test("the backend is the simulator unless the supervisor is named with its socket", () => {
  assert.equal(loadConfig({}).backend, "simulator");
  assert.equal(build().system.supervisor, null);
  assert.throws(() => loadConfig({ SYNWAVE_BACKEND: "supervisor" }), /SYNWAVE_SUPERVISOR_SOCKET/);
  assert.throws(() => loadConfig({ SYNWAVE_BACKEND: "real" }), /SYNWAVE_BACKEND/);
});

test("a state answer that is not whole is not a reading", () => {
  assert.equal(parseState("not json"), null);
  assert.equal(parseState("null"), null);
  assert.equal(parseState('{"v":1,"status":"rejected","reason":"x"}'), null);
  assert.equal(parseState('{"v":1,"status":"completed","state":"ON","rf_requested":false,"fault":""}'), null);
  const short = parseState('{"v":1,"status":"completed","state":"DISARMED_READY","rf_requested":false,"fault":""}');
  assert.deepEqual([short?.command_mute, short?.rf_permit, short?.rf_silent], [null, null, null]);
});

test("a request to mute reaches the supervisor and only its readings confirm it", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  await stand.listen(path);
  try {
    const bench = connect(path);
    await step(bench);
    assert.equal(view(bench).canonical_state, "TX_ACTIVE");
    assert.equal(view(bench).mute_feedback.rf_silent, false);
    assert.equal(mute(bench).status, 202);
    await bench.system.supervisor!.settled();
    assert.ok(stand.orders.includes("mute"));
    assert.equal(view(bench).mute_request.status, "CONFIRMED");
    assert.equal(view(bench).canonical_state, "DISARMED_READY");
    assert.equal(view(bench).rf_condition, "MUTED");
    assert.equal(lost(bench), undefined);
  } finally {
    await stand.close();
    removeFolder(dir);
  }
});

test("a supervisor that stays on air is a mismatch, and its latched fault shows", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  stand.obeys = false;
  await stand.listen(path);
  try {
    const bench = connect(path);
    await step(bench);
    mute(bench);
    await bench.system.supervisor!.settled();
    for (let i = 0; i < 4; i++) await step(bench);
    assert.equal(view(bench).mute_request.status, "UNCONFIRMED");
    assert.ok(bench.system.activeAlarm("RF_MUTE_FEEDBACK_MISMATCH"));
    assert.ok(stand.orders.filter((order) => order === "mute").length > 1, "the mute is sent again while unconfirmed");
    stand.fault = "INTERLOCK_OK";
    await step(bench);
    assert.ok(view(bench).blockers.includes("NO_LATCHED_FAULT"));
  } finally {
    await stand.close();
    removeFolder(dir);
  }
});

test("without the link the fault is visible, nothing reads muted and the pending mute arrives when it returns", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  const bench = connect(path);
  try {
    await step(bench);
    assert.equal(lost(bench), undefined, "there is time to answer");
    for (let i = 0; i < 4; i++) await step(bench);
    assert.equal(lost(bench)?.severity, "CRITICAL");
    assert.equal(view(bench).state, "FAULT_MUTED");
    assert.equal(view(bench).rf_condition, "UNKNOWN");
    mute(bench);
    for (let i = 0; i < 4; i++) await step(bench);
    assert.equal(view(bench).mute_request.status, "UNCONFIRMED");
    assert.ok(bench.system.activeAlarm("RF_MUTE_UNCONFIRMED"));
    await stand.listen(path);
    await step(bench);
    await step(bench);
    assert.ok(!stand.onAir);
    assert.equal(view(bench).mute_request.status, "CONFIRMED");
    assert.equal(lost(bench), undefined);
    assert.ok(bench.system.activeAlarm("RF_MUTE_UNCONFIRMED"), "the alarm of the mute stays for a person to close");
    assert.equal(view(bench).state, "FAULT_MUTED");
  } finally {
    await stand.close();
    removeFolder(dir);
  }
});

test("a link that was lost and nothing else leaves the unit stopped when it returns", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  const bench = connect(path);
  try {
    for (let i = 0; i < 5; i++) await step(bench);
    assert.equal(view(bench).state, "FAULT_MUTED");
    await stand.listen(path);
    await step(bench);
    await step(bench);
    assert.equal(lost(bench), undefined);
    assert.equal(view(bench).state, "STOPPED");
  } finally {
    await stand.close();
    removeFolder(dir);
  }
});

const sim = process.env.SYNWAVE_SUPERVISOR_SIM ?? "";

test("end to end with the simulated supervisor of SYNWAVE-CONTROL", { skip: sim === "" }, async () => {
  const { dir, path } = socketPath();
  const child = spawn(sim, [process.env.SYNWAVE_SUPERVISOR_LIMITS ?? "", path, dir], { stdio: ["pipe", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const until = async (what: () => boolean) => {
    for (let i = 0; i < 200 && !what(); i++) await sleep(25);
    assert.ok(what(), output);
  };
  try {
    await until(() => existsSync(path));
    child.stdin.write("ceiling 0 raise\narm\nactivate\n");
    await until(() => output.includes("state=TX_ACTIVE"));
    const bench = connect(path);
    await step(bench);
    assert.equal(view(bench).canonical_state, "TX_ACTIVE");
    mute(bench);
    await bench.system.supervisor!.settled();
    assert.equal(view(bench).mute_request.status, "CONFIRMED");
    assert.equal(view(bench).canonical_state, "DISARMED_READY");
    child.stdin.write("quit\n");
    await until(() => child.exitCode !== null);
    for (let i = 0; i < 5; i++) await step(bench);
    assert.equal(lost(bench)?.severity, "CRITICAL");
    assert.equal(view(bench).rf_condition, "UNKNOWN");
  } finally {
    child.kill();
    removeFolder(dir);
  }
});

const readingsOf = (bench: Bench, metric: string) =>
  (data(bench.get("/api/v1/telemetry")).readings as Record<string, unknown>[]).filter((item) => item.metric_id === metric);
const shed = (bench: Bench) => readingsOf(bench, "supply.load_shed")[0]!;
const hours = (bench: Bench) => readingsOf(bench, "fans.running_hours").map((item) => [item.instance, item.value, item.quality]);

test("the loads and fan hours of the supervisor are its readings and notices, and unknown is never zero", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  await stand.listen(path);
  const bench = connect(path);
  try {
    // A supervisor that says none of it: unknown, not the pretend figures.
    await step(bench);
    assert.deepEqual([shed(bench).value, shed(bench).quality], [null, "UNAVAILABLE"]);
    assert.deepEqual(hours(bench), [["1", null, "UNAVAILABLE"], ["2", null, "UNAVAILABLE"]]);

    stand.service = {
      load_shed: "USB_SERVICE", service_usb: false, front_leds: true, fan_hours: [12, null, 0, 3], fan_test: "passed",
      fans_saved: false, alarms: "PWR_LOAD_SHED FAN_CHANGE_DUE",
    };
    await step(bench);
    await step(bench);
    assert.deepEqual([shed(bench).value, shed(bench).quality, shed(bench).origin, shed(bench).source_id], [1, "VALID", "SIMULATED", "supervisor"]);
    assert.deepEqual(hours(bench), [["1", 12, "VALID"], ["2", null, "UNAVAILABLE"], ["3", 0, "VALID"], ["4", 3, "VALID"]]);
    assert.deepEqual(data(bench.get("/api/v1/telemetry")).supervisor, {
      origin: "SIMULATED", service_usb: false, front_leds: true, fan_test: "passed", fans_saved: false,
      alarms: ["PWR_LOAD_SHED", "FAN_CHANGE_DUE"],
    });
    for (const code of ["PWR_LOAD_SHED", "FAN_CHANGE_DUE"]) assert.equal(bench.system.activeAlarm(code)?.severity, "WARNING");

    // Without the link nothing is known and nothing is closed.
    await stand.close();
    for (let i = 0; i < 6; i += 1) await step(bench);
    assert.deepEqual([shed(bench).value, shed(bench).quality], [null, "UNAVAILABLE"]);
    assert.deepEqual(hours(bench).map(([, value]) => value), [null, null, null, null]);
    assert.equal((data(bench.get("/api/v1/telemetry")).supervisor as Record<string, unknown>).service_usb, null);
    assert.ok(bench.system.activeAlarm("PWR_LOAD_SHED"));

    stand.service = { load_shed: "NONE", fan_hours: [13, 1, 1, 4], alarms: "" };
    await stand.listen(path);
    await step(bench);
    await step(bench);
    assert.equal(shed(bench).value, 0);
    assert.equal(bench.system.activeAlarm("PWR_LOAD_SHED"), undefined);
    assert.equal(bench.system.activeAlarm("FAN_CHANGE_DUE"), undefined);
  } finally {
    await bench.system.supervisor!.settled();
    await stand.close();
    removeFolder(dir);
  }
});

test("end to end: the simulated supervisor keeps the ceiling sent to it", { skip: sim === "" }, async () => {
  const { dir, path } = socketPath();
  const child = spawn(sim, [process.env.SYNWAVE_SUPERVISOR_LIMITS ?? "", path, dir, "--socket-arm"], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    for (let i = 0; i < 200 && !existsSync(path); i++) await sleep(25);
    const bench = connect(path);
    await step(bench);
    assert.equal(ceilingOf(bench).level_dbm, null);
    setCeiling(bench, "administrator", 7.5, true);
    await bench.system.supervisor!.settled();
    assert.equal(ceilingOf(bench).level_dbm, 7.5);
    setCeiling(bench, "administrator", -2);
    await bench.system.supervisor!.settled();
    assert.equal(ceilingOf(bench).level_dbm, -2);
    assert.deepEqual(ceilingAudit(bench), ["ACCEPTED", "ACCEPTED"]);
  } finally {
    child.kill();
    removeFolder(dir);
  }
});

test("without the supervisor the telemetry has no member of it", () => {
  assert.equal(data(build().get("/api/v1/telemetry")).supervisor, undefined);
});

const URL_CEILING = "/api/v1/transmitter/level-ceiling";
const setCeiling = (bench: Bench, role: "operator" | "administrator", level: number, confirm?: boolean) =>
  bench.post(URL_CEILING, role, bench.command(role, "ceiling.set", "transmitter", { level_dbm: level, ...(confirm === undefined ? {} : { confirm }) }));
const ceilingOf = (bench: Bench) => data(bench.get(URL_CEILING));
const ceilingAudit = (bench: Bench) => bench.system.audit.filter((entry) => entry.action === "ceiling.value").map((entry) => entry.outcome);

test("the ceiling goes to the supervisor and only what it holds is the ceiling", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  stand.onAir = false;
  stand.ceiling = null;
  await stand.listen(path);
  const bench = connect(path);
  try {
    await step(bench);
    assert.equal(ceilingOf(bench).level_dbm, null);
    assert.equal(error(setCeiling(bench, "operator", 5, true)).code, "PERMISSION_DENIED");
    assert.equal(error(setCeiling(bench, "administrator", 5)).details.reason, "confirmation_required");
    assert.equal(stand.requests.length, 0, "nothing refused here is sent");

    assert.equal(setCeiling(bench, "administrator", 5, true).status, 200);
    await bench.system.supervisor!.settled();
    assert.deepEqual(stand.requests, [{ v: 1, action: "ceiling", level_dbm: 5, raise: true }]);
    assert.deepEqual([ceilingOf(bench).level_dbm, ceilingOf(bench).set_by], [5, "administrator-1"]);
    assert.equal(readingsOf(bench, "frequency.level_ceiling")[0]!.value, 5);

    // Lowering needs the same permission, and carries no permission to go up.
    assert.equal(error(setCeiling(bench, "operator", -3.2)).code, "PERMISSION_DENIED");
    setCeiling(bench, "administrator", -3.2);
    await bench.system.supervisor!.settled();
    assert.deepEqual(stand.requests.at(-1), { v: 1, action: "ceiling", level_dbm: -3.2 });
    assert.equal(ceilingOf(bench).level_dbm, -3.2);

    // Changed at the supervisor itself: that is the ceiling, and it was not set from here.
    stand.ceiling = -10;
    await step(bench);
    assert.deepEqual([ceilingOf(bench).level_dbm, ceilingOf(bench).set_by], [-10, null]);
    assert.equal(error(setCeiling(bench, "administrator", -5)).details.reason, "confirmation_required");

    for (const answer of ["refuse", "silent"] as const) {
      stand.ceilingAnswer = answer;
      setCeiling(bench, "administrator", 20, true);
      await bench.system.supervisor!.settled();
      assert.equal(ceilingOf(bench).level_dbm, -10, answer);
    }
    assert.deepEqual(ceilingAudit(bench), ["ACCEPTED", "ACCEPTED", "REFUSED", "UNCONFIRMED"]);
    const sent = stand.requests.length;
    for (let i = 0; i < 3; i += 1) await step(bench);
    assert.equal(stand.requests.length, sent, "it is never sent again by itself");

    // Without the link nothing is known.
    await stand.close();
    for (let i = 0; i < 6; i += 1) await step(bench);
    assert.equal(ceilingOf(bench).level_dbm, null);
    assert.equal(readingsOf(bench, "frequency.level_ceiling")[0]!.quality, "UNAVAILABLE");
    assert.equal(error(setCeiling(bench, "administrator", 0, true)).code, "BUSY");
  } finally {
    await bench.system.supervisor!.settled();
    await stand.close();
    removeFolder(dir);
  }
});

test("a supervisor that says nothing of a ceiling is not told one", async () => {
  const { dir, path } = socketPath();
  const stand = new Stand();
  stand.onAir = false;
  await stand.listen(path);
  const bench = connect(path);
  try {
    await step(bench);
    assert.equal(error(setCeiling(bench, "administrator", 0, true)).code, "UNSUPPORTED_CAPABILITY");
    assert.equal(stand.requests.length, 0);
  } finally {
    await bench.system.supervisor!.settled();
    await stand.close();
    removeFolder(dir);
  }
});
