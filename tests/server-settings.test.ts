// =============================================================================
// SYNWAVE - tests/server-settings.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The settings of the server program: who reaches them, what is saved, what
// survives a restart and that no secret is among them.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Api } from "../src/api.ts";
import { createSynwaveServer } from "../src/app.ts";
import { parseSecurity } from "../src/security.ts";
import { EDITABLE_KEYS, GROUPS, ServerSettings, SETTING_KEYS, SETTINGS_FILE } from "../src/serverSettings.ts";
import { System } from "../src/system.ts";
import { keep, removeFolder, securityDocument, TOKENS } from "./helpers.ts";

const folders: string[] = [];
const folder = () => (folders.push(mkdtempSync(join(tmpdir(), "synwave-settings-"))), folders.at(-1) as string);
after(() => folders.forEach(removeFolder));

const PASSWORD = "a-long-enough-password";
const ADDRESSES = ["stations.url", "analyzer.url", "mqtt.broker", "notices.webhook_url", "notices.syslog_host", "notices.smtp_host",
  "notices.email_to", "notices.telegram_chats"];

async function serve(env: Record<string, string>) {
  const warnings: string[] = [];
  const settings = ServerSettings.load(env, (message) => warnings.push(message));
  const system = keep(new System(settings.config));
  const api = new Api(system, parseSecurity(securityDocument()));
  const server = createSynwaveServer(api, undefined, undefined, settings);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method,
      headers: { ...(token === "" ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const read = async (token = TOKENS.administrator) => call("GET", "/api/admin/settings", token);
  const put = (changes: unknown, token = TOKENS.administrator) => call("PUT", "/api/admin/settings", token, { changes });
  const item = async (key: string) =>
    (await read()).body.data.groups.flatMap((group: any) => group.items).find((entry: any) => entry.key === key);
  const close = () => {
    server.closeAllConnections();
    server.close();
    system.closeDatabase();
  };
  return { settings, system, api, warnings, call, read, put, item, close };
}

test("only an administrator reads and writes the settings", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder() });
  assert.equal((await bench.read("")).status, 401);
  for (const role of ["viewer", "operator", "engineer", "service"] as const) {
    assert.equal((await bench.read(TOKENS[role])).status, 403);
    assert.equal((await bench.put({ "session.duration_s": 600 }, TOKENS[role])).status, 403);
  }
  assert.equal(bench.settings.config.sessionTtlMs, 43_200_000);
  bench.close();
});

test("every setting is listed in a group with its value, factory value and where it comes from", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder(), SYNWAVE_WS_MAX_CLIENTS: "8" });
  const view = (await bench.read()).body.data;
  assert.equal(view.restart_pending, false);
  assert.deepEqual(view.groups.map((group: any) => group.id), [...GROUPS]);
  const items = view.groups.flatMap((group: any) => group.items);
  assert.deepEqual(items.map((entry: any) => entry.key).sort(), [...SETTING_KEYS].sort());
  for (const entry of items) {
    assert.match(entry.key, /^[a-z]+(\.[a-z0-9_]+)+$/);
    assert.ok(["integer", "boolean", "text", "choice"].includes(entry.type), entry.key);
    assert.equal(typeof entry.value, entry.type === "integer" ? "number" : entry.type === "boolean" ? "boolean" : "string", entry.key);
    assert.equal(typeof entry.default, typeof entry.value, entry.key);
    if (entry.editable && entry.type === "integer") assert.ok(entry.min <= entry.value && entry.value <= entry.max, entry.key);
  }
  assert.deepEqual(await bench.item("session.duration_s"), {
    key: "session.duration_s", type: "integer", value: 43_200, default: 43_200, min: 300, max: 604_800, unit: "s",
    editable: true, applies: "now", source: "default",
  });
  assert.deepEqual([(await bench.item("network.ws_max_clients")).source, (await bench.item("network.ws_max_clients")).value], ["environment", 8]);
  // Nothing that opens the network or touches the transmitter is changed from here.
  for (const key of ["network.host", "network.allowed_origins", "panel.arm", "system.arm_enabled", "system.require_ceiling",
    "system.restart_enabled", "updates.simulate", "mqtt.authenticated"]) assert.ok(!EDITABLE_KEYS.includes(key), key);
  for (const key of ["updates.upload", "updates.github", "panel.pin", "security.auth_failures_per_minute", "security.login_failures_per_address",
    "system.audit_retention_days", "mqtt.broker", "notices.webhook_url", "notices.syslog_host", "notices.smtp_host", "notices.email_to",
    "notices.telegram_chats", "analyzer.url", "stations.url"]) assert.ok(EDITABLE_KEYS.includes(key), key);
  bench.close();
});

