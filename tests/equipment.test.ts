// =============================================================================
// SYNWAVE - tests/equipment.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Roles changed from a client, the offers after a mains cut and as the reserve,
// the recorder and the black box: all off as shipped, all authorised and written
// to the audit. The supervisor and the recorder here are stand-ins that answer
// as docs/CONTINUITY.md of SYNWAVE-CONTROL and docs/LOCAL_API.md of
// SYNWAVE-MEDIA say.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { continuityConfigFrom, parseContinuity, parsePeerReport } from "../src/continuity.ts";
import { recorderConfigFrom } from "../src/recorder.ts";
import { parseSecurity } from "../src/security.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const open: { close: () => void }[] = [];
const folders: string[] = [];
after(() => {
  open.forEach((item) => item.close());
  folders.forEach(removeFolder);
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "syn-eq-"));
  folders.push(made);
  return made;
}

async function serve(env: Record<string, string>) {
  const system = keep(new System(loadConfig(env)));
  const api = new Api(system, parseSecurity(securityDocument()));
  const server = createSynwaveServer(api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token === "" ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const json = response.headers.get("content-type")?.startsWith("application/json") === true;
    return { status: response.status, body: (json ? JSON.parse(text) : {}) as any, text };
  };
  return { system, api, call, base };
}

const reason = (answer: { body: any }) => answer.body.error.details.reason;
const audited = (system: System, action: string) => system.audit.filter((entry) => entry.action === action);

/** A local socket that takes one line and answers one line, as the supervisor and the recorder do. */
async function lineServer(where: string | number, answer: (request: any) => unknown): Promise<{ server: Server; requests: any[] }> {
  const requests: any[] = [];
  const server = createServer((client) => {
    client.on("error", () => {});
    client.once("data", (chunk) => {
      const request = JSON.parse(chunk.toString());
      requests.push(request);
      client.end(`${JSON.stringify(answer(request))}\n`);
    });
  });
  await new Promise<void>((done) => (typeof where === "number" ? server.listen(where, "127.0.0.1", done) : server.listen(where, done)));
  open.push({ close: () => server.close() });
  return { server, requests };
}

function socketPath(): string {
  const dir = folder();
  return process.platform === "win32" ? `\\\\.\\pipe\\${dir.replaceAll(/[\\:]/g, "-")}` : join(dir, "s.sock");
}

// ---- roles -----------------------------------------------------------------

test("as shipped the roles are only those of the security file", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder() });
  const view = (await bench.call("/api/admin/roles", TOKENS.administrator)).body.data;
  assert.equal(view.editable, false);
  assert.ok(view.locked.includes("configure"));
  const answer = await bench.call("/api/admin/roles", TOKENS.administrator, { confirm: true, permissions: { configure: ["engineer", "operator"] } });
  assert.deepEqual([answer.status, reason(answer)], [409, "feature_off"]);
  assert.equal(audited(bench.system, "role.change").at(-1)?.outcome, "feature_off");
});

test("an administrator changes a list, it holds at once, is audited and survives a restart", async () => {
  const data = folder();
  const bench = await serve({ SYNWAVE_DATA_DIR: data, SYNWAVE_ROLES_EDIT: "1" });
  const change = { permissions: { acknowledge: ["viewer", "operator"] }, confirm: true };
  assert.equal((await bench.call("/api/admin/roles", TOKENS.engineer, change)).status, 403);
  assert.equal((await bench.call("/api/admin/roles", TOKENS.administrator, { permissions: change.permissions })).status, 400);
  const done = await bench.call("/api/admin/roles", TOKENS.administrator, change);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.data.changed, ["acknowledge"]);
  assert.ok((await bench.call("/api/v1/me", TOKENS.viewer)).body.data.permissions.includes("acknowledge"));
  assert.ok(!(await bench.call("/api/v1/me", TOKENS.engineer)).body.data.permissions.includes("acknowledge"));
  const line = audited(bench.system, "role.permission").at(-1);
  assert.equal(line?.target, "acknowledge");
  assert.match(String(line?.reason), /->/);
  // Also with the switch turned off again: turning it off never gives back what was taken.
  const later = await serve({ SYNWAVE_DATA_DIR: data });
  assert.ok(!(await later.call("/api/v1/me", TOKENS.engineer)).body.data.permissions.includes("acknowledge"));
  // And back to the security file.
  const back = await bench.call("/api/admin/roles", TOKENS.administrator, { permissions: { acknowledge: null }, confirm: true });
  assert.deepEqual(back.body.data.changed, []);
});

