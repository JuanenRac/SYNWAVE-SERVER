// =============================================================================
// SYNWAVE - tests/grid.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Accounts } from "../src/accounts.ts";
import { createSynwaveServer } from "../src/app.ts";
import { makeBackup, restoreBackup } from "../src/backup.ts";
import { EMPTY_GRID, parseGrid, type Grid } from "../src/grid.ts";
import { importGrid } from "../src/gridImport.ts";
import type { Role } from "../src/shared.ts";
import type { AddressInfo } from "node:net";
import { build, removeFolder, TOKENS } from "./helpers.ts";

// The clock of the tests starts on Saturday 2000-01-01 at 00:00 UTC.
const HOUR = 3_600_000;
const slot = (id: string, start: string, end: string, changes: object, more = {}) => ({
  id, name: id, enabled: true, priority: 0, days: [1, 2, 3, 4, 5, 6, 7], start, end, changes, ...more,
});
const grid = (more: Partial<Record<keyof Grid, unknown>>) => ({ ...EMPTY_GRID, enabled: true, ...more });
const ANY = { presets: ["night", "day"], limit: null };
const put = (bench: ReturnType<typeof build>, value: unknown) =>
  bench.system.grid.replace(bench.system.grid.revision, value, { presets: bench.system.rds.settings.presets.map((item) => item.name), limit: bench.system.power.limit });

const rdsSettings = (bench: ReturnType<typeof build>, more: object) => {
  const { rds } = bench.system;
  rds.replace(rds.revision, { ...rds.settings, pi: "E123", ps: "STATION", ...more });
};
const preset = (bench: ReturnType<typeof build>, name: string, ps: string) => {
  const { enabled: _e, presets: _p, timetable: _t, switches: _s, rds2: _r, ...rest } = bench.system.rds.settings;
  return { name, settings: { ...rest, ps } };
};

test("it is off from the factory and changes nothing", () => {
  const bench = build();
  bench.advance(1000);
  assert.equal(bench.system.grid.grid.enabled, false);
  assert.equal(bench.system.grid.power(), null);
  assert.deepEqual(bench.system.grid.rds(), {});
  assert.deepEqual(bench.system.programme.view().programme, {});
  assert.equal(bench.system.power.view().reason, "off");
  put(bench, { ...grid({ defaults: { radiotext: "Not shown", level_db: -30 } }), enabled: false });
  bench.advance(1000);
  assert.deepEqual(bench.system.programme.view().programme, {});
  assert.equal(bench.system.power.cap(), null);
});

test("one slot drives the programme, the RDS and the level, and leaves them when it ends", () => {
  const bench = build();
  rdsSettings(bench, {});
  rdsSettings(bench, { presets: [preset(bench, "night", "NIGHT")] });
  put(bench, grid({
    week: [slot("morning", "00:00", "02:00", {
      radiotext: "Good morning", audio_source: "studio-a", announcements: ["news"], rds_preset: "night", level_db: -9,
    })],
  }));
  bench.advance(1000);
  const programme = bench.system.programme.view();
  assert.equal(programme.programme.radiotext, "Good morning");
  assert.equal(programme.programme.audio_source, "studio-a");
  assert.equal(programme.sources.radiotext, "grid:morning");
  assert.deepEqual(programme.entries, [{ id: "grid:morning", name: "morning" }]);
  assert.equal(programme.next?.at_utc, "2000-01-01T02:00:00.000Z");
  const rds = bench.system.rds.view();
  assert.equal(rds.effective.ps, "NIGHT");
  assert.equal(rds.effective.radiotext, "Good morning");
  assert.deepEqual(rds.active, { preset: "night", reason: "week" });
  assert.equal(bench.system.power.view().reason, "grid");
  assert.equal(bench.system.power.cap(), -9);
  bench.advance(3 * HOUR);
  assert.deepEqual(bench.system.programme.view().programme, {});
  assert.equal(bench.system.rds.view().effective.ps, "STATION");
  assert.equal(bench.system.power.cap(), null);
});