test("the duration of a session applies to new sessions, is saved and survives a restart", async () => {
  const data = folder();
  const env = { SYNWAVE_DATA_DIR: data, SYNWAVE_SESSION_TTL_MS: "3600000" };
  let bench = await serve(env);
  await bench.api.accounts.create("ana", "administrator", PASSWORD);
  const lasts = async () => {
    const before = Date.now();
    const login = await bench.call("POST", "/api/auth/login", "", { user: "ana", password: PASSWORD });
    return Math.round((Date.parse(login.body.data.expires_at) - before) / 1000);
  };
  assert.ok(Math.abs((await lasts()) - 3600) <= 5);
  const answer = await bench.put({ "session.duration_s": 900, "panel.session_s": 120 });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.data.restart_pending, false);
  assert.ok(Math.abs((await lasts()) - 900) <= 5);
  assert.equal(bench.settings.config.panelSessionMs, 120_000);
  assert.deepEqual(JSON.parse(readFileSync(join(data, SETTINGS_FILE), "utf8")), { version: 1, values: { "session.duration_s": 900, "panel.session_s": 120 } });
  assert.deepEqual(readdirSync(data).filter((name) => name.endsWith(".part")), []);
  const audit = bench.system.audit.filter((entry) => entry.action === "server_settings.write");
  assert.deepEqual(audit.map((entry) => [entry.target, entry.outcome, entry.reason]), [
    ["session.duration_s", "ACCEPTED", "3600 -> 900"], ["panel.session_s", "ACCEPTED", "300 -> 120"],
  ]);
  bench.close();

  bench = await serve(env);
  assert.equal(bench.settings.config.sessionTtlMs, 900_000);
  assert.deepEqual([(await bench.item("session.duration_s")).value, (await bench.item("session.duration_s")).source], [900, "saved"]);
  // null goes back to what the environment says.
  assert.equal((await bench.put({ "session.duration_s": null })).status, 200);
  assert.equal(bench.settings.config.sessionTtlMs, 3_600_000);
  assert.equal((await bench.item("session.duration_s")).source, "environment");
  bench.close();
});

test("a change is taken whole or not at all, and the refusal names the key", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder() });
  const cases: [Record<string, unknown>, string, string][] = [
    [{ "session.duration_s": 299 }, "session.duration_s", "out_of_range"],
    [{ "session.duration_s": 604_801 }, "session.duration_s", "out_of_range"],
    [{ "session.duration_s": "600" }, "session.duration_s", "wrong_type"],
    [{ "network.host": "0.0.0.0" }, "network.host", "read_only"],
    [{ "system.arm_enabled": null }, "system.arm_enabled", "read_only"],
    [{ "no.such": 1 }, "no.such", "unknown_key"],
    [{ "analyzer.dab_mask": "none" }, "analyzer.dab_mask", "not_a_choice"],
    [{ "notices.name": "two\nlines" }, "notices.name", "out_of_range"],
    [{ "system.backup_keep": 3, "session.duration_s": 1 }, "session.duration_s", "out_of_range"],
  ];
  for (const [changes, key, reason] of cases) {
    const answer = await bench.put(changes);
    assert.equal(answer.status, 400, key);
    assert.equal(answer.body.error.code, "INVALID_SCHEMA");
    assert.deepEqual(answer.body.error.details, { key, reason });
  }
  assert.equal((await bench.put({})).status, 400);
  assert.equal((await bench.call("PUT", "/api/admin/settings", TOKENS.administrator, "{")).status, 400);
  assert.equal(bench.settings.config.backup.keep, 7);
  assert.equal((await bench.item("system.backup_keep")).source, "default");
  assert.ok(bench.system.audit.some((entry) => entry.target === "network.host" && entry.outcome === "read_only"));
  bench.close();
});

