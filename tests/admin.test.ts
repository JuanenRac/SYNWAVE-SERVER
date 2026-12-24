// =============================================================================
// SYNWAVE - tests/admin.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Persistence, users, one-time codes and backups.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSynwaveServer } from "../src/app.ts";
import { restoreBackup } from "../src/backup.ts";
import { base32, code, STEP_MS } from "../src/totp.ts";
import { build, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => {
  const path = mkdtempSync(join(tmpdir(), "synwave-data-"));
  folders.push(path);
  return path;
};
after(() => folders.forEach((path) => rmSync(path, { recursive: true, force: true })));

/** Made up for each run: no password is written anywhere. */
const PASSWORD = randomUUID();
const PASSPHRASE = randomUUID();

async function serve(env: Record<string, string>) {
  const bench = build(env);
  const server = createSynwaveServer(bench.api);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const login = (user: string, password: string, given?: string) => call("/api/auth/login", "none", { user, password, code: given });
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { ...bench, call, login, close };
}

test("latched alarms, the configuration, the audit and a mute survive a restart", () => {
  const env = { SYNWAVE_DATA_DIR: folder() };
  const first = build(env);
  first.prepared("t1");
  first.step("t1", "commit");
  first.fault("critical_fault");
  const alarm = first.system.activeAlarm("SIM_CRITICAL_FAULT");
  assert.ok(alarm);

  const second = build(env);
  assert.equal(second.system.generation, 1);
  assert.deepEqual(second.system.settings, { alpha: 1, beta: "two" });
  assert.equal(second.system.activeAlarm("SIM_CRITICAL_FAULT")?.alarm_id, alarm.alarm_id);
  assert.equal(second.system.transmitter, "FAULT_MUTED");
  assert.ok(second.system.audit.some((entry) => entry.action === "config.commit"));

  second.post("/api/v1/rf/inhibit", "operator", second.command("operator", "rf.inhibit", "rf"));
  second.advance(5000);
  assert.ok(build(env).system.muteRequest);
});

test("a saved state that cannot be read is kept aside and raises an alarm", () => {
  const data = folder();
  writeFileSync(join(data, "state.json"), "{ not json");
  const bench = build({ SYNWAVE_DATA_DIR: data });
  assert.ok(bench.system.activeAlarm("STATE_NOT_RESTORED")?.latched);
  assert.ok(readdirSync(data).some((name) => name.startsWith("state.json.bad-")));
});

test("users, sessions, roles and one-time codes", async () => {
  const data = folder();
  const server = await serve({ SYNWAVE_DATA_DIR: data });
  try {
    const admin = TOKENS.administrator;
    assert.equal((await server.call("/api/admin/users", TOKENS.engineer)).status, 403);
    assert.equal((await server.call("/api/admin/users", admin, { name: "ana", role: "operator", password: "short" })).status, 400);
    assert.equal((await server.call("/api/admin/users", admin, { name: "viewer-1", role: "viewer", password: PASSWORD })).status, 409);
    assert.equal((await server.call("/api/admin/users", admin, { name: "ana", role: "operator", password: PASSWORD })).status, 200);

    assert.equal((await server.login("ana", `${PASSWORD}x`)).body.error.details.reason, "bad_credentials");
    assert.equal((await server.login("nobody", PASSWORD)).body.error.details.reason, "bad_credentials");
    const token = (await server.login("ana", PASSWORD)).body.data.token as string;
    assert.equal((await server.call("/api/v1/me", token)).body.data.role, "operator");
    assert.equal((await server.call("/api/admin/users", token)).status, 403);
    assert.equal((await server.call("/api/auth/password", TOKENS.viewer, { current: "a", password: PASSWORD })).status, 409);

    const started = (await server.call("/api/auth/two-factor/start", token, { password: PASSWORD })).body.data;
    // The test reads the secret as an authenticator application would.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = [...(started.secret as string)].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
    const secret = Buffer.from((bits.match(/.{8}/g) as string[]).map((byte) => parseInt(byte, 2)));
    assert.equal(base32(secret), started.secret);
    const now = () => code(secret, Math.floor(server.clock.wall().getTime() / STEP_MS));
    assert.equal((await server.call("/api/auth/two-factor/confirm", token, { code: now() })).status, 200);
    assert.equal((await server.login("ana", PASSWORD)).body.error.details.reason, "code_required");
    assert.equal((await server.login("ana", PASSWORD, now())).body.error.details.reason, "bad_code", "a code is good once");
    server.advance(STEP_MS * 2);
    assert.equal((await server.login("ana", PASSWORD, now())).status, 200);

    const files = readdirSync(data, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("");
    for (const clear of [PASSWORD, started.secret, secret.toString("hex"), token]) assert.ok(!files.includes(clear));

    // A change of role ends the sessions.
    assert.equal((await server.call("/api/admin/users/ana", admin, { role: "viewer" })).status, 200);
    assert.equal((await server.call("/api/v1/me", token)).status, 401);
    assert.equal((await server.call("/api/admin/users/ana/delete", admin, { confirm: true })).status, 200);
    assert.ok(server.system.audit.some((entry) => entry.action === "user.delete" && entry.target === "ana"));
    assert.ok(!JSON.stringify(server.system.audit).includes(PASSWORD));
  } finally {
    server.close();
  }
});

test("guessing a password is held back without holding back whoever is already in", async () => {
  const server = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_AUTH_FAILURES_PER_MINUTE: "2" });
  try {
    await server.call("/api/admin/users", TOKENS.administrator, { name: "ana", role: "operator", password: PASSWORD });
    await server.login("ana", "wrong");
    await server.login("ana", "wrong");
    assert.equal((await server.login("ana", PASSWORD)).status, 429);
    assert.equal((await server.call("/api/v1/me", TOKENS.viewer)).status, 200);
  } finally {
    server.close();
  }
});

