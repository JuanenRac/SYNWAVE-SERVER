// =============================================================================
// SYNWAVE - tests/power-timetable.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { build, TOKENS } from "./helpers.ts";
import { ApiError } from "../src/errors.ts";
import { settingsPermissionsOf } from "../src/security.ts";
import type { Role } from "../src/shared.ts";
import type { AddressInfo } from "node:net";
import { EMPTY_POWER, parsePowerTimetable, PowerService, type PowerContext, type PowerTimetable } from "../src/powerTimetable.ts";

const slot = (level_db: number, from: string, to: string, more = {}) => ({ enabled: true, level_db, from, to, priority: 0, days: [1, 2, 3, 4, 5, 6, 7], ...more });
const table: PowerTimetable = { ...EMPTY_POWER, enabled: true, week: [slot(-6, "07:00", "22:00"), slot(-12, "22:00", "07:00")] };

function service(context: Partial<PowerContext> = {}, dataDir = "") {
  let now = Date.parse("2030-01-07T12:00:00Z");
  const changes: string[] = [];
  const state: PowerContext = { time_zone: "UTC", synchronised: true, configured_db: -3, on_air: true, ...context };
  const power = new PowerService({ wall: () => new Date(now), mono: () => now }, dataDir, () => state, (from, to, reason) => changes.push(`${from} ${to} ${reason}`));
  const wait = (seconds: number) => {
    now += seconds * 1000;
    power.tick();
  };
  return { power, state, changes, wait };
}

test("it is off from the factory and then caps nothing", () => {
  const { power, wait } = service();
  wait(1);
  assert.equal(power.cap(), null);
  assert.equal(power.view().level_db, -3);
});

test("the level follows the hours and never goes above the configured one or the limit", () => {
  const { power, state, wait, changes } = service();
  power.replace(0, table);
  assert.equal(power.view().level_db, -6);
  wait(11 * 3600);
  assert.equal(power.view().level_db, -12);
  state.configured_db = -20;
  assert.equal(power.view().level_db, -20);
  state.configured_db = -3;
  power.setLimit(1, -15);
  assert.equal(power.view().level_db, -15);
  assert.deepEqual(changes, ["null -6 week", "-6 -12 week"]);
});

test("a level above the licensed limit is refused, and so are bad slots", () => {
  assert.throws(() => parsePowerTimetable(table, -10), /not valid/);
  assert.throws(() => parsePowerTimetable({ ...table, week: [slot(1, "07:00", "08:00")] }, null), /not valid/);
  assert.throws(() => parsePowerTimetable({ ...table, week: [slot(-1, "07:00", "07:00")] }, null), /not valid/);
  assert.throws(() => parsePowerTimetable({ ...table, ramp_seconds: 601 }, null), /not valid/);
  const { power } = service();
  assert.throws(() => power.replace(5, table), /older/);
});

test("it ramps between levels on air and keeps the level without a synchronised clock", () => {
  const { power, state, wait } = service();
  power.replace(0, { ...table, ramp_seconds: 100 });
  wait(100);
  assert.equal(power.view().level_db, -6);
  wait(10 * 3600);
  wait(50);
  assert.equal(power.view().level_db, -9);
  state.synchronised = false;
  wait(12 * 3600);
  assert.equal(power.view().level_db, -9);
  assert.equal(power.view().reason, "clock");
});

test("a dated level and a manual override go before the week", () => {
  const { power, wait } = service();
  const { days: _days, ...dated } = slot(-30, "11:00", "13:00");
  power.replace(0, { ...table, dates: [{ ...dated, date: "2030-01-07" }] });
  assert.equal(power.view().level_db, -30);
  power.replace(1, { ...table, override_level_db: -40, override_until: "2030-01-07T12:30" });
  assert.equal(power.view().level_db, -40);
  wait(3600);
  assert.equal(power.view().level_db, -6);
});

test("the timetable and the limit are kept across a restart", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-power-"));
  try {
    const first = service({}, folder);
    first.power.replace(0, table);
    first.power.setLimit(1, -9);
    const second = service({}, folder);
    second.wait(1);
    assert.equal(second.power.view().level_db, -9);
    assert.equal(second.power.view().revision, 2);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the routes ask for the role that may change each thing, and the output never passes the limit", async () => {
  const bench = build({ SYNWAVE_SIMULATOR_CARRIER: "1" });
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/power`;
  const call = (path: string, role: Role, body?: unknown) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Bearer ${TOKENS[role]}`, "Content-Type": "application/json" },
  });
  try {
    assert.equal((await call("/timetable", "viewer")).status, 200);
    assert.equal((await call("/timetable", "viewer", { base_revision: 0, timetable: table })).status, 403);
    assert.equal((await call("/limit", "engineer", { base_revision: 0, max_level_db: -10 })).status, 403);
    assert.equal((await call("/limit", "administrator", { base_revision: 0, max_level_db: -10 })).status, 200);
    assert.equal((await call("/timetable", "engineer", { base_revision: 1, timetable: table })).status, 400);
    const low = { ...EMPTY_POWER, enabled: true, default_level_db: -20 };
    const answer = await call("/timetable", "engineer", { base_revision: 1, timetable: low });
    assert.equal(answer.status, 200);
    const view = ((await answer.json()) as { data: { level_db: number; simulated: boolean } }).data;
    assert.ok(view.level_db <= -20);
    assert.equal(view.simulated, true);
    bench.advance(1000);
    assert.equal(bench.system.simulator.levelCap, -20);
    // Looking is limited, on this route and on the one of the data sources.
    for (const route of [`${base}/timetable`, base.replace("/api/power", "/api/rds/sources")]) {
      const headers = { Authorization: `Bearer ${TOKENS.viewer}` };
      let last = 200;
      for (let i = 0; i < 260 && last === 200; i += 1) last = (await fetch(route, { headers })).status;
      assert.equal(last, 429, route);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("a level written by hand above the licensed limit is refused, with nothing applied", () => {
  const bench = build();
  const { system } = bench;
  const engineer = { actor: "eng", role: "engineer" as const };
  const permissions = settingsPermissionsOf(bench.api.security, engineer);
  const write = (changes: Record<string, unknown>) => system.writeSettings(engineer, permissions, system.generation, changes, true);
  write({ "fm.1.level_db": -6 });
  system.power.setLimit(system.power.view().revision, -10);
  const before = system.generation;
  assert.throws(() => write({ "fm.1.level_db": -5 }), (error: ApiError) => {
    assert.equal(error.code, "INVALID_STATE");
    assert.deepEqual(error.details, {
      errors: [{ setting: "fm.1.level_db", code: "INVALID_STATE", reason: "above the licensed limit of -10 dB" }],
      reason: "above_licensed_limit", licensed_limit_db: -10,
    });
    return true;
  });
  assert.equal(system.generation, before);
  assert.equal(system.settingsView().values["fm.1.level_db"], -6);
  write({ "fm.1.level_db": -10 });
  assert.equal(system.settingsView().values["fm.1.level_db"], -10);
  // Going back to a level above the limit is a change by hand too.
  assert.throws(() => system.rollbackSettings(engineer, permissions, system.generation, true), ApiError);
});