test("a setting that needs a restart says so until the server starts again", async () => {
  const env = { SYNWAVE_DATA_DIR: folder() };
  let bench = await serve(env);
  const answer = await bench.put({ "stations.orders_per_minute": 5, "notices.language": "es" });
  assert.equal(answer.body.data.restart_pending, true);
  assert.equal(bench.settings.config.stationOrdersPerMinute, 60);
  assert.equal((await bench.item("stations.orders_per_minute")).value, 5);
  bench.close();
  bench = await serve(env);
  assert.equal(bench.settings.config.stationOrdersPerMinute, 5);
  assert.equal(bench.settings.config.notices.language, "es");
  assert.equal((await bench.read()).body.data.restart_pending, false);
  bench.close();
});

test("every editable setting takes its limits and comes back after a restart", async () => {
  const env = { SYNWAVE_DATA_DIR: folder() };
  let bench = await serve(env);
  // Addresses have their own shapes and need what goes with them; they are tried apart.
  const items = (await bench.read()).body.data.groups.flatMap((group: any) => group.items)
    .filter((entry: any) => entry.editable && !ADDRESSES.includes(entry.key));
  for (const end of ["min", "max"]) {
    const changes = Object.fromEntries(items.map((entry: any) => [entry.key,
      entry.type === "integer" ? entry[end] : entry.type === "boolean" ? end === "max" : entry.type === "choice" ? entry.choices.at(end === "max" ? -1 : 0) : end]));
    const answer = await bench.put(changes);
    assert.equal(answer.status, 200, JSON.stringify(answer.body.error));
    bench.close();
    bench = await serve(env);
    assert.deepEqual(bench.warnings, []);
    for (const [key, value] of Object.entries(changes)) assert.equal((await bench.item(key)).value, value, key);
  }
  bench.close();
});

test("without a data folder everything is read only", async () => {
  const bench = await serve({});
  const items = (await bench.read()).body.data.groups.flatMap((group: any) => group.items);
  assert.ok(items.every((entry: any) => entry.editable === false));
  const answer = await bench.put({ "session.duration_s": 600 });
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.body.error.details, { key: "session.duration_s", reason: "no_data_folder" });
  bench.close();
});

test("a saved file that cannot be used never stops the server", () => {
  const warnings: string[] = [];
  const broken = folder();
  writeFileSync(join(broken, SETTINGS_FILE), "{");
  assert.equal(ServerSettings.load({ SYNWAVE_DATA_DIR: broken }, (message) => warnings.push(message)).config.sessionTtlMs, 43_200_000);
  assert.ok(readdirSync(broken).some((name) => name.startsWith(`${SETTINGS_FILE}.bad-`)));
  const strange = folder();
  writeFileSync(join(strange, SETTINGS_FILE), JSON.stringify({ version: 1, values: { "network.host": "0.0.0.0", "session.duration_s": 1, "panel.session_s": 90 } }));
  const settings = ServerSettings.load({ SYNWAVE_DATA_DIR: strange }, (message) => warnings.push(message));
  assert.deepEqual([settings.config.host, settings.config.sessionTtlMs, settings.config.panelSessionMs], ["127.0.0.1", 43_200_000, 90_000]);
  assert.equal(warnings.length, 3);
});

