// =============================================================================
// SYNWAVE - tests/database.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The database of the data folder: taking over the state of the published
// version 0.0.5, the schema steps, damage, and a broken chain.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { DATABASE_FILE, MIGRATIONS, openDatabase } from "../src/database.ts";
import { WAITING_MAX } from "../src/auditTrail.ts";
import { build, data, removeFolder } from "./helpers.ts";

const folders: string[] = [];
after(() => folders.forEach(removeFolder));

/** A state.json written by the published 0.0.5 package: two requests to mute and one new user. */
const OLD_STATE = new URL("./fixtures/state-0.0.5.json", import.meta.url);

function folder(withOldState = false): string {
  const made = mkdtempSync(join(tmpdir(), "synwave-database-"));
  folders.push(made);
  if (withOldState) copyFileSync(OLD_STATE, join(made, "state.json"));
  return made;
}

const oldAudit = () => (JSON.parse(readFileSync(OLD_STATE, "utf8")) as { audit: { action: string; hash: string }[] }).audit;
const line = (action: string) => ({ actor: "x", role: "operator", action, target: "t", outcome: "ACCEPTED" });
const actions = (bench: ReturnType<typeof build>) => bench.system.audit.map((entry) => entry.action);
const stateAudit = (dir: string) => (JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { audit: { action: string }[] }).audit;

function edit(dir: string, sql: string): void {
  const db = new DatabaseSync(join(dir, DATABASE_FILE));
  db.exec(sql);
  db.close();
}

function start(dir: string, env: Record<string, string> = {}) {
  return build({ SYNWAVE_DATA_DIR: dir, ...env });
}

test("the state of version 0.0.5 is taken into the database with its hashes, and a copy of it is kept", () => {
  const dir = folder(true);
  const bench = start(dir);
  assert.deepEqual(bench.system.audit, oldAudit());
  const check = data(bench.get("/api/v1/audit/verify", "auditor"));
  assert.deepEqual([check.intact, check.entries, check.head], [true, 3, oldAudit()[2]!.hash]);
  assert.equal(bench.system.activeAlarm("STATE_NOT_RESTORED"), undefined);
  assert.equal(readFileSync(join(dir, "state.json.before-database"), "utf8"), readFileSync(OLD_STATE, "utf8"));
  // The state file still carries the audit, so that the version before can read it.
  bench.system.record(line("after"));
  assert.equal(stateAudit(dir).length, 4);
  bench.system.closeDatabase();
  const again = start(dir);
  assert.deepEqual(actions(again).slice(-2), ["user.create", "after"]);
  assert.equal(again.system.verifyAudit().entries, 4);
});

test("lines written by a run of the version before are added when the database is back", () => {
  const dir = folder(true);
  const first = start(dir);
  first.system.record(line("one"));
  first.system.closeDatabase();
  // The version before only knows the state file: it chains one more line there.
  const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  const old = build();
  old.system.audit.push(...state.audit);
  old.system.record(line("while rolled back"));
  writeFileSync(join(dir, "state.json"), JSON.stringify({ ...state, audit: old.system.audit }));
  const second = start(dir);
  assert.deepEqual(actions(second).slice(-2), ["one", "while rolled back"]);
  assert.deepEqual([second.system.verifyAudit().intact, second.system.verifyAudit().entries], [true, 5]);
});

test("the whole audit stays in the database beyond what is kept in memory", () => {
  const dir = folder();
  const bench = start(dir, { SYNWAVE_AUDIT_KEPT: "100" });
  for (let n = 0; n < 150; n += 1) bench.system.record(line(`act-${n}`));
  assert.equal(bench.system.audit.length, 100);
  assert.deepEqual([bench.system.verifyAudit().entries, bench.system.verifyAudit().intact], [150, true]);
  assert.equal(data(bench.get("/api/v1/audit/export", "auditor")).entries, 151);
});

test("a changed or removed line of the database is located, also the first ones", () => {
  const broken = (sql: string) => {
    const dir = folder(true);
    const first = start(dir);
    for (const action of ["a", "b", "c"]) first.system.record(line(action));
    first.system.closeDatabase();
    edit(dir, sql);
    const bench = start(dir);
    const check = data(bench.get("/api/v1/audit/verify", "auditor"));
    assert.equal(check.intact, false, sql);
    return check.broken_at;
  };
  assert.equal(broken("UPDATE audit SET line = replace(line, 'ACCEPTED', 'REJECTED') WHERE n = 2"), 1);
  assert.equal(broken("DELETE FROM audit WHERE n = 4"), 3);
  assert.equal(broken("DELETE FROM audit WHERE n <= 2"), 0);
  assert.equal(broken("UPDATE audit SET line = '{' WHERE n = 3"), 2);
});