test("what never changes from a client is refused, and nothing of the request is taken", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_ROLES_EDIT: "1" });
  const refusal = async (permissions: unknown) => reason(await bench.call("/api/admin/roles", TOKENS.administrator, { permissions, confirm: true }));
  assert.equal(await refusal({ administer: ["administrator", "engineer"] }), "fixed");
  assert.equal(await refusal({ arm: ["operator", "engineer"] }), "air_locked");
  assert.equal(await refusal({ transmit: [] }), "air_locked");
  assert.equal(await refusal({ level_ceiling: ["operator"] }), "air_locked");
  assert.equal(await refusal({ inhibit: ["administrator"] }), "mute_cannot_be_taken");
  assert.equal(await refusal({ read: ["viewer"] }), "administrator_must_read");
  assert.equal(await refusal({ configure: ["root"] }), "unknown_role");
  assert.equal(await refusal({ fly: ["operator"] }), "unknown_action");
  assert.equal(await refusal({ programme: ["operator"], arm: ["viewer"] }), "air_locked");
  assert.deepEqual((await bench.call("/api/admin/roles", TOKENS.administrator)).body.data.changed, []);
});

test("the air actions need their own switch", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_ROLES_EDIT: "1", SYNWAVE_ROLES_EDIT_AIR: "1" });
  const done = await bench.call("/api/admin/roles", TOKENS.administrator, { permissions: { arm: ["operator", "engineer"] }, confirm: true });
  assert.equal(done.status, 200);
  assert.ok((await bench.call("/api/v1/me", TOKENS.engineer)).body.data.permissions.includes("arm"));
});

test("the changed lists travel in the backups, under the same switches", async () => {
  const source = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_ROLES_EDIT: "1", SYNWAVE_ROLES_EDIT_AIR: "1" });
  await source.call("/api/admin/roles", TOKENS.administrator, { permissions: { arm: ["engineer", "operator"], programme: ["operator"] }, confirm: true });
  const passphrase = randomUUID();
  const backup = (await source.call("/api/admin/backup", TOKENS.administrator, { passphrase })).body.data;
  const restore = { passphrase, backup, confirm: true };
  const target = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_ROLES_EDIT: "1" });
  const done = await target.call("/api/admin/backup/restore", TOKENS.administrator, restore);
  assert.deepEqual(done.body.data.settings_left_out, ["roles.arm"]);
  assert.deepEqual((await target.call("/api/admin/roles", TOKENS.administrator)).body.data.changed, ["programme"]);
  const closed = await serve({ SYNWAVE_DATA_DIR: folder() });
  const refused = await closed.call("/api/admin/backup/restore", TOKENS.administrator, restore);
  assert.deepEqual(refused.body.data.settings_left_out.sort(), ["roles.arm", "roles.programme"]);
});

// ---- continuity ------------------------------------------------------------

function supervisorStand() {
  const state = { resume: "waiting", standby: "off", peer_alarm: "", blackbox_last: "" };
  const answer = (request: any) => {
    if (request.type === "continuity.get") {
      return {
        v: 1, status: "completed", resume: state.resume, resume_reason: "settling", standby: state.standby, standby_reason: "switched off",
        was_on_air_at_cut: true, peer_alarm: state.peer_alarm, blackbox_last: state.blackbox_last, blackbox_capturing: false,
        blackbox_write_errors: 0, simulated: true,
      };
    }
    if (request.type === "state.get") {
      return { v: 1, status: "completed", state: "DISARMED_READY", rf_requested: false, fault: "", command_mute: true, rf_permit: false, rf_silent: true, config_revision: 7, local_only: false, simulated: true };
    }
    return { v: 1, status: "completed", reason: "noted" };
  };
  return { state, answer };
}

const events = (system: System) => system.events.map((event) => event.event_type);

async function reading(system: System) {
  system.tick();
  await system.continuity.settled();
  await system.supervisor?.settled();
}