test("no secret, key or path of one is in the answer or the saved file", async () => {
  const data = folder();
  const secret = `${randomUUID()}${randomUUID()}`;
  const file = (name: string, text: string) => {
    const path = join(data, name);
    writeFileSync(path, text);
    return path;
  };
  const digest = createHash("sha256").update(secret).digest("hex");
  const env = {
    SYNWAVE_DATA_DIR: data,
    SYNWAVE_MQTT_URL: `mqtts://somebody:${secret}@broker.invalid/path?key=${secret}`,
    SYNWAVE_MQTT_USERNAME: "somebody", SYNWAVE_MQTT_PASSWORD: secret,
    SYNWAVE_METRICS_TOKEN_SHA256: digest,
    SYNWAVE_SECURITY_FILE: file("tokens-file.json", "{}"),
    SYNWAVE_SECRET_KEY_FILE: file("secret-file.key", secret),
    SYNWAVE_NOTICE_WEBHOOK_URL: `https://hooks.invalid/${secret}`, SYNWAVE_NOTICE_KEY_FILE: file("notice-file.key", secret),
    SYNWAVE_NOTICE_TELEGRAM_CHAT_ID: "12345", SYNWAVE_NOTICE_TELEGRAM_TOKEN: secret.slice(0, 40),
    SYNWAVE_BACKUP_DIR: data, SYNWAVE_BACKUP_PASSPHRASE_FILE: file("passphrase-file", secret),
  };
  const bench = await serve(env);
  await bench.put({ "session.duration_s": 600 });
  for (const text of [JSON.stringify((await bench.read()).body), readFileSync(join(data, SETTINGS_FILE), "utf8")]) {
    for (const hidden of [secret, secret.slice(0, 40), digest, "tokens-file", "secret-file", "notice-file", "passphrase-file", "somebody"]) {
      assert.ok(!text.includes(hidden), hidden);
    }
  }
  assert.equal((await bench.item("mqtt.broker")).value, "mqtts://broker.invalid");
  bench.close();
});

test("the ways of updating, signing in and the audit days are changed at once", async () => {
  const env = { SYNWAVE_DATA_DIR: folder() };
  let bench = await serve(env);
  const changes = {
    "updates.upload": true, "updates.github": true, "panel.pin": true, "security.auth_failures_per_minute": 3,
    "security.login_failures_per_address": 0, "system.audit_retention_days": 30,
  };
  const answer = await bench.put(changes);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.data.restart_pending, false);
  const { config } = bench.settings;
  assert.deepEqual([config.update.upload, config.update.github, config.panelPin, config.authFailuresPerMinute, config.loginFailuresPerAddress, config.auditRetentionDays],
    [true, true, true, 3, 0, 30]);
  assert.equal((await bench.call("GET", "/api/auth/panel", TOKENS.administrator)).body.data.pin, true);
  bench.close();
  bench = await serve(env);
  assert.deepEqual([bench.settings.config.update.github, bench.settings.config.panelPin], [true, true]);
  bench.close();
});

test("an address is validated, shown without what may be secret, and waits for a restart", async () => {
  const data = folder();
  const env = { SYNWAVE_DATA_DIR: data };
  let bench = await serve(env);
  const refusals: [string, string, string][] = [
    ["mqtt.broker", "mqtt://user:pass@127.0.0.1", "bad_address"],
    ["mqtt.broker", "http://127.0.0.1", "bad_address"],
    ["mqtt.broker", "mqtt://127.0.0.1/a b", "bad_address"],
    ["mqtt.broker", "mqtt://broker.invalid:1883", "conflict"],
    ["analyzer.url", "http://127.0.0.1:8472/?token=1", "bad_address"],
    ["analyzer.url", "http://analyzer.invalid", "conflict"],
    ["stations.url", "http://stations.invalid", "bad_address"],
    ["stations.url", "https://127.0.0.1", "bad_address"],
    ["notices.webhook_url", "ftp://hooks.invalid", "bad_address"],
    ["notices.syslog_host", "host/with/path", "bad_address"],
    ["notices.email_to", "nobody", "bad_address"],
    ["notices.telegram_chats", "x", "bad_address"],
  ];
  for (const [key, value, reason] of refusals) {
    const answer = await bench.put({ [key]: value });
    assert.equal(answer.status, 400, value);
    assert.deepEqual(answer.body.error.details, { key, reason }, value);
  }
  const answer = await bench.put({ "analyzer.url": "http://127.0.0.1:8472", "mqtt.broker": "ws://127.0.0.1:9001/secret-path" });
  assert.equal(answer.status, 200, JSON.stringify(answer.body.error));
  assert.equal(answer.body.data.restart_pending, true);
  const broker = await bench.item("mqtt.broker");
  assert.deepEqual([broker.value, broker.redacted], ["ws://127.0.0.1:9001", true]);
  assert.ok(!JSON.stringify((await bench.read()).body).includes("secret-path"));
  assert.ok(!JSON.stringify(bench.system.audit).includes("secret-path"));
  bench.close();
  bench = await serve(env);
  assert.equal(bench.settings.config.mqttUrl, "ws://127.0.0.1:9001/secret-path");
  assert.equal(bench.settings.config.analyzer.url, "http://127.0.0.1:8472");
  // Empty switches the link off.
  assert.equal((await bench.put({ "analyzer.url": "" })).status, 200);
  bench.settings.forget("analyzer.url", "");
  assert.equal((await bench.item("analyzer.url")).source, "default");
  bench.close();
});

