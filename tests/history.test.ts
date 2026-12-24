// =============================================================================
// SYNWAVE - tests/history.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The history of the readings: kept on disk, asked for by time and exported as CSV.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { build, data, error } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "synwave-history-"));
  folders.push(made);
  return made;
};
after(() => folders.forEach((item) => rmSync(item, { recursive: true, force: true })));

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