test("holidays take their own column, or the day they are given, and dated events go before the week", () => {
  const bench = build();
  const week = [
    slot("saturday", "00:00", "24:00", { radiotext: "Saturday" }, { days: [6] }),
    slot("sunday", "00:00", "24:00", { radiotext: "Sunday" }, { days: [7] }),
    slot("feast", "00:00", "24:00", { radiotext: "Holiday" }, { days: [8] }),
  ];
  const now = () => bench.system.grid.at(bench.clock.wall().getTime()).changes.radiotext;
  put(bench, grid({ week }));
  assert.equal(now(), "Saturday");
  put(bench, grid({ week, holidays: [{ date: "01-01", name: "New year" }] }));
  assert.equal(now(), "Holiday");
  assert.equal(bench.system.grid.view([]).holiday, "New year");
  // A date with the year goes before the yearly one.
  put(bench, grid({ week, holidays: [{ date: "01-01", name: "New year" }, { date: "2000-01-01", name: "This one", as: 7 }] }));
  assert.equal(now(), "Sunday");
  put(bench, grid({
    week, events: [{ id: "special", name: "Special", start: "2000-01-01T00:00", end: "2000-01-02T00:00", changes: { radiotext: "Event" } }],
  }));
  assert.equal(now(), "Event");
});

test("of two slots the higher priority wins, then the first; a slot past midnight belongs to the day it starts", () => {
  const bench = build();
  const texts = () => bench.system.grid.at(bench.clock.wall().getTime()).changes;
  put(bench, grid({ week: [slot("a", "00:00", "03:00", { radiotext: "A", dls: "a" }), slot("b", "00:00", "03:00", { radiotext: "B" })] }));
  assert.equal(texts().radiotext, "A");
  put(bench, grid({ week: [slot("a", "00:00", "03:00", { radiotext: "A", dls: "a" }), slot("b", "00:00", "03:00", { radiotext: "B" }, { priority: 1 })] }));
  assert.equal(texts().radiotext, "B");
  assert.equal(texts().dls, "a");
  // 00:00 on Saturday is still the Friday slot.
  put(bench, grid({ week: [slot("late", "23:00", "02:00", { radiotext: "Friday night" }, { days: [5] })] }));
  assert.equal(texts().radiotext, "Friday night");
});

test("the manual overrides of the earlier timetables go before the grid", () => {
  const bench = build();
  rdsSettings(bench, {});
  rdsSettings(bench, { presets: [preset(bench, "night", "NIGHT"), preset(bench, "day", "DAY")] });
  rdsSettings(bench, {
    switches: { ...bench.system.rds.settings.switches, timetable: true },
    timetable: { ...bench.system.rds.settings.timetable, override_preset: "day", override_until: "2000-01-01T01:00" },
  });
  put(bench, grid({ defaults: { rds_preset: "night", radiotext: "Grid", level_db: -20 } }));
  bench.system.programme.force("someone", { radiotext: "By hand" }, undefined);
  bench.system.power.replace(0, { enabled: true, week: [], dates: [], default_level_db: -6, override_level_db: -3, override_until: "2000-01-01T01:00", ramp_seconds: 0 });
  bench.advance(1000);
  assert.equal(bench.system.programme.view().programme.radiotext, "By hand");
  assert.equal(bench.system.rds.view().effective.ps, "DAY");
  assert.equal(bench.system.power.cap(), -3);
  bench.advance(2 * HOUR);
  assert.equal(bench.system.rds.view().effective.ps, "NIGHT");
  assert.equal(bench.system.power.cap(), -20);
});

test("a timed RDS text of the grid goes before the timed messages", () => {
  const bench = build();
  rdsSettings(bench, {
    switches: { ...bench.system.rds.settings.switches, schedule: true },
    schedule: [{ target: "radiotext", text: "Timed message", days: [6], from: "00:00", to: "23:00", priority: 9 }],
  });
  assert.equal(bench.system.rds.view().effective.radiotext, "Timed message");
  put(bench, grid({ defaults: { rds_radiotext: "From the grid", rds_ps: "GRID" } }));
  const { effective } = bench.system.rds.view();
  assert.equal(effective.radiotext, "From the grid");
  assert.equal(effective.ps, "GRID");
});

