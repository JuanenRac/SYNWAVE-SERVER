// =============================================================================
// SYNWAVE - tests/service.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { readBackup, restoreBackup } from "../src/backup.ts";
import { build, data, error, resource, TOKENS } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-service-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const PASSPHRASE = "a passphrase of the test";

const prefer = (bench: ReturnType<typeof build>, role: "viewer" | "operator", changes: unknown) =>
  bench.post("/api/v1/preferences", role, bench.command(role, "preferences.write", "preferences", { changes }));

test("each user keeps their own preferences, over a restart", () => {
  const env = { SYNWAVE_DATA_DIR: join(folder, "prefs") };
  const bench = build(env);
  assert.equal(data(bench.get("/api/v1/preferences")).preferences.language, "en");
  assert.equal(resource(prefer(bench, "viewer", { language: "es", theme: "dark" })).preferences.theme, "dark");
  assert.equal(data(bench.get("/api/v1/preferences", "operator")).preferences.language, "en");
  for (const changes of [undefined, {}, { language: "xx" }, { colour: "red" }, "es"]) {
    assert.equal(error(prefer(bench, "viewer", changes)).code, "INVALID_SCHEMA");
  }
  assert.equal(data(build(env).get("/api/v1/preferences")).preferences.language, "es");
});

test("the report of a month counts what is kept and says when nothing is", () => {
  const bench = build({ SYNWAVE_SIM_CARRIER: "1", SYNWAVE_HISTORY_INTERVAL_MS: "1000" });
  for (let step = 0; step < 4; step += 1) bench.advance(1000);
  bench.advance(60_000);
  bench.fault("critical_fault");
  bench.advance(1000);
  const report = data(bench.get("/api/v1/reports/monthly?month=2000-01"));
  assert.equal(report.simulated, true);
  assert.equal(report.complete, false);
  assert.equal(report.readings.origin, "SIMULATED");
  assert.equal(report.readings.interruptions, 1);
  assert.ok(report.readings.samples >= 5 && report.readings.on_air_hours >= 0);
  assert.equal(report.alarms.by_code.SIM_CRITICAL_FAULT, 1);
  const empty = data(bench.get("/api/v1/reports/monthly?month=2000-02"));
  assert.equal(empty.readings.samples, 0);
  assert.equal(empty.readings.on_air_hours, null);
  for (const month of ["2000-13", "2000", "x"]) assert.equal(bench.get(`/api/v1/reports/monthly?month=${month}`).status, 400);
});

test("the preflight says what blocks and what nobody can tell, and never that it can arm", () => {
  const bench = build();
  const view = data(bench.get("/api/v1/preflight"));
  const results = () => Object.fromEntries(data(bench.get("/api/v1/preflight")).checks.map((check: { id: string; result: string }) => [check.id, check.result]));
  assert.equal(view.can_arm, false);
  assert.equal(view.ready, false);
  assert.equal(results().NO_LATCHED_FAULT, "PASS");
  assert.equal(results().PA_READY, "NOT_EVALUATED");
  assert.equal(results().SCHEDULED_BACKUP, "NOT_APPLICABLE");
  bench.fault("critical_fault");
  bench.advance(1000);
  assert.equal(results().NO_LATCHED_FAULT, "BLOCK");
  assert.equal(results().NO_CRITICAL_ALARM, "BLOCK");
});