test("a password or token of the installation never goes to another computer", async () => {
  const data = folder();
  writeFileSync(join(data, "token"), "t".repeat(32));
  const bench = await serve({
    SYNWAVE_DATA_DIR: data, SYNWAVE_ANALYZER_URL: "https://analyzer.invalid", SYNWAVE_ANALYZER_TOKEN_FILE: join(data, "token"),
    SYNWAVE_MQTT_URL: "mqtts://broker.invalid", SYNWAVE_MQTT_USERNAME: "station", SYNWAVE_MQTT_PASSWORD: "p".repeat(20),
  });
  for (const [key, value] of [["analyzer.url", "https://other.invalid"], ["mqtt.broker", "mqtts://other.invalid"]] as const) {
    assert.deepEqual((await bench.put({ [key]: value })).body.error.details, { key, reason: "holds_a_secret" });
  }
  // The same computer on another port, and this computer, are fine.
  assert.equal((await bench.put({ "analyzer.url": "https://analyzer.invalid:9443", "mqtt.broker": "mqtts://127.0.0.1" })).status, 200);
  bench.close();
});

test("the saved settings travel in a backup and come back with it", async () => {
  const bench = await serve({ SYNWAVE_DATA_DIR: folder() });
  await bench.api.accounts.create("ana", "administrator", PASSWORD);
  await bench.put({ "session.duration_s": 900, "system.backup_keep": 3 });
  const made = await bench.call("POST", "/api/admin/backup", TOKENS.administrator, { passphrase: "a long passphrase" });
  assert.equal(made.status, 200, JSON.stringify(made.body.error));
  const backup = made.body.data;
  await bench.put({ "session.duration_s": 1200, "system.backup_keep": null, "panel.session_s": 90 });
  const checked = await bench.call("POST", "/api/admin/backup/verify", TOKENS.administrator, { passphrase: "a long passphrase", backup });
  assert.equal(checked.body.data.server_settings, 2);
  const restored = await bench.call("POST", "/api/admin/backup/restore", TOKENS.administrator, { passphrase: "a long passphrase", backup, confirm: true });
  assert.equal(restored.status, 200, JSON.stringify(restored.body.error));
  assert.equal(restored.body.data.settings_left_out, undefined);
  assert.equal(bench.settings.config.sessionTtlMs, 900_000);
  assert.equal(bench.settings.config.backup.keep, 3);
  assert.equal(bench.settings.config.panelSessionMs, 300_000);
  assert.deepEqual(bench.settings.document()?.values, { "session.duration_s": 900, "system.backup_keep": 3 });
  assert.deepEqual(bench.settings.restore({ "network.host": "0.0.0.0", "panel.session_s": 90 }), ["network.host"]);
  assert.equal(bench.settings.config.panelSessionMs, 90_000);
  bench.close();
});