test("as shipped nothing is asked about continuity and no report is taken", async () => {
  const stand = supervisorStand();
  const path = socketPath();
  const supervisor = await lineServer(path, stand.answer);
  const bench = await serve({ SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path });
  await reading(bench.system);
  const view = (await bench.call("/api/continuity", TOKENS.viewer)).body.data;
  assert.deepEqual([view.enabled, view.link, view.resume, view.peer.receives], [false, "off", null, false]);
  assert.ok(!supervisor.requests.some((request) => request.type === "continuity.get"));
  assert.equal((await bench.call("/api/continuity/peer", TOKENS.administrator, {})).status, 404);
});

test("an offer is shown and announced once, and the server orders nothing", async () => {
  const stand = supervisorStand();
  const path = socketPath();
  const supervisor = await lineServer(path, stand.answer);
  const bench = await serve({ SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_CONTINUITY: "1" });
  await reading(bench.system);
  assert.ok(!events(bench.system).includes("RESUME_OFFERED"));
  stand.state.resume = "offered";
  stand.state.peer_alarm = "PEER_LOST";
  stand.state.blackbox_last = "bb-000001-TEST";
  await reading(bench.system);
  await reading(bench.system);
  assert.equal(events(bench.system).filter((type) => type === "RESUME_OFFERED").length, 1);
  assert.ok(events(bench.system).includes("PEER_ALARM"));
  assert.ok(events(bench.system).includes("BLACKBOX_CAPTURED"));
  const view = (await bench.call("/api/continuity", TOKENS.viewer)).body.data;
  assert.deepEqual([view.link, view.resume.state, view.peer_alarm, view.was_on_air_at_cut], ["ok", "offered", "PEER_LOST", true]);
  stand.state.resume = "taken";
  await reading(bench.system);
  assert.ok(events(bench.system).includes("RESUME_OFFER_ENDED"));
  // Only questions went out: no arm, activate or anything else.
  assert.deepEqual([...new Set(supervisor.requests.map((request) => request.action).filter(Boolean))], []);
});

test("the other unit reports with its own token, which opens nothing else", async () => {
  const stand = supervisorStand();
  const path = socketPath();
  const supervisor = await lineServer(path, stand.answer);
  const token = randomUUID();
  const bench = await serve({
    SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_CONTINUITY: "1",
    SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256: createHash("sha256").update(token).digest("hex"),
  });
  const report = { on_air: true, failed: false, muted: false, local_only: false, config_revision: 3 };
  assert.equal((await bench.call("/api/continuity/peer", TOKENS.administrator, report)).status, 401);
  assert.equal((await bench.call("/api/v1/system", token)).status, 401);
  assert.equal((await bench.call("/api/continuity/peer", token, { ...report, extra: 1 })).status, 400);
  assert.equal((await bench.call("/api/continuity/peer", token, report)).status, 200);
  assert.equal((await bench.call("/api/continuity/peer", token, report)).status, 200);
  assert.deepEqual(supervisor.requests.find((request) => request.action === "peer"), { v: 1, action: "peer", ...report });
  assert.equal(audited(bench.system, "continuity.peer").length, 1);
});

test("this unit sends its own report only when an address is set", async () => {
  const stand = supervisorStand();
  const path = socketPath();
  await lineServer(path, stand.answer);
  const data = folder();
  const file = join(data, "peer.token");
  const token = randomUUID();
  writeFileSync(file, `${token}\n`);
  const got: unknown[] = [];
  const system = keep(new System(loadConfig({
    SYNWAVE_BACKEND: "supervisor", SYNWAVE_SUPERVISOR_SOCKET: path, SYNWAVE_CONTINUITY: "1",
    SYNWAVE_CONTINUITY_PEER_URL: "http://127.0.0.1:1", SYNWAVE_CONTINUITY_PEER_TOKEN_FILE: file,
  })));
  (system.continuity as any).host.post = async (url: string, sent: string, report: unknown) => (got.push({ url, sent, report }), true);
  (system.continuity as any).sentAt = null;
  await reading(system);
  assert.deepEqual(got[0], {
    url: "http://127.0.0.1:1/api/continuity/peer", sent: token,
    report: { on_air: false, failed: false, muted: true, local_only: false, config_revision: 7 },
  });
  assert.equal(system.continuity.view().peer.sent_ok, true);
});

