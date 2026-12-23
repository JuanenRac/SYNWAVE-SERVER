// =============================================================================
// SYNWAVE - tests/rds.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The RDS data: its checks, who may change it, what the programme in force gives
// it, the traffic announcement and the text for the encoder.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { airable, DEFAULT_RDS, type RdsSettings } from "../src/rds.ts";
import { build, data, error, resource } from "./helpers.ts";

const settings = (changes: Partial<RdsSettings> = {}): RdsSettings => ({
  ...DEFAULT_RDS, enabled: true, pi: "2C01", ps: "STATION", radiotext: "Our own text", pty: 10, tp: true, ...changes,
});

type Bench = ReturnType<typeof build>;
const save = (bench: Bench, value: unknown, base = bench.system.rds.revision) =>
  bench.post("/api/v1/rds/settings", "engineer", bench.command("engineer", "rds.settings", "rds", { base_revision: base, settings: value }));
const traffic = (bench: Bench, parameters: Record<string, unknown>, role: "operator" | "viewer" = "operator") =>
  bench.post("/api/v1/rds/traffic", role, bench.command(role, "rds.traffic", "rds", parameters));
const programme = (bench: Bench, changes: Record<string, unknown>) =>
  bench.post("/api/v1/programme/override", "operator", bench.command("operator", "programme.override", "programme", { changes }));
const view = (bench: Bench) => data(bench.get("/api/v1/rds"));
const line = (bench: Bench, key: string) => (view(bench).encoder_settings as string).split("\n").find((item) => item.startsWith(`${key} =`));

test("RDS starts switched off and empty, and says that no encoder takes it", () => {
  const bench = build();
  const start = view(bench);
  assert.equal(start.settings.enabled, false);
  assert.equal(start.encoder_connected, false);
  assert.equal(line(bench, "rds_enabled"), "rds_enabled = false");
  assert.equal(line(bench, "rds_pi"), undefined);
});

test("only a role that configures changes the settings, built on the revision in force", () => {
  const bench = build();
  for (const role of ["viewer", "operator", "service", "administrator"] as const) {
    const answer = bench.post("/api/v1/rds/settings", role, bench.command(role, "rds.settings", "rds", { base_revision: 0, settings: settings() }));
    assert.equal(answer.status, 403, role);
  }
  assert.equal(save(bench, settings()).status, 200);
  assert.equal(view(bench).revision, 1);
  assert.equal(error(save(bench, settings(), 0)).code, "STALE_REVISION");
});

test("what RDS cannot carry is refused whole", () => {
  const bench = build();
  const bad: Partial<Record<keyof RdsSettings, unknown>>[] = [
    { pi: "" }, { pi: "0000" }, { pi: "12345" }, { ps: "NINE CHAR" }, { ps: "Ñ" }, { ps: "a$b" }, { radiotext: "x".repeat(65) },
    { radiotext: "two\nlines" }, { pty: 32 }, { tp: "yes" }, { af: [87.5] }, { af: [98.15] }, { af: [98.1, 98.1] },
    { af: Array.from({ length: 26 }, (_, index) => 90 + index / 10) },
    { other_stations: [{ pi: "2C01", ps: "", pty: 0, tp: false, af: [] }] },
    { other_stations: [{ pi: "2C02", ps: "", pty: 0, tp: false, af: [], ta: true }] },
  ];
  for (const change of bad) {
    const answer = save(bench, { ...settings(), ...change });
    assert.equal(error(answer).code, "INVALID_SCHEMA", JSON.stringify(change));
    assert.ok(error(answer).details.problems.length > 0);
  }
  assert.equal(error(save(bench, { ...settings(), extra: 1 })).code, "INVALID_SCHEMA");
  assert.equal(view(bench).revision, 0);
});

test("the programme in force gives the name, the radio text and the traffic flag", () => {
  const bench = build();
  save(bench, settings());
  assert.deepEqual(view(bench).effective, { ps: "STATION", radiotext: "Our own text", ta: false, ta_source: "none", altered: [] });
  programme(bench, { short_label: "Mañana", radiotext: "Café — 5 $", announcements: ["road_traffic"] });
  assert.deepEqual(view(bench).effective,
    { ps: "Manana", radiotext: "Cafe - 5 ?", ta: true, ta_source: "programme", altered: ["short_label", "radiotext"] });
  assert.equal(line(bench, "rds_ps"), "rds_ps = Manana");
  assert.equal(line(bench, "rds_ta"), "rds_ta = true");
  // Not followed, only the settings count.
  save(bench, settings({ follow_programme: false }));
  assert.equal(view(bench).effective.ps, "STATION");
  assert.equal(view(bench).effective.ta, false);
});

