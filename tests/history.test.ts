// =============================================================================
// SYNWAVE - tests/history.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The history of the readings: kept on disk, asked for by time and exported as CSV.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { build, data, error, removeFolder } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-history-"));
  folders.push(made);
  return made;
};
after(() => folders.forEach((item) => removeFolder(item)));

const range = "from=2000-01-01T00:00:00Z&to=2000-01-01T01:00:00Z";
const series = (bench: ReturnType<typeof build>, extra = "") =>
  data(bench.get(`/api/v1/history?metric_id=thermal.board_temperature&${range}${extra}`));

test("a line is kept each interval, survives a restart and says it is simulated", () => {
  const dataDir = folder();
  const bench = build({ SYNWAVE_DATA_DIR: dataDir });
  for (let index = 0; index < 60; index += 1) bench.advance(1000);
  const first = series(bench);
  assert.equal(first.origin, "SIMULATED");
  assert.equal(first.unit, "degC");
  assert.equal(first.points.length, 7);
  assert.equal(first.thinned, false);
  assert.ok(first.points.every((point: { value: number }) => point.value > 30));
  assert.equal(series(build({ SYNWAVE_DATA_DIR: dataDir })).points.length, 8, "the earlier lines and the one of the new start");
});

test("a long range is gathered with its mean, minimum and maximum", () => {
  const bench = build({ SYNWAVE_HISTORY_INTERVAL_MS: "1000" });
  for (let index = 0; index < 100; index += 1) bench.advance(1000);
  const answer = series(bench, "&limit=10");
  assert.equal(answer.thinned, true);
  assert.ok(answer.points.length <= 10);
  for (const point of answer.points) assert.ok(point.min <= point.value && point.value <= point.max);
});

test("a figure that was not valid is null, and a damaged line is passed over", () => {
  const dataDir = folder();
  const bench = build({ SYNWAVE_DATA_DIR: dataDir });
  appendFileSync(join(dataDir, "history", "2000-01-01.jsonl"), '{"t":1,"v":[\n');
  bench.fault("link_lost");
  bench.advance(20_000);
  const values = series(bench).points.map((point: { value: number | null }) => point.value);
  assert.equal(values.length, 2);
  assert.notEqual(values[0], null);
  assert.equal(values[1], null);
});

test("days older than the limit are removed when a new day starts", () => {
  const dataDir = folder();
  const bench = build({ SYNWAVE_DATA_DIR: dataDir, SYNWAVE_HISTORY_DAYS: "2" });
  writeFileSync(join(dataDir, "history", "1999-12-01.jsonl"), "");
  bench.advance(86_400_000);
  assert.deepEqual(readdirSync(join(dataDir, "history")).sort(), ["2000-01-01.jsonl", "2000-01-02.jsonl"]);
});

test("the export is CSV of what was asked, with the origin on every row", () => {
  const bench = build();
  bench.advance(10_000);
  const answer = data(bench.get(`/api/v1/history/export?metric_id=fans.speed%232,thermal.board_temperature&${range}`));
  const lines = answer.csv.trim().split("\r\n");
  assert.equal(lines[0], "timestamp_utc,metric_id,instance,value,unit,origin");
  assert.equal(lines.length, 5);
  assert.equal(answer.rows, 4);
  assert.ok(lines.slice(1).every((line: string) => line.endsWith(",SIMULATED")));
  assert.equal(data(bench.get(`/api/v1/history/export?${range}`)).rows > 100, true);
});

test("what is not a real query is refused", () => {
  const bench = build();
  for (const url of [
    "/api/v1/history", "/api/v1/history?metric_id=../x", "/api/v1/history?metric_id=fans.speed&limit=0",
    "/api/v1/history?metric_id=fans.speed&from=yesterday", `/api/v1/history?metric_id=fans.speed&to=2000-01-01T00:00:00Z&from=2000-02-01T00:00:00Z`,
  ]) assert.equal(error(bench.get(url)).code, "INVALID_SCHEMA", url);
  assert.equal(error(bench.get("/api/v1/history?metric_id=no.such")).code, "NOT_FOUND");
  assert.equal(error(bench.get("/api/v1/history/export?metric_id=no.such")).code, "NOT_FOUND");
});

test("the days kept are raised only as far as the disk has room, and always lowered", () => {
  const bench = build({ SYNWAVE_DATA_DIR: folder() });
  const view = () => data(bench.get("/api/v1/settings"));
  assert.equal(data(build().get("/api/v1/settings")).history_space, null, "without a data folder");
  bench.advance(1000);
  const perDay = view().history_space.bytes_per_day as number;
  assert.ok(perDay > 0 && view().history_space.used_bytes > 0);
  // A disk with a tenth kept free and room for about forty days.
  bench.system.history.disk = () => ({ total_bytes: perDay * 100, free_bytes: perDay * 50 });
  const room = view().history_space.days_max as number;
  assert.ok(room >= 39 && room <= 40, String(room));
  const write = (days: number) => bench.post("/api/v1/settings", "engineer",
    bench.command("engineer", "settings.write", "settings", { base_generation: bench.system.generation, changes: { "system.history_days": days } }));
  const refused = write(200);
  assert.equal(refused.status, 409);
  assert.equal(error(refused).details.errors[0].reason, `the disk has room for at most ${room} days`);
  assert.equal(view().values["system.history_days"], 1);
  assert.equal(write(room).status, 200);
  // The disk fills up: what was accepted stays, and fewer days are still accepted.
  bench.system.history.disk = () => ({ total_bytes: perDay * 100, free_bytes: 0 });
  assert.equal(view().history_space.days_max, 1);
  assert.equal(write(7).status, 200);
  assert.equal(write(8).status, 409);
});

test("24 hours are kept from the factory, and an installation that already held more keeps 30 days", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-keep-"));
  try {
    const fresh = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(data(fresh.get("/api/v1/settings")).values["system.history_days"], 1);
    for (const day of ["1999-12-01", "1999-12-02", "1999-12-03"]) writeFileSync(join(folder, "history", `${day}.jsonl`), "");
    const upgraded = build({ SYNWAVE_DATA_DIR: folder });
    assert.equal(data(upgraded.get("/api/v1/settings")).values["system.history_days"], 30);
    const chosen = build({ SYNWAVE_DATA_DIR: folder, SYNWAVE_HISTORY_DAYS: "5" });
    assert.equal(data(chosen.get("/api/v1/settings")).values["system.history_days"], 1);
  } finally {
    removeFolder(folder);
  }
});
