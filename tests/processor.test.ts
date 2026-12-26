// =============================================================================
// SYNWAVE - tests/processor.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The audio processor: off as shipped, its settings and presets, who may change it, the simulated meters, /ws and the
// change from the screen with a PIN.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { ProcessorLink } from "../src/hmi/processorLink.ts";
import { checkValues, configLines, defaults, frame, ProcessorStore } from "../src/processor.ts";
import { build, removeFolder, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-proc-"));
  folders.push(made);
  return made;
};
after(() => folders.forEach((path) => removeFolder(path)));

async function serve(env: Record<string, string> = {}) {
  const built = build({ SYNWAVE_DATA_DIR: folder(), ...env });
  const server = createSynwaveServer(built.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (path: string, token: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { ...built, base, port, call, close };
}

test("every unit is off as shipped and passes the audio untouched", async () => {
  const server = await serve();
  try {
    const { data } = (await server.call("/api/processor", TOKENS.viewer)).body;
    assert.equal(data.simulated, true);
    assert.equal(data.units.length, 16);
    assert.ok(data.units.every((unit: any) => unit.on === false && unit.bypass === false));
    const meters = (await server.call("/api/processor/meters?unit=fm:1", TOKENS.viewer)).body.data;
    assert.deepEqual(meters.active, []);
    assert.deepEqual(meters.output, meters.input);
    assert.equal(meters.reduction.limiter_reduction_db, null);
    assert.equal((await server.call("/api/processor/meters?unit=fm:9", TOKENS.viewer)).status, 404);
    assert.equal((await server.call("/api/processor", "none")).status, 401);
  } finally {
    server.close();
  }
});

test("switching on, bypass and presets need the permission to change the programme and are audited", async () => {
  const server = await serve();
  try {
    assert.equal((await server.call("/api/processor/units/fm:2", TOKENS.viewer, { on: true })).status, 403);
    const made = await server.call("/api/processor/units/fm:2", TOKENS.operator, { on: true, preset: "factory:fm:music" });
    assert.equal(made.status, 200);
    assert.equal(made.body.data.values.limiter, true);
    assert.ok(made.body.data.config_lines.includes("preemphasis_us = 50"));
    let meters = (await server.call("/api/processor/meters?unit=fm:2", TOKENS.viewer)).body.data;
    assert.deepEqual(meters.active, ["low_cut", "agc", "multiband", "drive", "preemphasis", "limiter"]);
    assert.equal(meters.reduction.band_reduction_db.length, 5);
    assert.ok(Math.max(...meters.output.peak_dbfs) <= 0);
    await server.call("/api/processor/units/fm:2", TOKENS.operator, { bypass: true });
    meters = (await server.call("/api/processor/meters?unit=fm:2", TOKENS.viewer)).body.data;
    assert.deepEqual(meters.active, []);
    assert.deepEqual(meters.output, meters.input);
    // the other band and channels are not touched
    assert.equal((await server.call("/api/processor", TOKENS.viewer)).body.data.units.filter((unit: any) => unit.on).length, 1);
    for (const bad of [{}, { on: 1 }, { values: { drive_db: 40 } }, { values: { nothing: 1 } }, { values: { multiband_crossovers_hz: [500, 120, 2000, 6000] } }]) {
      assert.equal((await server.call("/api/processor/units/fm:2", TOKENS.operator, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await server.call("/api/processor/units/dab:1", TOKENS.operator, { preset: "factory:fm:music" })).status, 404);
    const saved = await server.call("/api/processor/presets", TOKENS.operator, { band: "fm", name: "Night", values: { agc: true } });
    assert.equal(saved.status, 200);
    assert.equal((await server.call(`/api/processor/presets/${saved.body.data.id}/delete`, TOKENS.viewer, {})).status, 403);
    assert.equal((await server.call(`/api/processor/presets/${saved.body.data.id}/delete`, TOKENS.operator, {})).status, 200);
    assert.equal((await server.call("/api/processor/presets/factory:fm:music/delete", TOKENS.operator, {})).status, 404);
    assert.ok(server.system.audit.some((entry) => entry.action === "processor.unit" && entry.outcome === "PERMISSION_DENIED"));
    assert.ok(server.system.audit.some((entry) => entry.action === "processor.unit" && entry.outcome === "ACCEPTED" && entry.target === "fm:2"));
  } finally {
    server.close();
  }
});

test("the DAB leveller takes the loudness to its target and holds the true peak", () => {
  const unit = { id: "dab:1", band: "dab" as const, channel: 1, on: true, bypass: false, values: defaults("dab") };
  const one = frame(unit, 12_345, 1, "2026-01-01T00:00:00Z");
  assert.deepEqual(one.active, ["loudness", "slow_gain", "silence_duck", "true_peak"]);
  assert.ok(Math.abs(one.loudness.short_lufs + 23) < 3);
  assert.ok(Math.max(...one.output.peak_dbfs) <= -2);
  assert.equal(one.mpx, null);
});

test("what is set is kept, and a file that is not understood is set aside", () => {
  const where = folder();
  const store = new ProcessorStore(where, () => 1);
  store.change("fm:1", { on: true, values: checkValues("fm", { drive_db: 2 }) });
  store.savePreset({ band: "fm", name: "Mine", values: {} });
  const again = new ProcessorStore(where, () => 2);
  assert.equal(again.unit("fm:1").on, true);
  assert.equal(again.unit("fm:1").values.drive_db, 2);
  assert.ok(again.presets().some((preset) => preset.name === "Mine"));
  assert.deepEqual(configLines(defaults("fm")).filter((line) => line.endsWith("= on")), []);
});

test("a band the equipment does not have is not offered", async () => {
  const server = await serve();
  try {
    server.system.equipment.replace(0, { purpose: "DAB", dac_module: null, power_model: { id: null, pa_module_type: null, pa_modules: null, max_fm_w: null, max_dab_w: null, max_level_dbm: null } }, "test", new Date());
    assert.equal((await server.call("/api/processor", TOKENS.viewer)).body.data.units.length, 8);
    assert.notEqual((await server.call("/api/processor/units/fm:1", TOKENS.operator, { on: true })).status, 200);
  } finally {
    server.close();
  }
});

test("/ws sends the meters of the unit that is watched", async () => {
  const server = await serve();
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  const frames: any[] = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.type === "processor") frames.push(message.frame);
    if (message.type === "snapshot") socket.send(JSON.stringify({ type: "meters", unit: "dab:3" }));
  };
  socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token: TOKENS.viewer }));
  try {
    for (let turns = 0; turns < 100 && frames.length < 3; turns++) await sleep(50);
    assert.ok(frames.length >= 3);
    assert.equal(frames[0].unit, "dab:3");
    socket.send(JSON.stringify({ type: "meters", unit: null }));
    await sleep(300);
    const count = frames.length;
    await sleep(300);
    assert.equal(frames.length, count);
  } finally {
    socket.close();
    server.close();
  }
});

