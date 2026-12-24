// =============================================================================
// SYNWAVE - tests/rds-modes.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The display modes, timed messages, presets and profiles of the RDS editor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RDS, parseRdsSettings, type RdsSettings } from "../src/rds.ts";
import { fillPlaceholders, inForce, type Scheduled } from "../src/rdsModes.ts";
import { build, data, error, resource } from "./helpers.ts";

const settings = (changes: Partial<RdsSettings> = {}): RdsSettings => ({ ...DEFAULT_RDS, enabled: true, pi: "2C01", ps: "STATION", radiotext: "Text", ...changes });
type Bench = ReturnType<typeof build>;
const save = (bench: Bench, value: unknown) =>
  bench.post("/api/v1/rds/settings", "engineer", bench.command("engineer", "rds.settings", "rds", { base_revision: bench.system.rds.revision, settings: value }));
const problems = (value: unknown): string[] => {
  const parsed = parseRdsSettings(value);
  return "problems" in parsed ? parsed.problems.map((item) => item.field) : [];
};

test("a client that only knows the first fields keeps what was set up with the others", () => {
  const bench = build();
  const full = settings({ ps_mode: "frames", ps_frames: [{ text: "NEWS", seconds: 2, repeats: 1 }], sequence: ["0A", "2A"], rds_level: 0.05 });
  assert.equal(save(bench, full).status, 200);
  const first = ["enabled", "pi", "ps", "radiotext", "pty", "tp", "music", "clock_time", "af", "follow_programme", "other_stations"];
  const old = Object.fromEntries(Object.entries(full).filter(([key]) => first.includes(key)));
  assert.equal(save(bench, { ...old, ps: "OTHER" }).status, 200);
  const now = data(bench.get("/api/v1/rds"));
  assert.deepEqual(now.settings, { ...full, ps: "OTHER" });
  assert.match(now.encoder_settings, /rds_level = 0\.05\nrds_sequence = 0A,2A\n/);
  assert.ok(now.unsupported.includes("ps_modes"));
});

test("modes, messages, sequences and levels are checked", () => {
  const bad: [Record<string, unknown>, string][] = [
    [{ ps_mode: "wave" }, "ps_mode"], [{ ps_align: "top" }, "ps_align"], [{ ps_step: 9 }, "ps_step"], [{ ps_seconds: 0.2 }, "ps_seconds"],
    [{ ps_frames: [{ text: "NINE CHAR", seconds: 2, repeats: 1 }] }, "ps_frames[0].text"],
    [{ ps_frames: [{ text: "A", seconds: 2, repeats: 17 }] }, "ps_frames[0].repeats"],
    [{ rt_messages: [{ text: "A", seconds: 1 }] }, "rt_messages[0].seconds"],
    [{ schedule: [{ target: "ps", text: "A", days: [0], from: "07:00", to: "08:00", priority: 0 }] }, "schedule[0].days"],
    [{ schedule: [{ target: "ps", text: "A", days: [1], from: "07:00", to: "07:00", priority: 0 }] }, "schedule[0].to"],
    [{ sequence: ["0A"] }, "sequence"], [{ sequence: ["0A", "2A", "3A"] }, "sequence"], [{ rds_level: 0.07 }, "rds_level"],
    [{ presets: [{ name: "", settings: {} }] }, "presets[0].name"],
  ];
  for (const [change, field] of bad) assert.ok(problems({ ...settings(), ...change }).includes(field), JSON.stringify(change));
});

test("a preset never holds the switch, and its values are checked as the settings are", () => {
  const { enabled: _enabled, presets: _presets, ...kept } = settings();
  assert.deepEqual(problems(settings({ presets: [{ name: "Morning", settings: kept }] })), []);
  assert.deepEqual(problems(settings({ presets: [{ name: "a", settings: { ...kept, enabled: true } as never }] })), ["presets[0].settings"]);
  assert.deepEqual(problems(settings({ presets: [{ name: "a", settings: { ...kept, pty: 40 } }] })), ["presets[0].pty"]);
  assert.deepEqual(problems(settings({ presets: [{ name: "a", settings: kept }, { name: "a", settings: kept }] })), ["presets[1].name"]);
});

test("the timed message of highest priority is shown, also past midnight", () => {
  const entry = (changes: Partial<Scheduled>): Scheduled => ({ target: "ps", text: "A", days: [6], from: "22:00", to: "02:00", priority: 0, ...changes });
  // 2000-01-01 is a Saturday.
  const at = (text: string) => Date.parse(`${text}Z`);
  assert.equal(inForce([entry({})], "ps", "UTC", at("2000-01-01T23:00:00"))?.text, "A");
  assert.equal(inForce([entry({})], "ps", "UTC", at("2000-01-02T01:59:00"))?.text, "A");
  assert.equal(inForce([entry({})], "ps", "UTC", at("2000-01-02T02:00:00")), undefined);
  assert.equal(inForce([entry({}), entry({ text: "B", priority: 5 })], "ps", "UTC", at("2000-01-01T23:00:00"))?.text, "B");
  assert.equal(inForce([entry({})], "radiotext", "UTC", at("2000-01-01T23:00:00")), undefined);
  assert.equal(fillPlaceholders("{station} {date} {time} {x}", "Radio", "UTC", at("2000-01-01T23:05:00")), "Radio 01-01 23:05 {x}");
});

test("the values the encoder would take come from the timed message and the placeholders", () => {
  const bench = build();
  save(bench, settings({
    station_name: "WAVE", radiotext: "{station} {time}",
    schedule: [{ target: "ps", text: "NIGHT", days: [6], from: "00:00", to: "06:00", priority: 1 }],
  }));
  const view = data(bench.get("/api/v1/rds"));
  assert.equal(view.effective.ps, "NIGHT");
  assert.deepEqual(view.effective.scheduled, ["ps"]);
  assert.equal(view.effective.radiotext, "WAVE 00:00");
});

test("each user keeps the profile of the editor, which grants nothing", () => {
  const bench = build();
  const choose = (role: "viewer" | "engineer", rds_profile: string) =>
    bench.post("/api/v1/preferences", role, bench.command(role, "preferences.write", "preferences", { changes: { rds_profile } }));
  assert.equal(data(bench.get("/api/v1/preferences")).preferences.rds_profile, "basic");
  assert.equal(resource(choose("viewer", "complete")).preferences.rds_profile, "complete");
  assert.equal(data(bench.get("/api/v1/preferences", "engineer")).preferences.rds_profile, "basic");
  assert.equal(error(choose("viewer", "expert")).code, "INVALID_SCHEMA");
  const answer = bench.post("/api/v1/rds/settings", "viewer", bench.command("viewer", "rds.settings", "rds", { base_revision: 0, settings: settings() }));
  assert.equal(answer.status, 403);
});