test("a grid that is not right is refused whole", () => {
  for (const bad of [
    { extra: 1 }, { ramp_seconds: 601 }, { defaults: { frequency: 1 } }, { defaults: { rds_preset: "unknown" } }, { defaults: { level_db: 1 } },
    { week: [slot("a", "10:00", "10:00", { dls: "x" })] }, { week: [slot("a", "10:00", "11:00", {})] },
    { week: [slot("a", "10:00", "11:00", { dls: "x" }, { days: [9] })] }, { holidays: [{ date: "02-30", name: "No" }] },
    { week: [slot("a", "10:00", "11:00", { dls: "x" })], events: [{ id: "a", name: "a", start: "2030-01-01T00:00", end: "2030-01-01T01:00", changes: { dls: "x" } }] },
  ]) assert.throws(() => parseGrid(grid(bad), ANY), /not valid/, JSON.stringify(bad));
  assert.throws(() => parseGrid(grid({ defaults: { level_db: -5 } }), { presets: [], limit: -10 }), /not valid/);
  assert.doesNotThrow(() => parseGrid(grid({ holidays: [{ date: "02-29", name: "Leap" }] }), ANY));
  const bench = build();
  assert.throws(() => bench.system.grid.replace(3, EMPTY_GRID, ANY), /older/);
});

test("it is kept across a restart, a damaged file is set aside and a backup carries it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-grid-"));
  try {
    const first = build({ SYNWAVE_DATA_DIR: folder });
    put(first, grid({ defaults: { radiotext: "Kept" } }));
    const second = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(second.system.grid.revision, 1);
    assert.equal(second.system.programme.view().programme.radiotext, "Kept");
    const accounts = new Accounts(second.system.config, second.system.clock, []);
    const backup = await makeBackup(second.system, accounts, "a long passphrase for the test");
    put(second, grid({ defaults: { radiotext: "Changed" } }));
    await restoreBackup(second.system, accounts, "a long passphrase for the test", backup, true);
    assert.equal(second.system.programme.view().programme.radiotext, "Kept");
    second.system.closeDatabase();
    writeFileSync(join(folder, "grid.json"), "{\"version\":9}");
    const third = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(third.system.grid.loadFailed, true);
    assert.equal(third.system.grid.grid.enabled, false);
  } finally {
    removeFolder(folder);
  }
});