test("the screen reads over the cable and changes only with the PIN of a person", async () => {
  const server = await serve({ SYNWAVE_PANEL_PIN: "1" });
  const password = randomUUID();
  const pin = String(randomInt(100_000, 1_000_000));
  const wrong = pin === "111111" ? "222222" : "111111";
  try {
    await server.call("/api/admin/users", TOKENS.administrator, { name: "ana", role: "operator", password });
    const session = (await server.call("/api/auth/login", "none", { user: "ana", password })).body.data.token as string;
    await server.call("/api/auth/pin", session, { password, pin });
    const got: { kind: string; id: number; data: any }[] = [];
    const link = new ProcessorLink({ server: server.base, token: () => TOKENS.viewer, now: () => Date.now(), send: (kind, id, payload) => got.push({ kind, id, data: JSON.parse(payload) }) });
    link.view({ unit: "fm:1" });
    for (let turns = 0; turns < 100 && got.length === 0; turns++) {
      link.tick();
      await sleep(30);
    }
    assert.equal(got[0]!.data.on, false);
    assert.equal(got[0]!.data.spi.length, 10);
    assert.ok(Buffer.byteLength(JSON.stringify(got[0]!.data)) < 4096);
    await link.order(7, { unit: "fm:1", user: "ana", pin: wrong, on: true });
    assert.equal(got.at(-1)!.data.status, "rejected");
    assert.equal(server.system.processor.unit("fm:1").on, false);
    await link.order(8, { unit: "fm:1", user: "ana", pin, on: true, preset: "factory:fm:speech" });
    assert.deepEqual(got.at(-1)!.data, { status: "completed", reason: "" });
    assert.equal(server.system.processor.unit("fm:1").on, true);
    server.system.processor.change("fm:1", { on: false });
    await link.order(8, { unit: "fm:1", user: "ana", pin, on: true });
    assert.equal(server.system.processor.unit("fm:1").on, false, "a repeat changes nothing");
  } finally {
    server.close();
  }
});