test("without a data folder there are no users", async () => {
  const server = await serve({});
  try {
    const answer = await server.call("/api/admin/users", TOKENS.administrator, { name: "ana", role: "viewer", password: PASSWORD });
    assert.equal(answer.body.error.details.reason, "no_data_folder");
  } finally {
    server.close();
  }
});

test("a backup restores on another machine and only when it is safe", async () => {
  const first = await serve({ SYNWAVE_DATA_DIR: folder() });
  const second = await serve({ SYNWAVE_DATA_DIR: folder() });
  try {
    const admin = TOKENS.administrator;
    await first.call("/api/admin/users", admin, { name: "ana", role: "engineer", password: PASSWORD });
    first.prepared("t1");
    first.step("t1", "commit");
    const backup = (await first.call("/api/admin/backup", admin, { passphrase: PASSPHRASE })).body.data;
    assert.equal(backup.format, "synwave-backup");
    // With its quotes: the encrypted data is base64, where the three letters alone can turn up by chance.
    assert.ok(!JSON.stringify(backup).includes('"ana"'));

    const restore = (passphrase: string, document: unknown, confirm = true) =>
      second.call("/api/admin/backup/restore", admin, { passphrase, backup: document, confirm });
    assert.equal((await restore(PASSPHRASE, backup, false)).body.error.details.reason, "confirmation_missing");
    assert.equal((await restore(`${PASSPHRASE}x`, backup)).body.error.details.reason, "wrong_passphrase");
    second.fault("rf_permit_stuck");
    assert.equal((await restore(PASSPHRASE, backup)).status, 423);
    assert.equal(second.system.generation, 0);
    assert.equal((await second.login("ana", PASSWORD)).status, 401);
    second.fault("rf_permit_stuck", false);
    assert.equal((await restore(PASSPHRASE, backup)).status, 200);
    assert.deepEqual(second.system.settings, { alpha: 1, beta: "two" });
    assert.equal(second.system.generation, 2);
    assert.equal((await second.login("ana", PASSWORD)).status, 200);
  } finally {
    first.close();
    second.close();
  }
});

test("a restore never leaves a server that nobody can manage", async () => {
  const source = await serve({ SYNWAVE_DATA_DIR: folder() });
  const target = build({ SYNWAVE_DATA_DIR: folder() });
  try {
    const admin = TOKENS.administrator;
    await source.call("/api/admin/users", admin, { name: "ana", role: "engineer", password: PASSWORD });
    const without = (await source.call("/api/admin/backup", admin, { passphrase: PASSPHRASE })).body.data;
    await source.call("/api/admin/users", admin, { name: "root-1", role: "administrator", password: PASSWORD });
    const withOne = (await source.call("/api/admin/backup", admin, { passphrase: PASSPHRASE })).body.data;

    const { system, api } = target;
    await assert.rejects(restoreBackup(system, api.accounts, PASSPHRASE, without, false), (thrown: any) => thrown.details.reason === "no_administrator");
    assert.equal(system.generation, 0);
    assert.deepEqual(api.accounts.list(), []);
    await restoreBackup(system, api.accounts, PASSPHRASE, without, true);
    await restoreBackup(system, api.accounts, PASSPHRASE, withOne, false);
    assert.deepEqual(api.accounts.list().map((user) => user.name), ["ana", "root-1"]);
  } finally {
    source.close();
  }
});