test("old lines go after their time, never the newest ones, and the cut is written down", () => {
  const dir = folder();
  const env = { SYNWAVE_AUDIT_KEPT: "100", SYNWAVE_AUDIT_RETENTION_DAYS: "30" };
  const bench = start(dir, env);
  for (let n = 0; n < 120; n += 1) bench.system.record(line(`old-${n}`));
  bench.advance(29 * 86_400_000);
  assert.equal(bench.system.verifyAudit().entries, 120);
  bench.advance(2 * 86_400_000);
  const check = bench.system.verifyAudit();
  assert.deepEqual([check.intact, check.entries], [true, 101]);
  const cut = bench.system.audit.at(-1)!;
  assert.equal(cut.action, "audit.cut");
  assert.match(cut.reason!, /^20 lines older than 30 days, last hash [0-9a-f]{64}$/);
  const never = start(folder(), { ...env, SYNWAVE_AUDIT_RETENTION_DAYS: "0" });
  for (let n = 0; n < 120; n += 1) never.system.record(line("kept"));
  never.advance(400 * 86_400_000);
  assert.equal(never.system.verifyAudit().entries, 120);
});

test("a damaged database is kept aside, the audit of the state goes into a new one and an alarm says so", () => {
  const dir = folder(true);
  writeFileSync(join(dir, DATABASE_FILE), "this is not a database, and it is long enough to be read as one".repeat(100));
  const bench = start(dir);
  assert.ok(readdirSync(dir).some((name) => name.startsWith(`${DATABASE_FILE}.bad-`)));
  assert.notEqual(bench.system.activeAlarm("STATE_NOT_RESTORED"), undefined);
  assert.equal(bench.system.verifyAudit().intact, true);
  assert.equal(bench.system.verifyAudit().entries, 3);
});

test("a database of a newer version is left as it is; the server starts and says it is not saving", () => {
  const dir = folder(true);
  edit(dir, "CREATE TABLE later (x); PRAGMA user_version = 99");
  const before = readFileSync(join(dir, DATABASE_FILE));
  const bench = start(dir);
  bench.system.record(line("in memory"));
  bench.advance(1000);
  assert.notEqual(bench.system.activeAlarm("STATE_NOT_SAVED"), undefined);
  assert.equal(actions(bench).at(-1), "in memory");
  assert.equal(stateAudit(dir).at(-1)!.action, "in memory");
  assert.deepEqual(readFileSync(join(dir, DATABASE_FILE)), before);
});

test("a schema step runs once, after a copy of the file, and one that fails changes nothing", () => {
  const dir = folder();
  const stamp = new Date("2000-01-01T00:00:00Z");
  const first = openDatabase(dir, stamp, "1");
  assert.equal(first.created, true);
  first.db!.close();
  const failing = openDatabase(dir, stamp, "2", [...MIGRATIONS, (db) => {
    db.exec("CREATE TABLE half (x)");
    throw new Error("made to fail");
  }]);
  assert.equal(failing.db, null);
  assert.equal(existsSync(join(dir, `${DATABASE_FILE}.before-v2`)), true);
  const second = openDatabase(dir, stamp, "2", [...MIGRATIONS, (db) => db.exec("CREATE TABLE more (x)")]);
  const names = (second.db!.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
  assert.ok(names.includes("more") && !names.includes("half"));
  assert.deepEqual((second.db!.prepare("SELECT version, software FROM schema_info ORDER BY version").all() as object[]).map((row) => ({ ...row })),
    [{ version: 1, software: "1" }, { version: 2, software: "2" }]);
  second.db!.close();
});

test("a line the database does not take waits, raises an alarm and is written later", () => {
  const dir = folder();
  const bench = start(dir);
  edit(dir, "CREATE TRIGGER full BEFORE INSERT ON audit BEGIN SELECT RAISE(FAIL, 'disk full'); END");
  bench.system.record(line("waits"));
  bench.advance(1000);
  assert.notEqual(bench.system.activeAlarm("STATE_NOT_SAVED"), undefined);
  assert.equal(bench.system.verifyAudit().entries, 0);
  edit(dir, "DROP TRIGGER full");
  bench.advance(1000);
  assert.equal(bench.system.activeAlarm("STATE_NOT_SAVED"), undefined);
  assert.deepEqual([bench.system.verifyAudit().entries, bench.system.verifyAudit().intact], [1, true]);
  assert.ok(WAITING_MAX >= 1000);
});
