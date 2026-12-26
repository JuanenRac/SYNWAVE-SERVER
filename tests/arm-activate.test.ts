// =============================================================================
// SYNWAVE - tests/arm-activate.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Arm, activate and stop, asked, confirmed or not confirmed. A stand-in answers on a local socket; with
// SYNWAVE_SUPERVISOR_SIM and SYNWAVE_SUPERVISOR_LIMITS set, the same goes end to end against synwave-supervisor-sim.
// Everything is simulated: nothing is transmitted.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import { build, data, error, resource, removeFolder } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const socketPath = () => {
  const dir = mkdtempSync(join(tmpdir(), "syn-"));
  return { dir, path: process.platform === "win32" ? `\\\\.\\pipe\\${dir.replaceAll(/[\\:]/g, "-")}` : join(dir, "s.sock") };
};

/** A supervisor that starts disarmed and keeps every order it gets. */
class Stand {
  orders: string[] = [];
  state = "DISARMED_READY";
  simulated = true;
  blockers = "";
  ceiling: number | null = 0;
  /** How it takes arm and activate: as asked, refusing, without answering, or answering and doing nothing. */
  mode: "obey" | "refuse" | "silent" | "idle" = "obey";
  private armId = 0;
  private server: Server | null = null;

  async listen(path: string) {
    this.server = createServer((client) => {
      client.on("error", () => {});
      client.once("data", (chunk) => {
        const request = JSON.parse(chunk.toString()) as { action?: string; type?: string; arm_id?: number };
        const order = request.action ?? "state";
        if (order !== "state") this.orders.push(order);
        if (order === "state") return void client.end(this.line());
        if (order === "mute") {
          this.state = "DISARMED_READY";
          return void client.end('{"v":1,"status":"completed","reason":"RF reads muted"}\n');
        }
        if (this.mode === "silent") return void client.destroy();
        if (this.mode === "refuse") return void client.end('{"v":1,"status":"rejected","reason":"state DISARMED_READY CLOCKS_VALID"}\n');
        if (order === "arm") {
          if (this.mode === "obey") this.state = "ARMED_MUTED";
          return void client.end(`{"v":1,"status":"completed","reason":"armed","arm_id":${++this.armId},"expires_in_ms":45000}\n`);
        }
        assert.equal(request.arm_id, this.armId);
        if (this.mode === "obey") this.state = "TX_ACTIVE";
        client.end('{"v":1,"status":"completed","reason":"on air"}\n');
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(path, resolve));
  }

  line() {
    const onAir = this.state === "TX_ACTIVE";
    return `${JSON.stringify({
      v: 1, status: "completed", state: this.state, rf_requested: onAir || this.state === "ARMED_MUTED", fault: "",
      command_mute: !onAir, rf_permit: onAir || this.state === "ARMED_MUTED", rf_silent: !onAir, blockers: this.blockers, simulated: this.simulated,
      level_ceiling_dbm: this.ceiling,
    })}\n`;
  }

  async close() {
    await new Promise<void>((resolve) => (this.server === null ? resolve() : this.server.close(() => resolve())));
    this.server = null;
  }
}

const connect = (path: string, arm = "1") => build({
  SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_ARM_ENABLED: arm, SYNWAVE_MUTE_CONFIRM_MS: "3000",
});
const settle = (bench: Bench) => bench.system.supervisor!.settled();
const step = async (bench: Bench, ms = 1000) => {
  bench.advance(ms);
  await settle(bench);
};
const view = (bench: Bench) => data(bench.get("/api/v1/transmitter"));
const armRequest = (bench: Bench, parameters: Record<string, unknown> = {}) =>
  bench.post("/api/v1/transmitter/arm-request", "operator", bench.command("operator", "transmitter.arm", "transmitter",
    { config_generation: bench.system.generation, boot_id: bench.system.bootId, destination: "LOAD", ...parameters }));
const activate = (bench: Bench, parameters: Record<string, unknown>, id?: string) =>
  bench.post("/api/v1/transmitter/activate-request", "operator",
    bench.command("operator", "transmitter.activate", "transmitter", parameters, id));
const stop = (bench: Bench) =>
  bench.post("/api/v1/transmitter/stop", "operator", bench.command("operator", "transmitter.stop", "transmitter"));
const confirmed = (bench: Bench) => {
  const { arm } = view(bench);
  return { arm_id: arm.arm_id, summary_digest: arm.summary_digest };
};

async function bench_(run: (bench: Bench, stand: Stand, path: string) => Promise<void>, arm = "1") {
  const { dir, path } = socketPath();
  const stand = new Stand();
  await stand.listen(path);
  try {
    const bench = connect(path, arm);
    await step(bench);
    await run(bench, stand, path);
  } finally {
    await stand.close();
    removeFolder(dir);
  }
}

test("arming is off unless switched on, and it needs the supervisor", async () => {
  assert.equal(loadConfig({}).armEnabled, false);
  assert.throws(() => loadConfig({ SYNWAVE_ARM_ENABLED: "1" }), /SYNWAVE_BACKEND=supervisor/);
  const plain = build();
  assert.equal(data(plain.get("/api/v1/capabilities")).arm, false);
  assert.equal(error(armRequest(plain)).code, "UNSUPPORTED_CAPABILITY");
  assert.equal(stop(plain).status, 202);
  await bench_(async (bench, stand) => {
    assert.equal(data(bench.get("/api/v1/capabilities")).arm, false);
    assert.equal(data(bench.get("/api/v1/preflight")).can_arm, false);
    assert.equal(error(armRequest(bench)).code, "UNSUPPORTED_CAPABILITY");
    assert.equal(stand.orders.length, 0);
  }, "0");
});

test("arm, activate and stop, each asked and then confirmed by a reading", () => bench_(async (bench, stand) => {
  assert.equal(data(bench.get("/api/v1/capabilities")).arm, true);
  assert.equal(data(bench.get("/api/v1/preflight")).can_arm, true);
  const asked = armRequest(bench);
  assert.equal(asked.status, 202);
  assert.equal(resource(asked).tx_request.status, "REQUESTED");
  assert.equal(resource(asked).arm, undefined);
  await settle(bench);
  assert.equal(view(bench).tx_request.status, "CONFIRMED");
  assert.equal(view(bench).canonical_state, "ARMED_MUTED");
  assert.equal(view(bench).arm.summary.mode, "SIMULATION");
  assert.equal(view(bench).arm.summary.destination, "LOAD");
  const parameters = confirmed(bench);
  const id = "0b9f5d2e-7c11-4a55-9f7f-1f2e3d4c5b6a";
  const on = activate(bench, parameters, id);
  assert.equal(on.status, 202);
  assert.equal(resource(on).tx_request.status, "REQUESTED");
  await settle(bench);
  assert.equal(view(bench).tx_request.status, "CONFIRMED");
  assert.equal(view(bench).canonical_state, "TX_ACTIVE");
  assert.equal(view(bench).rf_condition, "ACTIVE");
  assert.equal(view(bench).transmit, "inhibited", "nothing real is on air");
  assert.equal(view(bench).arm, undefined);
  activate(bench, parameters, id);
  assert.deepEqual(stand.orders, ["arm", "activate"], "a repeat sends nothing");
  assert.equal(error(activate(bench, parameters)).code, "INVALID_STATE", "an arming is used once");
  for (let i = 0; i < 5; i++) await step(bench);
  assert.equal(view(bench).canonical_state, "TX_ACTIVE");
  assert.equal(data(bench.get("/api/v1/alarms")).alarms.length, 0);

  const stopped = stop(bench);
  assert.equal(stopped.status, 202);
  assert.equal(resource(stopped).mute_request.status, "REQUESTED");
  await settle(bench);
  assert.equal(view(bench).mute_request.status, "CONFIRMED");
  assert.equal(view(bench).canonical_state, "DISARMED_READY");
  assert.equal(view(bench).tx_request, undefined);
  const outcomes = bench.system.audit.map((entry) => `${entry.action} ${entry.outcome}`);
  for (const line of ["transmitter.arm ACCEPTED", "transmitter.arm CONFIRMED", "transmitter.activate CONFIRMED", "transmitter.stop ACCEPTED"]) {
    assert.ok(outcomes.includes(line), line);
  }
  assert.equal(armRequest(bench).status, 202, "after a confirmed stop it can be armed again, by a new request");
  await settle(bench);
}));

test("only the role with the permission arms or activates, and whoever may mute may stop", () => bench_(async (bench, stand) => {
  for (const role of ["viewer", "engineer", "administrator", "service"] as const) {
    const answer = bench.post("/api/v1/transmitter/arm-request", role,
      bench.command(role, "transmitter.arm", "transmitter", { config_generation: 0, boot_id: bench.system.bootId, destination: "LOAD" }));
    assert.equal(error(answer).code, "PERMISSION_DENIED", role);
  }
  assert.equal(stand.orders.length, 0);
  const late = { ...bench.command("engineer", "transmitter.stop", "transmitter"), timestamp_utc: "1999-01-01T00:00:00.000Z" };
  assert.equal(bench.post("/api/v1/transmitter/stop", "engineer", late).status, 202);
  await settle(bench);
  assert.deepEqual(stand.orders, ["mute"]);
}));

test("what was read has to still hold to arm and to activate", () => bench_(async (bench, stand) => {
  assert.equal(error(armRequest(bench, { config_generation: 7 })).code, "STALE_REVISION");
  assert.equal(error(armRequest(bench, { boot_id: "other" })).code, "STALE_REVISION");
  assert.equal(error(armRequest(bench, { destination: "AIR" })).code, "INVALID_SCHEMA");
  stand.simulated = false;
  await step(bench);
  assert.equal(error(armRequest(bench)).code, "UNSUPPORTED_CAPABILITY", "nothing but a simulation is armed");
  stand.simulated = true;
  await step(bench);
  bench.fault("local_only");
  assert.equal(error(armRequest(bench)).code, "LOCAL_ONLY");
  bench.fault("local_only", false);
  assert.equal(stand.orders.length, 0);
  armRequest(bench);
  assert.equal(error(armRequest(bench)).code, "INVALID_STATE", "one order at a time");
  await settle(bench);
  const parameters = confirmed(bench);
  assert.equal(error(activate(bench, { ...parameters, summary_digest: "sha256:00" })).code, "STALE_REVISION");
  assert.equal(error(activate(bench, { ...parameters, arm_id: "a-none" })).code, "INVALID_STATE");
  assert.equal(error(activate(bench, {})).code, "INVALID_SCHEMA");
  bench.fault("sensor_fault");
  await settle(bench);
  assert.equal(error(activate(bench, parameters)).code, "STALE_REVISION", "a new warning changes the summary");
  await settle(bench);
  assert.equal(stand.state, "DISARMED_READY");
  assert.equal(view(bench).arm, undefined);
  assert.ok(!stand.orders.includes("activate"));
}));

test("an arming expires", () => bench_(async (bench, stand) => {
  armRequest(bench);
  await settle(bench);
  const parameters = confirmed(bench);
  for (let i = 0; i < 46; i++) await step(bench);
  assert.equal(view(bench).arm, undefined);
  assert.equal(error(activate(bench, parameters)).code, "EXPIRED");
  assert.ok(!stand.orders.includes("activate"));
}));

test("a refusal is a refusal, and it names why", () => bench_(async (bench, stand) => {
  stand.mode = "refuse";
  armRequest(bench);
  await settle(bench);
  assert.equal(view(bench).tx_request.status, "REFUSED");
  assert.match(view(bench).tx_request.detail, /CLOCKS_VALID/);
  assert.equal(view(bench).arm, undefined);
  stand.blockers = "CLOCKS_VALID";
  await step(bench);
  assert.deepEqual(view(bench).blockers, ["CLOCKS_VALID"]);
  assert.equal(data(bench.get("/api/v1/preflight")).can_arm, false);
}));

test("a clock or a reference read as not met names the refusal and nothing is sent", () => bench_(async (bench, stand) => {
  for (const [blockers, code] of [["CLOCKS_VALID REFERENCE_OK", "CLOCK_NOT_READY"], ["REFERENCE_OK", "REFERENCE_REQUIRED"]] as const) {
    stand.blockers = blockers;
    await step(bench);
    const refused = armRequest(bench);
    assert.equal(refused.status, 423);
    assert.equal(error(refused).code, code);
  }
  assert.ok(!stand.orders.includes("arm"));
}));

for (const mode of ["silent", "idle"] as const) {
  test(`without a confirmation (${mode}) the order is unconfirmed, the RF is asked off and nothing is sent again`, () => bench_(async (bench, stand) => {
    stand.mode = mode;
    armRequest(bench);
    await settle(bench);
    for (let i = 0; i < 5; i++) await step(bench);
    assert.equal(view(bench).tx_request.status, "UNCONFIRMED");
    assert.equal(view(bench).arm, undefined);
    assert.equal(view(bench).mute_request.status, "CONFIRMED");
    assert.deepEqual(stand.orders.filter((order) => order !== "mute"), ["arm"]);
    assert.ok(stand.orders.includes("mute"));
  }));
}

test("a stop wins over an order on its way", () => bench_(async (bench, stand) => {
  armRequest(bench);
  stop(bench);
  await settle(bench);
  await step(bench);
  assert.equal(view(bench).tx_request, undefined);
  assert.equal(view(bench).arm, undefined);
  assert.equal(stand.state, "DISARMED_READY");
}));

test("nothing arms or activates by itself: not at start, not after a loss, not on reconnection", () => bench_(async (bench, stand, path) => {
  armRequest(bench);
  await settle(bench);
  activate(bench, confirmed(bench));
  await settle(bench);
  assert.equal(stand.state, "TX_ACTIVE");
  await stand.close();
  for (let i = 0; i < 6; i++) await step(bench);
  assert.equal(view(bench).rf_condition, "UNKNOWN");
  assert.equal(error(armRequest(bench)).code, "FAULT_LATCHED");
  stand.state = "DISARMED_READY";
  await stand.listen(path);
  for (let i = 0; i < 6; i++) await step(bench);
  assert.equal(stand.state, "DISARMED_READY");
  assert.equal(view(bench).canonical_state, "DISARMED_READY");
  assert.deepEqual(stand.orders.filter((order) => order !== "mute"), ["arm", "activate"]);
  const restarted = connect(path);
  for (let i = 0; i < 3; i++) await step(restarted);
  assert.equal(view(restarted).tx_request, undefined);
  assert.deepEqual(stand.orders.filter((order) => order !== "mute"), ["arm", "activate"]);
}));

const sim = process.env.SYNWAVE_SUPERVISOR_SIM ?? "";

test("end to end: arm, activate, stop and a lost supervisor, with synwave-supervisor-sim", { skip: sim === "" }, async () => {
  const { dir, path } = socketPath();
  const limits = process.env.SYNWAVE_SUPERVISOR_LIMITS ?? "";
  const start = async (extra: string[]) => {
    const child = spawn(sim, [limits, path, dir, ...extra], { stdio: ["pipe", "ignore", "inherit"] });
    for (let i = 0; i < 200 && !existsSync(path); i++) await sleep(25);
    assert.ok(existsSync(path));
    return child;
  };
  /** Sets the ceiling at the console of the supervisor; without one nothing is armed. */
  const setCeiling = async (child: Awaited<ReturnType<typeof start>>) => {
    child.stdin.write("ceiling 0 raise\n");
    await sleep(300);
  };
  const end = async (child: Awaited<ReturnType<typeof start>>) => {
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.write("quit\n");
    await exit;
  };
  let child = await start([]);
  try {
    const bench = connect(path);
    await setCeiling(child);
    await step(bench);
    armRequest(bench);
    await settle(bench);
    assert.equal(view(bench).tx_request.status, "REFUSED", "the socket takes no order unless it was started for it");
    assert.equal(view(bench).canonical_state, "DISARMED_READY");
    await end(child);
    child = await start(["--socket-arm"]);
    await step(bench);
    assert.equal(armRequest(bench).status, 202);
    await settle(bench);
    assert.equal(view(bench).tx_request.status, "CONFIRMED");
    assert.equal(view(bench).canonical_state, "ARMED_MUTED");
    activate(bench, confirmed(bench));
    await settle(bench);
    assert.equal(view(bench).tx_request.status, "CONFIRMED");
    assert.equal(view(bench).canonical_state, "TX_ACTIVE");
    stop(bench);
    await settle(bench);
    assert.equal(view(bench).mute_request.status, "CONFIRMED");
    assert.equal(view(bench).canonical_state, "DISARMED_READY");
    await end(child);
    for (let i = 0; i < 5; i++) await step(bench);
    assert.equal(view(bench).rf_condition, "UNKNOWN");
    stop(bench);
    for (let i = 0; i < 5; i++) await step(bench);
    assert.equal(view(bench).mute_request.status, "UNCONFIRMED", "a stop nobody can read is not said to be done");
  } finally {
    child.kill();
    removeFolder(dir);
  }
});

test("nothing is armed while no ceiling of the output level is in force, unless that is switched off", async () => {
  await bench_(async (bench, stand) => {
    stand.ceiling = null;
    await step(bench);
    assert.equal(error(armRequest(bench)).details.reason, "no_level_ceiling");
    await settle(bench);
    assert.deepEqual(stand.orders, []);
  });
  const { dir, path } = socketPath();
  const stand = new Stand();
  stand.ceiling = null;
  await stand.listen(path);
  try {
    const off = build({ SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_ARM_ENABLED: "1", SYNWAVE_REQUIRE_CEILING: "0" });
    await step(off);
    assert.equal(armRequest(off).status, 202);
    await settle(off);
    assert.deepEqual(stand.orders, ["arm"]);
  } finally {
    await stand.close();
    removeFolder(dir);
  }
  assert.equal(loadConfig({}).requireCeiling, true);
  assert.throws(() => loadConfig({ SYNWAVE_REQUIRE_CEILING: "no" }), /SYNWAVE_REQUIRE_CEILING/);
});

test("a person signed in with a PIN arms and activates from the screen only when that is switched on", async () => {
  for (const panelArm of ["0", "1"]) {
    const { dir, path } = socketPath();
    const data_ = mkdtempSync(join(tmpdir(), "syn-pin-arm-"));
    const stand = new Stand();
    await stand.listen(path);
    try {
      const bench = build({
        SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_ARM_ENABLED: "1", SYNWAVE_MUTE_CONFIRM_MS: "3000",
        SYNWAVE_DATA_DIR: data_, SYNWAVE_PANEL_PIN: "1", SYNWAVE_PANEL_ARM: panelArm,
      });
      await step(bench);
      const password = randomUUID();
      const pin = String(randomInt(100_000, 1_000_000));
      await bench.api.accounts.create("ana", "operator", password);
      await bench.api.accounts.setPin("ana", password, pin);
      const { token } = await bench.api.accounts.pinLogin("local", "ana", pin);
      const send = (url: string, action: string, parameters: Record<string, unknown>) => bench.api.handle({
        method: "POST", url, authorization: `Bearer ${token}`, address: "local",
        body: { ...bench.command("operator", action, "transmitter", parameters), actor: "ana" },
      });
      const asked = send("/api/v1/transmitter/arm-request", "transmitter.arm",
        { config_generation: bench.system.generation, boot_id: bench.system.bootId, destination: "LOAD" });
      if (panelArm === "0") {
        assert.equal(error(asked).code, "PERMISSION_DENIED");
        assert.equal(stand.orders.length, 0);
        continue;
      }
      assert.equal(asked.status, 202);
      await settle(bench);
      assert.equal(send("/api/v1/transmitter/activate-request", "transmitter.activate", confirmed(bench)).status, 202);
      await settle(bench);
      assert.equal(view(bench).canonical_state, "TX_ACTIVE");
      const orders = bench.system.audit.filter((entry) => entry.actor === "ana" && entry.reason === "screen").map((entry) => entry.action);
      assert.deepEqual(orders, ["transmitter.arm", "transmitter.activate"]);
    } finally {
      await stand.close();
      removeFolder(dir);
      removeFolder(data_);
    }
  }
});

test("nothing is armed outside the equipment profile", () => bench_(async (bench, stand) => {
  // The ceiling is in force, and the profile of the factory excludes the band of a channel already in use.
  bench.system.simulator.values["dab.1.enabled"] = true;
  bench.system.equipment.replace(0, { purpose: "FM", dac_module: null, power_model: {
    id: null, pa_module_type: null, pa_modules: null, max_fm_w: null, max_dab_w: null, max_level_dbm: null,
  } }, "test", bench.clock.wall());
  const refused = error(armRequest(bench));
  assert.equal(refused.code, "MODE_NOT_SUPPORTED");
  assert.deepEqual(refused.details.settings, ["dab.1.enabled"]);
  bench.system.simulator.values["dab.1.enabled"] = false;
  assert.equal(armRequest(bench).status, 202);
  await settle(bench);
  assert.deepEqual(stand.orders, ["arm"]);
}));