test("sessions are listed and closed, by their user or by an administrator", async () => {
  const server = await serve({ SYNWAVE_DATA_DIR: folder() });
  try {
    const admin = TOKENS.administrator;
    await server.call("/api/admin/users", admin, { name: "ana", role: "operator", password: PASSWORD });
    const first = (await server.login("ana", PASSWORD)).body.data.token as string;
    const second = (await server.login("ana", PASSWORD)).body.data.token as string;
    const listed = (await server.call("/api/auth/sessions", first)).body.data.sessions;
    assert.equal(listed.length, 2);
    assert.deepEqual(listed.map((item: any) => item.current), [true, false]);
    assert.ok(!JSON.stringify(listed).includes(second));

    const close = (body: unknown) => server.call("/api/auth/sessions/close", first, body);
    assert.equal((await close({})).status, 400);
    assert.equal((await close({ id: "nothing" })).body.error.details.reason, "no_such_session");
    assert.equal((await close({ id: listed[1].id })).body.data.closed, 1);
    assert.equal((await server.call("/api/v1/me", second)).status, 401);
    const third = (await server.login("ana", PASSWORD)).body.data.token as string;
    assert.equal((await close({ others: true })).body.data.closed, 1);
    assert.equal((await server.call("/api/v1/me", third)).status, 401);
    assert.equal((await server.call("/api/v1/me", first)).status, 200);

    assert.equal((await server.call("/api/auth/sessions", TOKENS.viewer)).status, 409);
    assert.equal((await server.call("/api/admin/sessions", first)).status, 403);
    assert.equal((await server.call("/api/admin/roles", first)).status, 403);
    assert.equal((await server.call("/api/admin/sessions", admin)).body.data.sessions[0].user, "ana");
    assert.equal((await server.call("/api/admin/users/nobody/sign-out", admin, {})).status, 404);
    assert.equal((await server.call("/api/admin/users/ana/sign-out", admin, {})).status, 200);
    assert.equal((await server.call("/api/v1/me", first)).status, 401);
    assert.equal((await server.login("ana", PASSWORD)).status, 200, "the account is as it was");
    assert.ok(server.system.audit.some((entry) => entry.action === "user.sign_out" && entry.target === "ana"));

    const roles = (await server.call("/api/admin/roles", admin)).body.data.roles as any[];
    const operator = roles.find((item) => item.role === "operator");
    assert.ok(operator.permissions.includes("inhibit") && !operator.permissions.includes("administer"));
    assert.deepEqual(operator.users.map((person: any) => [person.actor, person.kind]), [["ana", "user"], ["operator-1", "token"]]);
    assert.ok(!JSON.stringify(roles).includes("digest"));
  } finally {
    server.close();
  }
});

test("the address a proxy sends is believed only when switched on and from this computer", () => {
  const request = (peer: string, header?: string) =>
    ({ socket: { remoteAddress: peer }, headers: header === undefined ? {} : { "x-forwarded-for": header } }) as unknown as IncomingMessage;
  const off = build().api;
  const on = build({ SYNWAVE_TRUST_PROXY: "1" }).api;
  assert.equal(off.clientAddress(request("127.0.0.1", "10.0.0.7")), "127.0.0.1");
  assert.equal(on.clientAddress(request("127.0.0.1", "10.0.0.7")), "10.0.0.7");
  assert.equal(on.clientAddress(request("::ffff:127.0.0.1", "fe80::1")), "fe80::1");
  assert.equal(on.clientAddress(request("10.0.0.9", "10.0.0.7")), "10.0.0.9");
  for (const wrong of [undefined, "10.0.0.7, 10.0.0.8", "not an address"]) assert.equal(on.clientAddress(request("127.0.0.1", wrong)), "127.0.0.1");
});
