// =============================================================================
// SYNWAVE - tests/alarms.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Delays, acknowledgement and history of the alarms, and the notices sent about them.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseAlarmDelays } from "../src/alarmTiming.ts";
import { loadConfig } from "../src/config.ts";
import { EXPIRE_MS, FAILING_MS, Notices, QUEUE_MAX, type Post } from "../src/notices.ts";
import { build, data, resource } from "./helpers.ts";

function folder(run: (write: (name: string, text: string) => string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "synwave-alarms-"));
  try {
    run((name, text) => {
      const path = join(dir, name);
      writeFileSync(path, text);
      return path;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a delayed alarm waits for its cause to last, and to be gone", () => folder((write) => {
  const file = write("delays.json", JSON.stringify({ SIM_SENSOR_FAULT: { raise_ms: 2000, clear_ms: 3000 } }));
  const bench = build({ SYNWAVE_ALARM_DELAYS_FILE: file });
  const active = () => bench.system.activeAlarm("SIM_SENSOR_FAULT");
  bench.fault("sensor_fault");
  bench.advance(1999);
  assert.equal(active(), undefined);
  // A cause that goes and comes back starts its delay again.
  bench.fault("sensor_fault", false);
  bench.fault("sensor_fault");
  bench.advance(1999);
  assert.equal(active(), undefined);
  bench.advance(1);
  const raised = active();
  assert.ok(raised);
  bench.fault("sensor_fault", false);
  bench.advance(2999);
  assert.ok(active());
  bench.fault("sensor_fault");
  bench.fault("sensor_fault", false);
  bench.advance(2999);
  assert.equal(active()?.alarm_id, raised.alarm_id);
  bench.advance(1);
  assert.equal(active(), undefined);
}));

test("without a file every alarm follows its cause at once, and a critical one never waits", () => folder((write) => {
  const file = write("delays.json", JSON.stringify({ TELEMETRY_STALE: { raise_ms: 60_000 } }));
  for (const env of [{}, { SYNWAVE_ALARM_DELAYS_FILE: file }] as Record<string, string>[]) {
    const bench = build(env);
    bench.fault("critical_fault");
    assert.ok(bench.system.activeAlarm("SIM_CRITICAL_FAULT"));
    bench.fault("sensor_fault");
    assert.ok(bench.system.activeAlarm("SIM_SENSOR_FAULT"));
  }
}));

test("only alarms that do not protect the RF can be delayed, and a wrong file stops the start", () => folder((write) => {
  for (const wrong of [null, [], { SIM_CRITICAL_FAULT: {} }, { RF_MUTE_UNCONFIRMED: { raise_ms: 1 } }, { UNKNOWN: {} },
    { TELEMETRY_STALE: 5 }, { TELEMETRY_STALE: { raise: 1 } }, { TELEMETRY_STALE: { raise_ms: -1 } },
    { TELEMETRY_STALE: { clear_ms: 1.5 } }, { TELEMETRY_STALE: { clear_ms: 3_600_001 } }]) {
    assert.throws(() => parseAlarmDelays(wrong), /alarm delays file/, JSON.stringify(wrong));
  }
  assert.deepEqual(parseAlarmDelays({ TELEMETRY_STALE: {} }), { TELEMETRY_STALE: { raise_ms: 0, clear_ms: 0 } });
  assert.throws(() => loadConfig({ SYNWAVE_ALARM_DELAYS_FILE: join(tmpdir(), randomUUID()) }), /cannot be read/);
  assert.throws(() => loadConfig({ SYNWAVE_ALARM_DELAYS_FILE: write("broken.json", "{") }), /not valid JSON/);
}));

test("a closed alarm stays as history, keeps the time it closed, and the first one who saw it", () => {
  const bench = build();
  bench.fault("sensor_fault");
  const id = bench.system.activeAlarm("SIM_SENSOR_FAULT")!.alarm_id;
  bench.advance(1000);
  bench.fault("sensor_fault", false);
  const closedAt = bench.clock.wall().toISOString();
  bench.advance(5000);
  const ack = (role: "operator" | "engineer") => resource(bench.post(`/api/v1/alarms/${id}/acknowledge`, role, bench.command(role, "alarm.acknowledge", id)));
  assert.equal(ack("operator").updated_at, closedAt);
  assert.equal(ack("engineer").acknowledged_by, "operator-1");
  const [kept] = data(bench.get("/api/v1/alarms")).alarms as { active: boolean; updated_at: string }[];
  assert.equal(kept?.active, false);
  assert.equal(kept?.updated_at, closedAt);
  assert.equal(bench.system.events.filter((event) => event.event_type === "ALARM_ACKNOWLEDGED").length, 1);
});

const KEY = "a-key-made-up-for-tests";

