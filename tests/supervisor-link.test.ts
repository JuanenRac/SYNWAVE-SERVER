// =============================================================================
// SYNWAVE - tests/supervisor-link.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link with the supervisor: the mute reaches it, and without it nothing reads as muted. A stand-in answers on a local
// socket. With SYNWAVE_SUPERVISOR_SIM and SYNWAVE_SUPERVISOR_LIMITS set, the same is done against synwave-supervisor-sim.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import { parseState } from "../src/subsystem.ts";
import { build, data } from "./helpers.ts";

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
  private server: Server | null = null;

  async listen(path: string) {
    this.server = createServer((client) => {
      client.once("data", (chunk) => {
        const request = JSON.parse(chunk.toString()) as { action?: string; type?: string };
        this.orders.push(request.action ?? request.type ?? "?");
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
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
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
    child.stdin.write("arm\nactivate\n");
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
    rmSync(dir, { recursive: true, force: true });
  }
});