test("the proposal from the earlier timetables gives the same at every hour and changes none of them", () => {
  const bench = build();
  rdsSettings(bench, {});
  rdsSettings(bench, { presets: [preset(bench, "night", "NIGHT"), preset(bench, "day", "DAY")] });
  rdsSettings(bench, {
    switches: { ...bench.system.rds.settings.switches, timetable: true, schedule: true },
    timetable: {
      week: [{ preset: "night", from: "22:00", to: "06:00", priority: 0, days: [1, 2, 3, 4, 5, 6, 7] }],
      dates: [{ preset: "day", from: "23:00", to: "01:00", priority: 0, date: "2000-01-02" }],
      default_preset: "day", override_preset: "", override_until: "", change_pi: false,
    },
    schedule: [{ target: "radiotext", text: "Lunch", days: [6, 7], from: "13:00", to: "14:00", priority: 0 }],
  });
  bench.system.programme.replace(0, {
    time_zone: "UTC", defaults: { radiotext: "Default" },
    weekly: [{ id: "show", name: "Show", days: [6], start: "09:00", end: "11:00", changes: { radiotext: "Show", audio_source: "studio-a" } }],
    events: [{ id: "once", name: "Once", start: "2000-01-02T09:00", end: "2000-01-02T10:00", changes: { radiotext: "Once" } }],
  });
  bench.system.power.replace(0, {
    enabled: true, week: [{ enabled: true, level_db: -12, from: "22:00", to: "07:00", priority: 0, days: [1, 2, 3, 4, 5, 6, 7] }],
    dates: [], default_level_db: -3, override_level_db: null, override_until: "", ramp_seconds: 0,
  });
  const before = JSON.stringify([bench.system.programme.document(), bench.system.rds.document(), bench.system.power.view().timetable]);
  const shot = () => ({
    programme: bench.system.programme.view().programme, rds: bench.system.rds.view().effective,
    preset: bench.system.rds.view().active.preset, level: bench.system.power.cap(),
  });
  const hours: ReturnType<typeof shot>[] = [];
  const other = build();
  other.system.rds.restore(bench.system.rds.document());
  other.system.programme.restore(bench.system.programme.document());
  const proposal = importGrid({
    programme: bench.system.programme.timetable, override: false, rds: bench.system.rds.settings, power: bench.system.power.view().timetable,
  });
  // With presets taken by time, the timed messages stay where they are and go on working.
  assert.deepEqual(proposal.left_out.map((item) => item.from), ["rds_schedule"]);
  assert.equal(proposal.grid.enabled, false);
  for (let i = 0; i < 60; i += 1) {
    bench.advance(HOUR);
    hours.push(shot());
  }
  assert.equal(JSON.stringify([bench.system.programme.document(), bench.system.rds.document(), bench.system.power.view().timetable]), before);
  // Only the grid: the earlier timetables of the second station are empty or off.
  const { rds, programme } = other.system;
  rds.replace(rds.revision, { ...rds.settings, switches: { ...rds.settings.switches, timetable: false } });
  programme.replace(programme.revision, { time_zone: "UTC" });
  put(other, { ...proposal.grid, enabled: true });
  for (let i = 0; i < 60; i += 1) {
    other.advance(HOUR);
    const got = { programme: other.system.programme.view().programme, rds: other.system.rds.view().effective, preset: other.system.rds.view().active.preset, level: other.system.power.cap() };
    assert.deepEqual(got, hours[i], other.clock.wall().toISOString());
  }
});

test("without presets taken by time, the timed messages come into the proposal", () => {
  const bench = build();
  rdsSettings(bench, {
    switches: { ...bench.system.rds.settings.switches, schedule: true },
    schedule: [{ target: "radiotext", text: "Lunch", days: [6], from: "00:00", to: "02:00", priority: 3 }],
  });
  const { grid: proposed, left_out } = importGrid({
    programme: bench.system.programme.timetable, override: true, rds: bench.system.rds.settings, power: bench.system.power.view().timetable,
  });
  assert.deepEqual(left_out.map((item) => item.from), ["programme"]);
  assert.deepEqual(proposed.week.map((entry) => [entry.changes.rds_radiotext, entry.priority, entry.enabled]), [["Lunch", 3, true]]);
});

test("the routes: every role that reads looks, only the role that configures changes, and each order is audited", async () => {
  const bench = build();
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/grid`;
  const call = (path: string, role: Role, body?: unknown) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Bearer ${TOKENS[role]}`, "Content-Type": "application/json" },
  });
  try {
    assert.equal((await call("", "viewer")).status, 200);
    assert.equal((await call("/import", "viewer")).status, 200);
    assert.equal((await call("", "viewer", { base_revision: 0, grid: EMPTY_GRID })).status, 403);
    assert.equal((await call("", "engineer", { base_revision: 0, grid: grid({ ramp_seconds: -1 }) })).status, 400);
    const long = Array.from({ length: 150 }, (_, i) => slot(`s${i}`, "10:00", "11:00", { radiotext: "x".repeat(64) }));
    assert.equal((await call("", "engineer", { base_revision: 0, grid: grid({ week: long }) })).status, 200);
    assert.equal((await call("", "engineer", { base_revision: 0, grid: EMPTY_GRID })).status, 409);
    const preview = await call("/preview?days=2", "viewer");
    const data = ((await preview.json()) as { data: { changes: unknown[]; simulated: boolean } }).data;
    assert.equal(preview.status, 200);
    assert.ok(data.changes.length > 0 && data.simulated);
    assert.equal((await call("/preview?days=32", "viewer")).status, 400);
    assert.equal((await call("/preview?from=yesterday", "viewer")).status, 400);
    assert.ok(JSON.stringify(bench.system.audit).includes("grid.write"));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