test("a backup is made by itself, can be rehearsed and restores on a new unit", async () => {
  const target = join(folder, "mounted");
  const file = join(folder, "passphrase");
  writeFileSync(file, `${PASSPHRASE}\n`);
  const env = {
    SYNWAVE_DATA_DIR: join(folder, "unit"), SYNWAVE_BACKUP_DIR: target, SYNWAVE_BACKUP_PASSPHRASE_FILE: file,
    SYNWAVE_BACKUP_HOURS: "1", SYNWAVE_BACKUP_KEEP: "2",
  };
  const bench = build(env);
  prefer(bench, "viewer", { language: "pt" });
  // The disk is not mounted: nothing is created in its place.
  await bench.api.backups.tick();
  assert.equal(bench.api.backups.view().error, "no_folder");
  assert.throws(() => readdirSync(target));
  mkdirSync(target);
  writeFileSync(join(target, "notes.txt"), "not a backup");
  bench.advance(3_600_000);
  await bench.api.backups.tick();
  assert.equal(bench.api.backups.view().error, null);
  await bench.api.backups.tick();
  assert.equal(bench.api.backups.view().files, 1, "not due yet");
  for (let round = 0; round < 3; round += 1) {
    bench.advance(3_600_000);
    await bench.api.backups.tick();
  }
  assert.equal(bench.api.backups.view().files, 2);
  assert.ok(readdirSync(target).includes("notes.txt"));
  const newest = readdirSync(target).filter((name) => name.startsWith("synwave-backup-")).sort().at(-1) as string;
  const text = readFileSync(join(target, newest), "utf8");
  for (const clear of [PASSPHRASE, "viewer", "preferences", "audit"]) assert.ok(!text.includes(clear), clear);
  await assert.rejects(readBackup("another passphrase", JSON.parse(text)));

  const fresh = build({ SYNWAVE_DATA_DIR: join(folder, "fresh") });
  await restoreBackup(fresh.system, fresh.api.accounts, PASSPHRASE, JSON.parse(text), true);
  assert.equal(data(fresh.get("/api/v1/preferences")).preferences.language, "pt");
});

test("a scheduled backup without its passphrase file says so, and half a configuration is refused", async () => {
  const target = join(folder, "other");
  mkdirSync(target);
  const bench = build({ SYNWAVE_BACKUP_DIR: target, SYNWAVE_BACKUP_PASSPHRASE_FILE: join(folder, "missing") });
  await bench.api.backups.tick();
  assert.equal(bench.api.backups.view().error, "no_passphrase");
  assert.throws(() => build({ SYNWAVE_BACKUP_DIR: target }), /SYNWAVE_BACKUP_PASSPHRASE_FILE/);
  assert.throws(() => build({ SYNWAVE_METRICS_TOKEN_SHA256: "abc" }), /SYNWAVE_METRICS_TOKEN_SHA256/);
});

test("/metrics answers only to its own token, and is not there without one", async () => {
  const token = "a-token-made-for-this-test-only";
  for (const digest of ["", createHash("sha256").update(token).digest("hex")]) {
    const bench = build(digest === "" ? {} : { SYNWAVE_METRICS_TOKEN_SHA256: digest });
    const server = createSynwaveServer(bench.api);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const good = await fetch(`${url}/metrics`, { headers: { authorization: `Bearer ${token}` } });
      if (digest === "") {
        assert.equal(good.status, 401);
        continue;
      }
      const text = await good.text();
      assert.equal(good.status, 200);
      assert.match(text, /^synwave_info\{version="[^"]+",simulated="true"\} 1$/m);
      assert.match(text, /^synwave_reading\{metric="pa\./m);
      assert.equal((await fetch(`${url}/metrics`)).status, 401);
      assert.equal((await fetch(`${url}/api/v1/system`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
    } finally {
      server.close();
    }
  }
});

test("an administrator looks at the schedule and rehearses a restore; nothing changes", async () => {
  const bench = build({ SYNWAVE_DATA_DIR: join(folder, "rehearsal") });
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/backup`;
  const call = (path: string, role: "administrator" | "operator", body?: unknown) => fetch(url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${TOKENS[role]}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = async (response: Response) => ((await response.json()) as { data: Record<string, unknown> }).data;
  try {
    assert.equal((await call("/schedule", "operator")).status, 403);
    assert.equal((await answer(await call("/schedule", "administrator"))).enabled, false);
    const backup = await answer(await call("", "administrator", { passphrase: PASSPHRASE }));
    const generation = bench.system.generation;
    const checked = await answer(await call("/verify", "administrator", { passphrase: PASSPHRASE, backup }));
    assert.equal(checked.valid, true);
    assert.equal(bench.system.generation, generation);
    assert.equal((await call("/verify", "administrator", { passphrase: "another passphrase", backup })).status, 400);
  } finally {
    server.close();
  }
});
