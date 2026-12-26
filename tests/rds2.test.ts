// =============================================================================
// SYNWAVE - tests/rds2.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The plan of the additional carriers of RDS2: off as shipped, within its
// limits, kept and shown, and sent nowhere.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RDS, parseRdsSettings } from "../src/rds.ts";
import { rds2View } from "../src/rds2.ts";
import { build, data } from "./helpers.ts";

const problems = (rds2: unknown): string[] => {
  const parsed = parseRdsSettings({ ...DEFAULT_RDS, rds2 });
  return "problems" in parsed ? parsed.problems.map((item) => item.field) : [];
};

test("as shipped the carriers are off, and the view says nothing is applied", () => {
  const view = data(build().get("/api/v1/rds"));
  assert.deepEqual(view.settings.rds2, { on: false, levels_khz: [0, 0, 0] });
  assert.equal(view.rds2.applied, false);
  assert.equal(view.rds2.simulated, true);
  assert.equal(view.rds2.capability, "rds2.apply");
  assert.deepEqual(view.rds2.carriers.map((item: { khz: number }) => item.khz), [66.5, 71.25, 76]);
  assert.equal(view.rds2.order, "rds2.on=0\nrds2.level.1=0.0\nrds2.level.2=0.0\nrds2.level.3=0.0\n");
  assert.ok(view.unsupported.includes("rds2"));
  assert.ok(!view.encoder_settings.includes("rds2"));
});

test("each carrier and all of them together stay within the limits", () => {
  assert.deepEqual(problems({ on: true, levels_khz: [3.5, 2, 0] }), []);
  assert.deepEqual(problems({ on: true, levels_khz: [3.5, 2, 0.1] }), ["rds2.levels_khz"]);
  assert.deepEqual(problems({ on: true, levels_khz: [3.6, 0, 0] }), ["rds2.levels_khz"]);
  assert.deepEqual(problems({ on: true, levels_khz: [0.25, 0, 0] }), ["rds2.levels_khz"]);
  assert.deepEqual(problems({ on: true, levels_khz: [1, 1] }), ["rds2.levels_khz"]);
  assert.deepEqual(problems({ on: 1, levels_khz: [0, 0, 0] }), ["rds2.on"]);
  assert.deepEqual(problems({ on: true, levels_khz: [0, 0, 0], file: "x" }), ["rds2"]);
  assert.equal(rds2View({ on: true, levels_khz: [1.5, 0, 2] }).total_khz, 5.5);
});

test("the plan is kept when a request leaves it out, and a preset does not hold it", () => {
  const set = parseRdsSettings({ ...DEFAULT_RDS, rds2: { on: true, levels_khz: [2, 0, 0] } });
  assert.ok("settings" in set);
  const { rds2: _left, ...without } = set.settings;
  const again = parseRdsSettings(without, set.settings);
  assert.ok("settings" in again);
  assert.deepEqual(again.settings.rds2, { on: true, levels_khz: [2, 0, 0] });
  const { enabled: _enabled, presets: _presets, timetable: _timetable, switches: _switches, ...content } = set.settings;
  const saved = parseRdsSettings({ ...DEFAULT_RDS, presets: [{ name: "a", settings: content }] });
  assert.ok("settings" in saved);
  assert.ok(!("rds2" in (saved.settings.presets[0]?.settings ?? {})));
});
