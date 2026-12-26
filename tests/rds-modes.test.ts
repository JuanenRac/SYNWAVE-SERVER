// =============================================================================
// SYNWAVE - tests/rds-modes.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The display modes, timed messages, presets and profiles of the RDS editor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RDS, parseRdsSettings, type RdsSettings } from "../src/rds.ts";
import { inForce, type Scheduled } from "../src/rdsModes.ts";
import { fillPlaceholders } from "../src/rdsPlaceholders.ts";
import { build, data, error, resource } from "./helpers.ts";

const settings = (changes: Partial<RdsSettings> = {}): RdsSettings => ({ ...DEFAULT_RDS, switches: { ...DEFAULT_RDS.switches, schedule: true, timetable: true, sources: true }, enabled: true, pi: "2C01", ps: "STATION", radiotext: "Text", ...changes });
type Bench = ReturnType<typeof build>;
const save = (bench: Bench, value: unknown) =>
  bench.post("/api/v1/rds/settings", "engineer", bench.command("engineer", "rds.settings", "rds", { base_revision: bench.system.rds.revision, settings: value }));
const problems = (value: unknown): string[] => {
  const parsed = parseRdsSettings(value);
  return "problems" in parsed ? parsed.problems.map((item) => item.field) : [];
};

test("a client that only knows the first fields keeps what was set up with the others", () => {
  const bench = build();
  const full = settings({ ps_mode: "frames", ps_frames: [{ enabled: true, text: "NEWS", seconds: 2, repeats: 1 }], sequence: ["0A", "2A"], rds_level: 0.05 });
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
    [{ rt_messages: [{ text: "A", by: "count", count: 0 }] }, "rt_messages[0].count"],
    [{ rt_messages: [{ text: "A", every: 11 }] }, "rt_messages[0].every"],
    [{ rt_messages: [{ text: "A", also: ["x".repeat(65)] }] }, "rt_messages[0].also[0]"],
    [{ rt_messages: [{ text: "A", from: "2030-02-02", until: "2030-02-01" }] }, "rt_messages[0].until"],
    [{ rt_clear: "yes" }, "rt_clear"], [{ frequency_mhz: 108 }, "frequency_mhz"], [{ station_language: "ja" }, "station_language"],
    [{ timetable: { default_preset: "missing" } }, "timetable.default_preset"],
    [{ schedule: [{ target: "ps", text: "A", days: [0], from: "07:00", to: "08:00", priority: 0 }] }, "schedule[0].days"],
    [{ schedule: [{ target: "ps", text: "A", days: [1], from: "07:00", to: "07:00", priority: 0 }] }, "schedule[0].to"],
    [{ sequence: ["0A"] }, "sequence"], [{ sequence: ["0A", "2A", "3A"] }, "sequence"], [{ rds_level: 0.07 }, "rds_level"],
    [{ presets: [{ name: "", settings: {} }] }, "presets[0].name"],
  ];
  for (const [change, field] of bad) assert.ok(problems({ ...settings(), ...change }).includes(field), JSON.stringify(change));
});

