// =============================================================================
// SYNWAVE - tests/equipment-profile.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The equipment profile. The figures are invented for the tests.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Api } from "../src/api.ts";
import { featuresOf, outputCounts, parseProfile, refusedChanges, settingGroups, type Purpose } from "../src/equipment.ts";
import { parseSecurity } from "../src/security.ts";
import { build, data, error, removeFolder, resource, securityDocument, TOKENS } from "./helpers.ts";

const URL_EQUIPMENT = "/api/v1/equipment";
const cases = JSON.parse(readFileSync(new URL("../schemas/catalog/equipment-cases.json", import.meta.url), "utf8"));

/** A server whose security file gives the factory permission to the role service. */
function factory(env: Record<string, string> = { SYNWAVE_FACTORY_MODE: "1" }) {
  const bench = build(env);
  const api = new Api(bench.system, parseSecurity({ ...securityDocument(), permissions: { factory: ["service"] } }));
  const order = (profile: unknown, extra: Record<string, unknown> = {}, reason: string | null = "bench unit") => api.handle({
    method: "POST", url: URL_EQUIPMENT, authorization: `Bearer ${TOKENS.service}`, address: "local",
    body: { ...bench.command("service", "equipment.set", "equipment", { base_revision: view().revision, profile, confirm: true, ...extra }),
      ...(reason === null ? {} : { reason }) },
  });
  const view = () => data(bench.get(URL_EQUIPMENT));
  return { ...bench, api, order, view };
}

const write = (bench: ReturnType<typeof build>, changes: Record<string, unknown>) => bench.post("/api/v1/settings", "engineer",
  bench.command("engineer", "settings.write", "settings", { base_generation: bench.system.generation, changes, confirm: true }));

test("every shared case", () => {
  for (const item of cases.cases) {
    const purpose = item.purpose as Purpose | null;
    assert.deepEqual(featuresOf(purpose), item.features, item.name);
    assert.deepEqual(settingGroups(purpose), item.setting_groups, item.name);
    assert.deepEqual(outputCounts(purpose), item.outputs, item.name);
    assert.deepEqual(refusedChanges(purpose, item.changes), item.refused, item.name);
  }
  for (const profile of cases.accepted) assert.ok(!("field" in parseProfile(profile)), JSON.stringify(profile));
  for (const item of cases.refused) assert.ok("field" in parseProfile(item.profile), item.name);
});

test("until the factory fixes a profile everything is available", () => {
  const view = data(build().get(URL_EQUIPMENT));
  assert.equal(view.source, "default");
  assert.equal(view.purpose, "FM_DAB");
  assert.ok(Object.values(view.features).every(Boolean));
  assert.deepEqual(view.outputs, { fm: 8, dab: 4 });
  assert.equal(view.factory_writable, false);
});

test("fixing it needs the permission, the switch, a reason and a confirmation", () => {
  const profile = { purpose: "FM" };
  const shipped = build({ SYNWAVE_FACTORY_MODE: "1" });
  for (const role of ["operator", "engineer", "service", "administrator"] as const) {
    const answer = shipped.post(URL_EQUIPMENT, role, { ...shipped.command(role, "equipment.set", "equipment", { base_revision: 0, profile, confirm: true }), reason: "x" });
    assert.equal(error(answer).code, "PERMISSION_DENIED", role);
  }
  assert.equal(error(factory({}).order(profile)).code, "UNSUPPORTED_CAPABILITY");
  const bench = factory();
  assert.equal(error(bench.order(profile, {}, null)).details.reason, "reason_required");
  assert.equal(error(bench.order(profile, { confirm: false })).details.reason, "confirmation_required");
  assert.equal(error(bench.order(profile, { base_revision: 9 })).code, "STALE_REVISION");
  assert.equal(error(bench.order({ purpose: "FM_DAB", dac_module: "ECO" })).details.field, "dac_module");
  assert.equal(error(bench.order({ purpose: "FM", power_model: { max_level_dbm: 1000 } })).details.field, "power_model.max_level_dbm");
  assert.equal(bench.view().source, "default");
  assert.equal(resource(bench.order(profile)).source, "factory");
  assert.ok(bench.system.audit.some((entry) => entry.action === "equipment.profile" && entry.reason?.startsWith("bench unit: null -> ")));
  assert.equal(resource(bench.order(null)).source, "default");
});

test("an account an administrator makes cannot fix it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-equipment-"));
  const bench = factory({ SYNWAVE_DATA_DIR: folder, SYNWAVE_FACTORY_MODE: "1" });
  const password = randomUUID();
  await bench.api.accounts.create("maker", "service", password);
  const { token } = await bench.api.accounts.login("local", "maker", password, undefined);
  const answer = bench.api.handle({
    method: "POST", url: URL_EQUIPMENT, authorization: `Bearer ${token}`, address: "local",
    body: { ...bench.command("service", "equipment.set", "equipment", { base_revision: 0, profile: { purpose: "FM" }, confirm: true }), actor: "maker", reason: "x" },
  });
  assert.equal(error(answer).code, "PERMISSION_DENIED");
  assert.equal(bench.view().source, "default");
  assert.ok(bench.api.roles.locked().includes("factory"));
  removeFolder(folder);
});

test("an excluded band cannot be put in use, and nothing stored is lost", () => {
  const bench = factory();
  assert.equal(resource(write(bench, { "dab.1.enabled": true }) as never).values["dab.1.enabled"], true);
  bench.order({ purpose: "FM" });
  assert.equal(bench.system.simulator.values["dab.1.enabled"], true);
  assert.equal(error(write(bench, { "dab.2.enabled": true })).code, "MODE_NOT_SUPPORTED");
  assert.equal(resource(write(bench, { "dab.1.enabled": false }) as never).values["dab.1.enabled"], false);
  assert.equal(resource(write(bench, { "fm.1.enabled": true }) as never).values["fm.1.enabled"], true);
  const apply = bench.post("/api/v1/dab/multiplex", "engineer", bench.command("engineer", "multiplex.apply", "multiplex", { confirm: true }));
  assert.equal(error(apply).code, "MODE_NOT_SUPPORTED");
});

test("the ceiling never goes above what the power model allows", () => {
  const bench = factory();
  bench.order({ purpose: "FM_DAB", power_model: { id: "model-a", max_level_dbm: 0 } });
  const set = (level: number) => bench.post("/api/v1/transmitter/level-ceiling", "administrator",
    bench.command("administrator", "ceiling.set", "transmitter", { level_dbm: level, confirm: true }));
  assert.equal(error(set(1)).details.reason, "above_equipment_model");
  assert.equal(resource(set(0)).level_dbm, 0);
});

test("a profile is kept across restarts, and one that cannot be read gives nothing", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-equipment-"));
  try {
    const env = { SYNWAVE_DATA_DIR: folder, SYNWAVE_FACTORY_MODE: "1" };
    factory(env).order({ purpose: "DAB" });
    assert.equal(data(build(env).get(URL_EQUIPMENT)).purpose, "DAB");
    writeFileSync(join(folder, "equipment.json"), "not json");
    for (let start = 0; start < 2; start += 1) {
      const view = data(build(env).get(URL_EQUIPMENT));
      assert.equal(view.source, "unreadable");
      assert.equal(view.purpose, null);
      assert.ok(!Object.values(view.features).some(Boolean));
    }
    const bench = factory(env);
    assert.equal(resource(bench.order({ purpose: "FM" })).source, "factory");
  } finally {
    removeFolder(folder);
  }
});
