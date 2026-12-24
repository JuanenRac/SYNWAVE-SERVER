// =============================================================================
// SYNWAVE - tests/inputs.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeBackup, restoreBackup } from "../src/backup.ts";
import type { Role } from "../src/contract.ts";
import { build, data, error, resource } from "./helpers.ts";

type Bench = ReturnType<typeof build>;

const stream = (id: string, kind = "rtp", extra: Record<string, unknown> = {}) =>
  ({ id, name: `Stream ${id}`, kind, address: "239.0.0.1", port: 5004, module_id: null, ...extra });
const program = (id: string, kind = "fm", primary: string | null = null, backup: string | null = null) =>
  ({ id, name: `Program ${id}`, kind, primary, backup });
const file = (format = "wav") => ({ name: "standby", format, duration_s: 120, size_bytes: 1000, sha256: "a".repeat(64) });

const send = (bench: Bench, url: string, action: string, target: string, parameters: Record<string, unknown>, role: Role = "engineer") =>
  bench.post(url, role, bench.command(role, action, target, parameters));

const setStreams = (bench: Bench, streams: unknown, revision = data(bench.get("/api/v1/streams")).revision) =>
  send(bench, "/api/v1/streams", "streams.replace", "streams", { base_revision: revision, streams });
const setPrograms = (bench: Bench, programs: unknown, revision = data(bench.get("/api/v1/programs")).revision) =>
  send(bench, "/api/v1/programs", "programs.replace", "programs", { base_revision: revision, programs });
const select = (bench: Bench, id: string, source: string) =>
  send(bench, `/api/v1/programs/${id}/source`, "programs.source", id, { source }, "operator");
const setFile = (bench: Bench, id: string, value: unknown) =>
  send(bench, `/api/v1/programs/${id}/emergency-file`, "programs.emergency", id, { file: value }, "operator");
const one = (bench: Bench, id: string) => data(bench.get(`/api/v1/programs/${id}`));

/** One FM station with a main and a reserve stream. */
function station(env: Record<string, string> = {}) {
  const bench = build(env);
  assert.equal(setStreams(bench, [stream("main"), stream("spare")]).status, 200);
  assert.equal(setPrograms(bench, [program("fm1", "fm", "main", "spare")]).status, 200);
  return bench;
}

test("there is nothing until it is configured", () => {
  const bench = build();
  assert.deepEqual(data(bench.get("/api/v1/programs")), { revision: 0, scheduled_audio_source: null, programs: [] });
  assert.deepEqual(data(bench.get("/api/v1/streams")), { revision: 0, streams: [] });
  assert.equal(bench.get("/api/v1/programs/fm1").status, 404);
});

test("the rules choose the main stream, the reserve, the emergency file and then nothing", () => {
  const bench = station();
  assert.deepEqual([one(bench, "fm1").source, one(bench, "fm1").warnings], ["primary", ["NO_EMERGENCY_FILE"]]);
  assert.equal(setFile(bench, "fm1", file()).status, 200);
  bench.system.inputSource.lost.add("main");
  bench.advance(1000);
  assert.deepEqual([one(bench, "fm1").source, one(bench, "fm1").warnings], ["backup", ["ON_BACKUP"]]);
  bench.system.inputSource.lost.add("spare");
  bench.advance(1000);
  assert.equal(one(bench, "fm1").source, "emergency");
  assert.equal(setFile(bench, "fm1", null).status, 200);
  assert.deepEqual([one(bench, "fm1").source, one(bench, "fm1").warnings], ["none", ["NO_EMERGENCY_FILE", "NOTHING_TO_PLAY"]]);
  const changes = bench.system.events.filter((event) => event.event_type === "PROGRAM_SOURCE_CHANGED").map((event) => event.payload?.source);
  assert.deepEqual(changes, ["backup", "emergency", "none"]);
});

test("a chosen source that stops arriving still ends in the emergency file, not in the other stream", () => {
  const bench = station();
  setFile(bench, "fm1", file("flac"));
  assert.equal(resource(select(bench, "fm1", "backup")).source, "backup");
  bench.system.inputSource.lost.add("spare");
  assert.equal(one(bench, "fm1").source, "emergency");
  assert.equal(resource(select(bench, "fm1", "auto")).source, "primary");
  assert.equal(resource(select(bench, "fm1", "emergency")).source, "emergency");
});

test("a source a program does not have cannot be chosen", () => {
  const bench = build();
  setPrograms(bench, [program("fm1")]);
  for (const source of ["primary", "backup", "emergency"]) assert.equal(error(select(bench, "fm1", source)).code, "INVALID_STATE", source);
  assert.equal(error(select(bench, "fm1", "loud")).code, "INVALID_SCHEMA");
  assert.equal(select(bench, "other", "auto").status, 404);
});

test("streams and programs that do not fit are refused whole", () => {
  const bench = station();
  const problems = (response: ReturnType<Bench["get"]>) => error(response).details.problems.map((item: { field: string }) => item.field);
  assert.deepEqual(problems(setPrograms(bench, [program("dab1", "dab", "main")])), ["dab1.primary"]);
  assert.deepEqual(problems(setPrograms(bench, [program("fm1", "fm", "nowhere")])), ["fm1.primary"]);
  assert.deepEqual(problems(setPrograms(bench, [program("fm1", "fm", "main", "main")])), ["programs[0].backup"]);
  assert.deepEqual(problems(setPrograms(bench, [program("fm1"), program("fm1")])), ["programs[1].id"]);
  // A stream that a program names cannot go.
  assert.deepEqual(problems(setStreams(bench, [stream("main")])), ["fm1.backup"]);
  assert.deepEqual(problems(setStreams(bench, [stream("x", "rtp", { address: "user@host" })])), ["streams[0].address"]);
  assert.deepEqual(problems(setStreams(bench, [stream("x", "rtp", { password: "x" })])), ["streams[0].password"]);
  assert.equal(setPrograms(bench, "all").status, 400);
  assert.equal(error(setPrograms(bench, [], 0)).code, "STALE_REVISION");
  assert.equal(data(bench.get("/api/v1/programs")).programs.length, 1);
});