test("the settings and the answers of continuity are checked", () => {
  assert.throws(() => continuityConfigFrom({ SYNWAVE_CONTINUITY_PEER_URL: "http://other-unit:8470", SYNWAVE_CONTINUITY_PEER_TOKEN_FILE: "t" }));
  assert.throws(() => continuityConfigFrom({ SYNWAVE_CONTINUITY_PEER_URL: "https://other-unit" }));
  assert.throws(() => continuityConfigFrom({ SYNWAVE_CONTINUITY_PEER_TOKEN_SHA256: "abc" }));
  assert.equal(continuityConfigFrom({}).enabled, false);
  assert.equal(parseContinuity('{"v":1,"status":"completed","resume":"arm","standby":"off"}'), null);
  assert.equal(parseContinuity("nothing"), null);
  assert.throws(() => parsePeerReport({ on_air: 1, failed: false, muted: false, local_only: false, config_revision: 0 }));
});

// ---- recorder --------------------------------------------------------------

const SEGMENT = "2030-01-31/1900000000000_audio.opus";

async function recorderStand() {
  const stand = await lineServer(0, (request) => {
    if (request.type === "status.get") return { service: "synwave-recordd", bytes: 10, dropped_bytes: 0, errors: 0, stopped_no_space: false, marks: 1, audio_codec: "opus", audio_fallback: false };
    if (request.type === "list.get") {
      return { v: 1, status: "completed", items: [{ file: SEGMENT, stream: "audio", start_ms: 1900000000000, end_ms: 1900000001000, bytes: 5, complete: true, marked: false }, { file: "../secret", start_ms: 1 }], next_from_ms: null };
    }
    if (request.type === "marks.get") return { v: 1, status: "completed", items: [{ t_ms: 5, source: "api", text: "x" }], next_from_ms: null };
    return { v: 1, status: request.name === "full" ? "rejected" : "completed", reason: "the quota" };
  });
  return { ...stand, address: `127.0.0.1:${(stand.server.address() as AddressInfo).port}` };
}

test("as shipped the recorder is not asked", async () => {
  const stand = await recorderStand();
  const bench = await serve({ SYNWAVE_RECORDER_ADDRESS: stand.address });
  const view = (await bench.call("/api/recorder", TOKENS.viewer)).body.data;
  assert.deepEqual([view.enabled, view.link, view.downloads], [false, "off", false]);
  assert.equal(reason(await bench.call("/api/recorder/list", TOKENS.viewer)), "feature_off");
  assert.equal(reason(await bench.call("/api/recorder/mark", TOKENS.operator, { text: "x" })), "feature_off");
  assert.deepEqual(stand.requests, []);
});

test("lists, marks, exports and files of the recorder, by role and audited", async () => {
  const stand = await recorderStand();
  const data = folder();
  mkdirSync(join(data, "2030-01-31"));
  writeFileSync(join(data, SEGMENT), "audio");
  const bench = await serve({ SYNWAVE_RECORDER: "1", SYNWAVE_RECORDER_ADDRESS: stand.address, SYNWAVE_RECORDER_DIR: data });
  assert.equal((await bench.call("/api/recorder", TOKENS.viewer)).body.data.link, "ok");
  const list = (await bench.call("/api/recorder/list?from_ms=1&stream=audio", TOKENS.viewer)).body.data;
  assert.deepEqual(list.items.map((item: any) => item.file), [SEGMENT]);
  assert.equal((await bench.call("/api/recorder/list?from_ms=x", TOKENS.viewer)).status, 400);
  assert.equal((await bench.call("/api/recorder/marks", TOKENS.viewer)).body.data.items.length, 1);
  assert.equal((await bench.call("/api/recorder/mark", TOKENS.viewer, { text: "a" })).status, 403);
  assert.equal((await bench.call("/api/recorder/mark", TOKENS.operator, { text: 'say "this"' })).status, 200);
  assert.equal(stand.requests.at(-1).text, "say  this ");
  assert.equal((await bench.call("/api/recorder/export", TOKENS.operator, { name: "a", confirm: true })).status, 403);
  assert.equal(reason(await bench.call("/api/recorder/export", TOKENS.engineer, { name: "case-1" })), "confirmation_required");
  assert.equal((await bench.call("/api/recorder/export", TOKENS.engineer, { name: "../x", confirm: true })).status, 400);
  assert.equal((await bench.call("/api/recorder/export", TOKENS.engineer, { name: "case-1", confirm: true })).body.data.folder, "export/case-1");
  assert.equal(reason(await bench.call("/api/recorder/export", TOKENS.engineer, { name: "full", confirm: true })), "recorder_refused");
  assert.equal((await bench.call(`/api/recorder/file?name=${SEGMENT}`, TOKENS.viewer)).status, 403);
  const file = await bench.call(`/api/recorder/file?name=${SEGMENT}`, TOKENS.engineer);
  assert.deepEqual([file.status, file.text], [200, "audio"]);
  assert.equal((await bench.call("/api/recorder/file?name=../state.json", TOKENS.engineer)).status, 400);
  assert.equal((await bench.call("/api/recorder/file?name=2030-01-31/1_audio.opus", TOKENS.engineer)).status, 404);
  assert.ok(audited(bench.system, "recorder.download").length === 1 && audited(bench.system, "recorder.export").length >= 3);
});