test("a station that carries no traffic never raises the flag", () => {
  const bench = build();
  save(bench, settings({ tp: false }));
  programme(bench, { announcements: ["road_traffic"] });
  assert.equal(view(bench).effective.ta, false);
  assert.equal(error(traffic(bench, { on: true, minutes: 5 })).code, "INVALID_STATE");
});

test("a traffic announcement switched on by hand ends by itself", () => {
  const bench = build();
  save(bench, settings({ other_stations: [{ pi: "2c02", ps: "OTHER", pty: 1, tp: true, af: [99.9] }] }));
  assert.equal(traffic(bench, { on: true, minutes: 5 }, "viewer").status, 403);
  for (const bad of [{ on: true }, { on: true, minutes: 0 }, { on: true, minutes: 61 }, { on: "yes" }, { on: true, minutes: 5, station: "x" }]) {
    assert.equal(error(traffic(bench, bad)).code, "INVALID_SCHEMA", JSON.stringify(bad));
  }
  assert.equal(error(traffic(bench, { on: true, minutes: 5, station: "2C09" })).code, "INVALID_STATE");
  assert.equal(resource(traffic(bench, { on: true, minutes: 5 })).effective.ta_source, "manual");
  assert.equal(traffic(bench, { on: true, minutes: 10, station: "2c02" }).status, 200);
  assert.equal(line(bench, "rds_eon1_ta"), "rds_eon1_ta = true");
  assert.equal(view(bench).announcements.length, 2);
  bench.advance(5 * 60_000);
  assert.equal(view(bench).effective.ta, false);
  assert.equal(line(bench, "rds_eon1_ta"), "rds_eon1_ta = true");
  assert.equal(traffic(bench, { on: false, station: "2C02" }).status, 200);
  assert.deepEqual(view(bench).announcements, []);
  // Settings without the flag end an announcement in force.
  traffic(bench, { on: true, minutes: 5 });
  save(bench, settings({ tp: false }));
  save(bench, settings());
  assert.equal(view(bench).effective.ta, false);
});

test("the text for the encoder carries every setting and the local offset of the timetable", () => {
  const bench = build();
  save(bench, settings({
    ps: "MORNING", radiotext: "Now: the morning show", clock_time: true, af: [98.1, 101.3, 104],
    other_stations: [{ pi: "2C02", ps: "OTHER", pty: 1, tp: true, af: [99.9] }],
  }));
  const zone = { time_zone: "Europe/Madrid", defaults: {}, weekly: [], events: [] };
  bench.post("/api/v1/programme/timetable", "engineer",
    bench.command("engineer", "programme.timetable", "programme", { base_revision: 0, timetable: zone }));
  assert.equal(view(bench).encoder_settings, [
    "rds_enabled = true", "rds_pi = 2C01", "rds_ps = MORNING", "rds_radiotext = Now: the morning show", "rds_pty = 10", "rds_tp = true",
    "rds_ta = false", "rds_music = true", "rds_af = 98.1,101.3,104.0", "rds_ct = true", "rds_ct_offset = 2", "rds_eon1_pi = 2C02",
    "rds_eon1_ps = OTHER", "rds_eon1_pty = 1", "rds_eon1_tp = true", "rds_eon1_ta = false", "rds_eon1_af = 99.9", "",
  ].join("\n"));
  assert.equal((bench.get("/api/v1/transmitter").body.data as { transmit: string }).transmit, "inhibited");
});

test("the settings outlive a restart, an announcement does not, and a damaged file is kept aside", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-rds-"));
  try {
    const first = build({ SYNWAVE_DATA_DIR: folder });
    save(first, settings());
    traffic(first, { on: true, minutes: 30 });
    const again = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(view(again).settings.ps, "STATION");
    assert.equal(view(again).revision, 1);
    assert.deepEqual(view(again).announcements, []);
    writeFileSync(join(folder, "rds.json"), "{\"version\":9}");
    const damaged = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(view(damaged).settings.pi, "");
    assert.ok([...damaged.system.alarms.values()].some((alarm) => alarm.code === "STATE_NOT_RESTORED"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a text of the programme becomes characters that are the same in RDS", () => {
  assert.equal(airable("Niño’s “set”…", 64), "Nino's \"set\"...");
  assert.equal(airable("Straße ß 日本", 64), "Strasse ss ??");
  assert.equal(airable("  padded  ", 8), "padded");
  assert.equal(airable("a^b~c`d$e", 64), "a?b?c?d?e");
  assert.equal(airable("{ok} [1] | \\ _", 64), "{ok} [1] | \\ _");
});