test("the emergency file is checked for the kind of program and a bad one leaves the one in force", () => {
  const bench = build();
  setPrograms(bench, [program("fm1"), program("dab1", "dab")]);
  assert.equal(setFile(bench, "fm1", file("eti")).status, 400);
  assert.equal(setFile(bench, "dab1", file("wav")).status, 400);
  assert.equal(setFile(bench, "dab1", file("eti")).status, 200);
  assert.equal(setFile(bench, "dab1", { ...file("eti"), sha256: "x" }).status, 400);
  assert.equal(setFile(bench, "dab1", undefined).status, 400);
  assert.equal(data(bench.get("/api/v1/programs/dab1/emergency-file")).file.format, "eti");
  assert.equal(data(bench.get("/api/v1/programs/fm1/emergency-file")).file, null);
  // Another kind of program under the same identifier starts over.
  setPrograms(bench, [program("dab1", "fm")]);
  assert.equal(data(bench.get("/api/v1/programs/dab1/emergency-file")).file, null);
});

test("a module feeds nothing until an administrator authorizes the fingerprint it shows", () => {
  const bench = build();
  setStreams(bench, [stream("desk", "rtp", { module_id: "module-analog" })]);
  setPrograms(bench, [program("fm1", "fm", "desk")]);
  const state = () => data(bench.get("/api/v1/streams")).streams[0].state;
  const module = () => data(bench.get("/api/v1/input-modules")).modules.find((item: { id: string }) => item.id === "module-analog");
  assert.deepEqual([module().status, state(), one(bench, "fm1").source], ["new", "blocked", "none"]);
  const url = "/api/v1/input-modules/module-analog/authorize";
  const authorize = (role: Role, fingerprint: unknown = module().fingerprint) =>
    send(bench, url, "modules.authorize", "module-analog", { fingerprint }, role);
  assert.equal(authorize("engineer").status, 403);
  assert.equal(error(authorize("administrator", "0".repeat(64))).code, "INVALID_STATE");
  assert.equal(authorize("administrator").status, 200);
  assert.deepEqual([module().status, state(), one(bench, "fm1").source], ["authorized", "ok", "primary"]);
  assert.deepEqual(data(bench.get("/api/v1/capabilities")).input_modules, ["module-analog"]);
  // A new key makes it a module nobody has authorized.
  const analog = bench.system.inputSource.modules.find((item) => item.id === "module-analog")!;
  analog.fingerprint = "9".repeat(64);
  assert.deepEqual([module().status, state()], ["new", "blocked"]);
  bench.system.inputSource.modules = [];
  assert.deepEqual([module().status, state()], ["missing", "lost"]);
  assert.equal(send(bench, url, "modules.authorize", "module-analog", { fingerprint: "1" }, "administrator").status, 404);
  const revoke = () => send(bench, "/api/v1/input-modules/module-analog/revoke", "modules.revoke", "module-analog", {}, "administrator");
  assert.equal(revoke().status, 200);
  assert.equal(revoke().status, 404);
});

test("the programme timetable's audio source is shown and changes nothing", () => {
  const bench = station();
  send(bench, "/api/v1/programme/override", "programme.override", "programme", { changes: { audio_source: "studio-b" } }, "operator");
  assert.equal(data(bench.get("/api/v1/programs")).scheduled_audio_source, "studio-b");
  assert.equal(one(bench, "fm1").source, "primary");
});

test("nothing here moves the transmitter or confirms a mute", () => {
  const bench = station();
  const before = data(bench.get("/api/v1/transmitter"));
  setFile(bench, "fm1", file());
  select(bench, "fm1", "emergency");
  const after = data(bench.get("/api/v1/transmitter"));
  assert.deepEqual([after.state, after.transmit, after.mute_request], [before.state, "inhibited", before.mute_request]);
});

test("the inputs outlive a restart and a file that is not understood is kept aside with an alarm", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-inputs-"));
  try {
    const first = station({ SYNWAVE_DATA_DIR: folder });
    setFile(first, "fm1", file());
    select(first, "fm1", "backup");
    const again = build({ SYNWAVE_DATA_DIR: folder });
    assert.deepEqual([one(again, "fm1").selected, one(again, "fm1").emergency_file], ["backup", true]);
    writeFileSync(join(folder, "inputs.json"), "{\"version\":2}");
    const broken = build({ SYNWAVE_DATA_DIR: folder });
    assert.deepEqual(data(broken.get("/api/v1/programs")).programs, []);
    assert.ok([...broken.system.alarms.values()].some((alarm) => alarm.code === "STATE_NOT_RESTORED" && alarm.active));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a backup carries the inputs and brings them back as a new revision", async () => {
  const bench = station();
  setFile(bench, "fm1", file());
  const backup = await makeBackup(bench.system, bench.api.accounts, "a long passphrase");
  const other = build();
  await restoreBackup(other.system, other.api.accounts, "a long passphrase", backup, true);
  assert.equal(one(other, "fm1").emergency_file, true);
  assert.ok(data(other.get("/api/v1/programs")).revision > 0);
});