test("alarms and emergency warnings are marked only when that is switched on", async () => {
  const stand = await recorderStand();
  for (const [on, expected] of [["0", []], ["1", ["alarm TELEMETRY_STALE", "emergency warning started"]]] as const) {
    stand.requests.length = 0;
    const system = keep(new System(loadConfig({ SYNWAVE_RECORDER: "1", SYNWAVE_RECORDER_ADDRESS: stand.address, SYNWAVE_RECORDER_MARK_ALARMS: on })));
    system.emit("FAULT_RAISED", "ERROR", { code: "TELEMETRY_STALE" });
    system.emit("FAULT_RAISED", "INFO", { code: "IGNORED" });
    system.emit("EWS_STARTED", "WARNING", {});
    await system.recorder.settled();
    assert.deepEqual(stand.requests.map((request) => request.text).filter((text) => !String(text).includes("STATE_NOT")), expected);
  }
  assert.throws(() => recorderConfigFrom({ SYNWAVE_RECORDER_ADDRESS: "192.168.1.2:1" }));
});

// ---- black box -------------------------------------------------------------

test("as shipped there is no black box to show", async () => {
  const bench = await serve({});
  const view = (await bench.call("/api/blackbox", TOKENS.viewer)).body.data;
  assert.deepEqual([view.enabled, view.captures, view.supervisor], [false, [], null]);
  assert.equal(reason(await bench.call("/api/blackbox/bb-000001-x/keep", TOKENS.operator, { keep: true })), "feature_off");
});

test("captures are listed, handed over and kept", async () => {
  const data = folder();
  const header = { v: 1, id: "bb-000002-OVERTEMP", cause: "OVERTEMP", fault_ms: 5, complete: true, simulated: true };
  writeFileSync(join(data, "bb-000002-OVERTEMP.jsonl"), `${JSON.stringify(header)}\n{"t_ms":1,"data":{}}\n`);
  writeFileSync(join(data, "bb-000001-old.jsonl"), "broken\n");
  writeFileSync(join(data, "other.txt"), "no");
  const bench = await serve({ SYNWAVE_BLACKBOX_DIR: data });
  const view = (await bench.call("/api/blackbox", TOKENS.viewer)).body.data;
  assert.deepEqual(view.captures.map((item: any) => [item.id, item.cause, item.kept]), [["bb-000002-OVERTEMP", "OVERTEMP", false], ["bb-000001-old", "", false]]);
  const file = await bench.call("/api/blackbox/bb-000002-OVERTEMP", TOKENS.viewer);
  assert.equal(file.status, 200);
  assert.match(file.text, /"t_ms":1/);
  assert.equal((await bench.call("/api/blackbox/other.txt", TOKENS.viewer)).status, 404);
  assert.equal((await bench.call("/api/blackbox/bb-000009-none", TOKENS.viewer)).status, 404);
  assert.equal((await bench.call("/api/blackbox/bb-000001-old/keep", TOKENS.viewer, { keep: true })).status, 403);
  assert.equal((await bench.call("/api/blackbox/bb-000001-old/keep", TOKENS.operator, { keep: true })).status, 200);
  assert.ok(existsSync(join(data, "bb-000001-old.keep")));
  await bench.call("/api/blackbox/bb-000001-old/keep", TOKENS.operator, { keep: false });
  assert.ok(!existsSync(join(data, "bb-000001-old.keep")));
  assert.equal(audited(bench.system, "blackbox.keep").filter((entry) => entry.outcome === "ACCEPTED").length, 2);
  rmSync(data, { recursive: true, force: true });
  assert.equal((await bench.call("/api/blackbox", TOKENS.viewer)).body.data.readable, false);
});