function channel(answers: number[] = [], minSeverity = "ERROR") {
  const bench = build();
  const sent: { body: Record<string, unknown>; raw: string; signature: string }[] = [];
  const post: Post = async (_url, init) => {
    const status = answers.shift() ?? 204;
    if (status === 0) throw new Error("no route");
    if (status < 300) sent.push({ body: JSON.parse(init.body), raw: init.body, signature: init.headers["X-Synwave-Signature"] as string });
    return { status };
  };
  const notices = new Notices(bench.system, { url: "https://example.invalid/hook", key: KEY, minSeverity: minSeverity as "ERROR" }, post);
  return { bench, notices, sent };
}

test("an alarm is told when raised and when closed, signed; lesser ones are not", async () => {
  const { bench, notices, sent } = channel();
  bench.fault("sensor_fault");
  assert.equal(notices.waiting, 0);
  bench.fault("critical_fault");
  await notices.flush();
  const id = bench.system.activeAlarm("SIM_CRITICAL_FAULT")!.alarm_id;
  bench.fault("critical_fault", false);
  bench.post("/api/v1/maintenance/clear-fault", "service", bench.command("service", "fault.clear", id, { alarm_id: id }));
  await notices.flush();
  assert.deepEqual(sent.map((notice) => [notice.body.kind, notice.body.code, notice.body.alarm_id]),
    [["raised", "SIM_CRITICAL_FAULT", id], ["cleared", "SIM_CRITICAL_FAULT", id]]);
  for (const notice of sent) assert.equal(notice.signature, `sha256=${createHmac("sha256", KEY).update(notice.raw).digest("hex")}`);
});

test("a notice that fails is tried again later, one refused for good is dropped", async () => {
  const { bench, notices, sent } = channel([0, 503, 204, 400]);
  bench.fault("critical_fault");
  await notices.flush();
  await notices.flush();
  assert.equal(notices.waiting, 1);
  bench.advance(10_000);
  await notices.flush();
  bench.advance(29_999);
  await notices.flush();
  assert.equal(sent.length, 0);
  bench.advance(1);
  await notices.flush();
  assert.equal(sent.length, 1);
  bench.fault("link_lost");
  bench.advance(5000);
  await notices.flush();
  assert.equal(notices.dropped, 1);
  assert.equal(notices.waiting, 0);
});

test("an hour of failures raises its alarm, which is not sent and goes when a notice gets through", async () => {
  const { bench, notices, sent } = channel([500, 500], "INFO");
  bench.fault("critical_fault");
  await notices.flush();
  bench.advance(FAILING_MS);
  await notices.flush();
  bench.advance(1);
  assert.ok(bench.system.activeAlarm("NOTIFY_CHANNEL_FAILED"));
  assert.equal(notices.waiting, 1);
  bench.advance(FAILING_MS);
  await notices.flush();
  bench.advance(1);
  assert.equal(bench.system.activeAlarm("NOTIFY_CHANNEL_FAILED"), undefined);
  await notices.flush();
  assert.ok(sent.every((notice) => notice.body.code !== "NOTIFY_CHANNEL_FAILED"));
});

test("the queue is limited and what is too old is dropped", async () => {
  const { bench, notices, sent } = channel([], "INFO");
  for (let turn = 0; turn < QUEUE_MAX; turn += 1) {
    bench.fault("sensor_fault");
    bench.fault("sensor_fault", false);
  }
  assert.equal(notices.waiting, QUEUE_MAX);
  assert.equal(notices.dropped, QUEUE_MAX);
  bench.advance(EXPIRE_MS);
  const before = sent.length;
  await notices.flush();
  assert.ok(sent.slice(before).every((notice) => notice.body.code !== "SIM_SENSOR_FAULT"));
});

test("a webhook is off by default and needs a safe address and a key", () => folder((write) => {
  assert.equal(loadConfig({}).notices.url, "");
  const key = write("key", `${KEY}\n`);
  const env = (url: string, file = key) => ({ SYNWAVE_NOTICE_WEBHOOK_URL: url, SYNWAVE_NOTICE_KEY_FILE: file });
  assert.equal(loadConfig(env("https://example.invalid/x")).notices.key, KEY);
  assert.equal(loadConfig(env("http://127.0.0.1:9/x")).notices.minSeverity, "ERROR");
  assert.throws(() => loadConfig(env("http://example.invalid/x")), /https/);
  assert.throws(() => loadConfig(env("nowhere")), /not an address/);
  assert.throws(() => loadConfig(env(`https://someone:${randomUUID()}@example.invalid/`)), /user or a password/);
  assert.throws(() => loadConfig(env("https://example.invalid/x", "")), /needs a key/);
  assert.throws(() => loadConfig(env("https://example.invalid/x", write("short", "abc"))), /16 characters/);
  assert.throws(() => loadConfig({ SYNWAVE_NOTICE_MIN_SEVERITY: "LOUD" }), /must be one of/);
}));
