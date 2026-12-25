// =============================================================================
// SYNWAVE - tests/maintenance.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Information, log, diagnostics and restart of the server program.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AnalyzerService } from "../src/analyzerService.ts";
import { createSynwaveServer } from "../src/app.ts";
import { LINES_KEPT, LogBook, redact } from "../src/logbook.ts";
import type { Maintenance } from "../src/maintenance.ts";
import { build, TOKENS, removeFolder } from "./helpers.ts";

const data = mkdtempSync(join(tmpdir(), "synwave-maintenance-"));
after(() => removeFolder(data));

async function serve(env: Record<string, string> = {}, extra: Partial<Maintenance> = {}) {
  const bench = build(env);
  const maintenance: Maintenance = { log: new LogBook(), ...extra };
  const server = createSynwaveServer(bench.api, undefined, maintenance);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, role: keyof typeof TOKENS | "nobody", body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(role === "nobody" ? {} : { authorization: `Bearer ${TOKENS[role]}` }), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    return { status: response.status, cache: response.headers.get("cache-control"), body: (await response.json()) as any };
  };
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { ...bench, maintenance, call, close };
}

const ROUTES = ["/api/admin/system", "/api/admin/system/logs", "/api/admin/system/diagnostics"];

test("only an administrator reads the information, the log and the diagnostics", async () => {
  const bench = await serve();
  for (const path of ROUTES) {
    assert.equal((await bench.call(path, "nobody")).status, 401);
    for (const role of ["viewer", "operator", "engineer", "service"] as const) assert.equal((await bench.call(path, role)).status, 403);
    const answer = await bench.call(path, "administrator");
    assert.equal(answer.status, 200);
    assert.equal(answer.cache, "no-store");
  }
  bench.close();
});

test("the information says how the server is, with the disk only when there is a data folder", async () => {
  const bench = await serve();
  const info = (await bench.call("/api/admin/system", "administrator")).body.data;
  assert.equal(info.service, "SYNWAVE-SERVER");
  assert.equal(info.transmit, "inhibited");
  assert.equal(info.health, "ONLINE");
  assert.deepEqual(info.mqtt, { configured: false, connected: false });
  assert.equal(info.data.persisted, false);
  assert.equal(info.data.disk, null);
  assert.equal(info.restart_available, false);
  bench.close();

  const kept = await serve({ SYNWAVE_DATA_DIR: data, SYNWAVE_MQTT_URL: "mqtts://broker.invalid" }, { mqttConnected: () => true });
  const second = (await kept.call("/api/admin/system", "administrator")).body.data;
  assert.equal(second.data.persisted, true);
  assert.ok(second.data.disk.total_bytes > 0);
  assert.deepEqual(second.mqtt, { configured: true, connected: true });
  kept.close();
});

test("the diagnostics carry no secret, path, broker address or name of a person", async () => {
  const password = randomUUID();
  const url = `mqtts://somebody:${password}@broker.invalid`;
  const bench = await serve({ SYNWAVE_DATA_DIR: data, SYNWAVE_MQTT_URL: url });
  bench.maintenance.log.add("error", `MQTT: cannot reach ${url} with Bearer ${TOKENS.engineer}`);
  bench.prepared("t1");
  bench.step("t1", "commit");
  bench.system.record({ actor: "administrator-1", role: "administrator", action: "user.create", target: "somebody-else", outcome: "ACCEPTED" });
  const answer = await bench.call("/api/admin/system/diagnostics", "administrator");
  const text = JSON.stringify(answer.body);
  for (const secret of [password, ...Object.values(TOKENS), "broker.invalid", data, JSON.stringify(data).slice(1, -1), "somebody-else", "engineer-1", "\"beta\":\"two\""]) {
    assert.equal(text.includes(secret), false, secret);
  }
  const bundle = answer.body.data;
  assert.equal(bundle.format, "synwave-diagnostics/1");
  assert.deepEqual(bundle.setting_names, ["alpha", "beta"]);
  assert.equal(bundle.config.data_dir, true);
  assert.ok(bundle.audit.some((entry: any) => entry.action === "config.commit" && entry.role === "engineer"));
  assert.equal(bench.system.audit.at(-1)?.action, "system.diagnostics");
  bench.close();
});