test("a preset never holds the switch, and its values are checked as the settings are", () => {
  const { enabled: _enabled, presets: _presets, timetable: _timetable, switches: _switches, ...kept } = settings();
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
  const when = { station: "Radio", timeZone: "UTC", instant: at("2000-01-01T23:05:00"), language: "es", synced: true, frequency: 101.5 } as const;
  assert.equal(fillPlaceholders("{station} {date} {time} {x}", when), "Radio 01-01 23:05 {x}");
  assert.equal(fillPlaceholders("{weekday} {wd} {day_month}", when), "SABADO SAB 1 ENE");
  // Summer time comes from the time zone.
  assert.equal(fillPlaceholders("{time}", { ...when, timeZone: "Europe/Madrid", instant: at("2000-07-01T10:00:00") }), "12:00");
  assert.equal(fillPlaceholders("{freq}|{freq_fm}|{freqfm}|{fm_freq}|{freq_mhz}", when), "101,5|101,5 FM|101,5FM|FM 101,5|101,5MHZ");
  assert.equal(fillPlaceholders("{freq_fm}", { ...when, language: "en" }), "101.5 FM");
  assert.equal(fillPlaceholders("{time}", { ...when, synced: false }), null);
  assert.equal(fillPlaceholders("{freq}", { ...when, frequency: null }), null);
  assert.equal(fillPlaceholders("{station}", { ...when, synced: false }), "Radio");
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

test("the frequency is the one of the transmitter or the one written, and without a synchronised clock no time is shown", () => {
  const bench = build({ SYNWAVE_CLOCK_SYNC_FILE: "/nowhere/synchronised" });
  save(bench, settings({ ps: "{freq}", radiotext: "{time}", unknown_text: "WAVE" }));
  let view = data(bench.get("/api/v1/rds"));
  const own = (view.frequency_mhz as number).toFixed(1);
  assert.equal(view.effective.ps, own);
  assert.equal(view.effective.radiotext, "WAVE");
  assert.equal(view.clock.synchronised, false);
  save(bench, settings({ ps: "{freq}", frequency_mhz: 99.3 }));
  view = data(bench.get("/api/v1/rds"));
  assert.equal(view.effective.ps, "99.3");
});

test("the timetable takes a preset, a date goes before the week and the override before all, and the PI stays", () => {
  const { enabled: _enabled, presets: _presets, timetable: _timetable, switches: _switches, ...kept } = settings();
  const preset = (name: string, ps: string) => ({ name, settings: { ...kept, ps, pi: "3D02" } });
  const slot = (name: string, changes: Record<string, unknown> = {}) => ({ preset: name, from: "22:00", to: "02:00", priority: 0, ...changes });
  const table = (changes: Record<string, unknown>) =>
    ({ week: [], dates: [], default_preset: "Day", override_preset: "", override_until: "", change_pi: false, ...changes });
  const bench = build();
  const show = (changes: Record<string, unknown>) => {
    const saved = save(bench, settings({ presets: [preset("Day", "DAY"), preset("Night", "NIGHT"), preset("Party", "PARTY")], timetable: table(changes) as never }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body.error));
    return data(bench.get("/api/v1/rds"));
  };
  // The bench starts at 2000-01-01 00:00 UTC, a Saturday: a slot of Friday night still holds.
  assert.equal(show({}).effective.ps, "DAY");
  const night = show({ week: [slot("Night", { days: [5] })] });
  assert.deepEqual([night.effective.ps, night.active], ["NIGHT", { preset: "Night", reason: "week" }]);
  assert.match(night.encoder_settings, /rds_pi = 2C01\n/);
  assert.equal(show({ week: [slot("Night", { days: [5] })], dates: [slot("Party", { date: "2000-01-02" })] }).active.reason, "week");
  assert.equal(show({ week: [slot("Night", { days: [5] })], dates: [slot("Party", { date: "2000-01-01", from: "00:00", to: "01:00" })] }).effective.ps, "PARTY");
  const forced = show({ override_preset: "Party", override_until: "2000-01-01T00:30", change_pi: true });
  assert.equal(forced.effective.ps, "PARTY");
  assert.match(forced.encoder_settings, /rds_pi = 3D02\n/);
  bench.advance(30 * 60_000);
  assert.equal(data(bench.get("/api/v1/rds")).effective.ps, "DAY");
});

test("what acts by itself starts off, and switching a feature off keeps what was set up", () => {
  assert.deepEqual([DEFAULT_RDS.switches.schedule, DEFAULT_RDS.switches.timetable, DEFAULT_RDS.switches.sources], [false, false, false]);
  const bench = build();
  const set = { station_name: "WAVE", ps: "{wd}", af: [98.1], sequence: ["0A", "2A"], schedule: [{ target: "ps" as const, text: "NIGHT", days: [6], from: "00:00", to: "06:00", priority: 0 }] };
  save(bench, settings(set));
  assert.equal(data(bench.get("/api/v1/rds")).effective.ps, "NIGHT");
  save(bench, settings({ ...set, switches: { ...DEFAULT_RDS.switches, placeholders: false, af: false, sequence: false } }));
  const off = data(bench.get("/api/v1/rds"));
  assert.equal(off.effective.ps, "{wd}");
  assert.match(off.encoder_settings, /rds_af = \n/);
  assert.doesNotMatch(off.encoder_settings, /rds_sequence/);
  assert.equal(off.settings.schedule.length, 1);
  assert.deepEqual(problems({ ...settings(), switches: { radio: true } }), ["switches"]);
});

test("each user keeps the profile of the editor, which grants nothing", () => {
  const bench = build();
  const choose = (role: "viewer" | "engineer", rds_profile: string) =>
    bench.post("/api/v1/preferences", role, bench.command(role, "preferences.write", "preferences", { changes: { rds_profile } }));
  assert.equal(data(bench.get("/api/v1/preferences")).preferences.rds_profile, "basic");
  assert.equal(resource(choose("viewer", "complete")).preferences.rds_profile, "complete");
  assert.equal(data(bench.get("/api/v1/preferences", "engineer")).preferences.rds_profile, "basic");
  assert.equal(resource(choose("viewer", "rds2")).preferences.rds_profile, "rds2");
  assert.equal(data(bench.get("/api/v1/rds")).settings.rds2.on, false);
  assert.equal(error(choose("viewer", "expert")).code, "INVALID_SCHEMA");
  const answer = bench.post("/api/v1/rds/settings", "viewer", bench.command("viewer", "rds.settings", "rds", { base_revision: 0, settings: settings() }));
  assert.equal(answer.status, 403);
});

test("a frame and a timed name may hold placeholders longer than what they stand for", () => {
  const frame = (text: string) => parseRdsSettings({ ...DEFAULT_RDS, ps_frames: [{ text, seconds: 2, repeats: 1 }] });
  for (const text of ["{station}", "{weekday}", "{day_month}", "{freq_fm}", "FM {freq}"]) assert.ok("settings" in frame(text), text);
  assert.ok("problems" in frame("TOO LONG FOR IT {wd}"));
  assert.ok("problems" in frame("123456789"));
});
