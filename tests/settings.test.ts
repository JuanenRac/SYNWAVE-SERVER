// =============================================================================
// SYNWAVE - tests/settings.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Writing the settings of the catalog: the shared cases of SYNWAVE-CORE, permissions, confirmation, audit and way back.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Role } from "../src/contract.ts";
import { checkSchema } from "../src/schema.ts";
import { DEFAULT_PERMISSIONS } from "../src/security.ts";
import { checkChanges } from "../src/settings.ts";
import { build, data, error, resource } from "./helpers.ts";

const shared = JSON.parse(readFileSync(new URL("../schemas/catalog/settings-cases.json", import.meta.url), "utf8")) as {
  cases: { name: string; roles: Role[]; rf_off: boolean | null; current: Record<string, never>; changes: Record<string, unknown>;
    errors: { setting: string; code: string }[] }[];
};

test("every shared case of SYNWAVE-CORE is reproduced", () => {
  assert.ok(shared.cases.length >= 15);
  for (const item of shared.cases) {
    const found = checkChanges(item.changes, { current: item.current, roles: item.roles, rfOff: item.rf_off, permissions: DEFAULT_PERMISSIONS });
    assert.deepEqual(found.map(({ setting, code }) => ({ setting, code })), item.errors, item.name);
  }
});

type Bench = ReturnType<typeof build>;
const write = (bench: Bench, changes: Record<string, unknown>, role: Role = "engineer", confirm?: boolean, base = bench.system.generation) =>
  bench.post("/api/v1/settings", role, bench.command(role, "settings.write", "settings",
    { base_generation: base, changes, ...(confirm === undefined ? {} : { confirm }) }));
const view = (bench: Bench) => data(bench.get("/api/v1/settings"));

test("factory values are read, nothing is switched on and the catalog fits its schema", () => {
  const bench = build();
  const settings = view(bench);
  assert.equal(settings.values["fm.1.enabled"], false);
  assert.equal(settings.rf_off, true);
  assert.equal(settings.can_rollback, false);
  assert.deepEqual(checkSchema(data(bench.get("/api/v1/settings/catalog")), "settings-catalog"), []);
});

test("a change is applied, shows in the readings and is audited setting by setting", () => {
  const bench = build();
  const answer = write(bench, { "fm.1.frequency_hz": 100_500_000, "fm.1.input_gain_db": 3 }, "engineer", true);
  assert.equal(answer.status, 200);
  assert.equal(resource(answer).generation, 1);
  bench.advance(1000);
  assert.equal(data(bench.get("/api/v1/telemetry/fm")).channels[0].frequency_hz, 100_500_000);
  const changes = bench.system.audit.filter((entry) => entry.action === "settings.change");
  assert.deepEqual(changes.map((entry) => [entry.target, entry.actor, entry.reason]), [
    ["fm.1.frequency_hz", "engineer-1", "87500000 -> 100500000"], ["fm.1.input_gain_db", "engineer-1", "0 -> 3"],
  ]);
});

test("one wrong setting applies nothing", () => {
  const bench = build();
  const answer = write(bench, { "fm.1.input_gain_db": 3, "fm.1.rds_pi": "zz" }, "engineer", true);
  assert.equal(error(answer).code, "INVALID_SCHEMA");
  assert.equal(error(answer).details.errors[0].setting, "fm.1.rds_pi");
  assert.equal(view(bench).values["fm.1.input_gain_db"], 0);
  assert.equal(bench.system.generation, 0);
});

test("who may, confirmation, stale base and RF not confirmed off are refused", () => {
  const bench = build();
  assert.equal(write(bench, { "fm.1.rds_rt": "Hi" }, "operator").status, 200);
  assert.equal(error(write(bench, { "fm.1.input_gain_db": 1 }, "operator")).code, "PERMISSION_DENIED");
  assert.equal(error(write(bench, { "fm.1.input_gain_db": 1 }, "viewer")).code, "PERMISSION_DENIED");
  const unconfirmed = write(bench, { "fm.1.frequency_hz": 100_000_000 });
  assert.equal(error(unconfirmed).details.reason, "confirmation_required");
  assert.equal(error(write(bench, { "fm.1.input_gain_db": 1 }, "engineer", true, 0)).code, "STALE_REVISION");
  bench.fault("armed");
  assert.equal(view(bench).rf_off, false);
  assert.equal(error(write(bench, { "fm.1.frequency_hz": 100_000_000 }, "engineer", true)).code, "INVALID_STATE");
  assert.equal(write(bench, { "fm.1.input_gain_db": 1 }).status, 200);
  bench.fault("link_lost");
  bench.advance(5000);
  assert.equal(view(bench).rf_off, null);
  assert.equal(error(write(bench, { "fm.1.frequency_hz": 100_000_000 }, "engineer", true)).code, "INVALID_STATE");
});

test("a pretend carrier counts as RF on until a mute is asked for", () => {
  const bench = build({ SYNWAVE_SIM_CARRIER: "1" });
  assert.equal(view(bench).rf_off, false);
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  bench.advance(1000);
  assert.equal(view(bench).rf_off, true);
});

test("the way back restores the values, alarm limits included, and makes a new generation", () => {
  const bench = build();
  write(bench, { "fm.1.input_gain_db": 2 });
  write(bench, { "fm.1.input_gain_db": 4, "alarm.thermal.board_temperature.high_warning": 30 });
  bench.advance(1000);
  for (let index = 0; index < 8; index += 1) bench.advance(1000);
  assert.ok(bench.system.activeAlarm("EQUIPMENT_TEMPERATURE_HIGH"), "the limit of the installation is watched");
  const back = bench.post("/api/v1/settings/rollback", "engineer", bench.command("engineer", "settings.rollback", "settings", { base_generation: 2 }));
  assert.equal(back.status, 200);
  assert.equal(resource(back).values["fm.1.input_gain_db"], 2);
  assert.equal(resource(back).values["alarm.thermal.board_temperature.high_warning"], undefined);
  assert.equal(resource(back).generation, 3);
});

test("going back does not let a role undo what it may not write", () => {
  const bench = build();
  write(bench, { "alarm.thermal.board_temperature.high_warning": 30 });
  const back = () => bench.post("/api/v1/settings/rollback", "operator", bench.command("operator", "settings.rollback", "settings", { base_generation: 1 }));
  assert.equal(error(back()).code, "PERMISSION_DENIED");
  assert.equal(view(bench).values["alarm.thermal.board_temperature.high_warning"], 30);
});

test("the settings outlive a restart, and a transaction does not take a setting of the catalog", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "synwave-settings-"));
  try {
    const bench = build({ SYNWAVE_DATA_DIR: dataDir });
    write(bench, { "system.name": "Site A" });
    const again = build({ SYNWAVE_DATA_DIR: dataDir });
    assert.equal(view(again).values["system.name"], "Site A");
    assert.equal(view(again).generation, 1);
    assert.equal(error(again.create("t-1", { "system.name": "x" })).code, "INVALID_SCHEMA");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