test("a restart is off unless switched on, needs the confirmation and is written to the audit", async () => {
  let restarts = 0;
  const restart = () => void (restarts += 1);
  const off = await serve({}, { restart });
  const refused = await off.call("/api/admin/system/restart", "administrator", { confirm: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.details.reason, "restart_disabled");
  off.close();

  const none = await serve({ SYNWAVE_RESTART_ENABLED: "1" });
  assert.equal((await none.call("/api/admin/system/restart", "administrator", { confirm: true })).body.error.details.reason, "restart_unavailable");
  none.close();

  const bench = await serve({ SYNWAVE_RESTART_ENABLED: "1" }, { restart });
  assert.equal((await bench.call("/api/admin/system/restart", "service", { confirm: true })).status, 403);
  assert.equal((await bench.call("/api/admin/system/restart", "administrator", {})).body.error.details.reason, "confirmation_missing");
  assert.equal((await bench.call("/api/admin/system/restart", "administrator", "{")).status, 400);
  assert.equal(restarts, 0);
  assert.equal((await bench.call("/api/admin/system/restart", "administrator", { confirm: true })).status, 200);
  await new Promise((done) => setTimeout(done, 900));
  assert.equal(restarts, 1);
  assert.deepEqual(bench.system.audit.filter((entry) => entry.action === "system.restart").map((entry) => entry.outcome),
    ["PERMISSION_DENIED", "confirmation_missing", "INVALID_SCHEMA", "ACCEPTED"]);
  bench.close();
});

test("the log keeps the last lines, without secrets, and the console still writes", () => {
  const written: unknown[][] = [];
  const sink = { log: (...args: unknown[]) => void written.push(args), info: () => undefined, warn: () => undefined, error: () => undefined };
  const original = sink.log;
  const book = new LogBook(() => new Date(0));
  const stop = book.capture(sink);
  sink.log("password=%s", "hunter2");
  assert.deepEqual(written, [["password=%s", "hunter2"]]);
  assert.deepEqual(book.entries(), [{ timestamp_utc: "1970-01-01T00:00:00.000Z", level: "info", message: "password=[removed]" }]);
  stop();
  assert.equal(sink.log, original);
  for (let index = 0; index < LINES_KEPT + 5; index += 1) book.add("warning", `line ${index}`);
  assert.equal(book.entries().length, LINES_KEPT);
  assert.equal(book.entries()[0]?.message, "line 5");
  assert.equal(redact('{"token": "abc"} s.0123456789abcdefgh ' + "a".repeat(64)).includes("abc\""), false);
  assert.equal(redact("s.0123456789abcdefgh " + "a".repeat(64)), "[removed] [removed]");
});

test("a restart is refused for a moment after a start", async () => {
  let restarts = 0;
  const bench = await serve({ SYNWAVE_RESTART_ENABLED: "1" }, { restart: () => void (restarts += 1), restartMinUptimeS: 3600 });
  const answer = await bench.call("/api/admin/system/restart", "administrator", { confirm: true });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.error.details.reason, "restart_too_soon");
  assert.ok(answer.body.error.details.retry_after_s > 0);
  assert.equal(restarts, 0);
  bench.close();
});

test("the analyzer service is switched by leaving a request, confirmed and audited", async () => {
  const none = await serve({}, {});
  assert.deepEqual((await none.call("/api/admin/system", "administrator")).body.data.analyzer_service, { available: false });
  assert.equal((await none.call("/api/admin/system/analyzer", "administrator", { on: true, confirm: true })).body.error.details.reason, "analyzer_unavailable");
  none.close();

  const work = mkdtempSync(join(tmpdir(), "synwave-control-"));
  const program = join(work, "analyzer");
  const service = new AnalyzerService(join(work, "control"), program, join(work, "analyzer.off"), join(work, "report.json"));
  const bench = await serve({}, { analyzer: service });
  const order = (body: unknown, role: "administrator" | "operator" = "administrator") => bench.call("/api/admin/system/analyzer", role, body);
  assert.equal((await order({ on: true, confirm: true })).body.error.details.reason, "analyzer_not_installed");
  mkdirSync(program);
  writeFileSync(join(work, "analyzer.off"), "off");
  assert.equal((await order({ on: true, confirm: true }, "operator")).status, 403);
  assert.equal((await order({ on: "yes", confirm: true })).body.error.details.reason, "bad_request");
  assert.equal((await order({ on: true })).body.error.details.reason, "confirmation_missing");
  assert.equal((await order({ on: true, confirm: true })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(work, "control", "analyzer.json"), "utf8")), { on: true });
  writeFileSync(join(work, "report.json"), JSON.stringify({ on: false, ok: true, finished_at: "2030-01-01T00:00:00Z" }));
  assert.deepEqual((await bench.call("/api/admin/system", "administrator")).body.data.analyzer_service,
    { available: true, installed: true, on: false, pending: true, last: { on: false, ok: true, finished_at: "2030-01-01T00:00:00Z" } });
  assert.ok(bench.system.audit.some((entry) => entry.action === "system.analyzer" && entry.outcome === "ACCEPTED"));
  bench.close();
  rmSync(work, { recursive: true, force: true });
});
