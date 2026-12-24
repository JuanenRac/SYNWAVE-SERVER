// =============================================================================
// SYNWAVE - tests/analyzer.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The link to the RF analyzer against a pretend analyzer on this computer.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { FAULT_SPECS } from "../src/catalog.ts";
import { build, data, removeFolder } from "./helpers.ts";

const folders: string[] = [];
const closers: (() => void)[] = [];
after(() => {
  for (const close of closers) close();
  for (const folder of folders) removeFolder(folder);
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "synwave-analyzer-"));
  folders.push(path);
  return path;
}

async function fakeAnalyzer(token = "") {
  const fake = {
    url: "",
    sequence: 1,
    state: "ok",
    stale: false,
    passed: true as boolean | null,
    mode: "ok" as "ok" | "silent" | "garbage" | "other" | "error",
    asked: [] as string[],
    methods: new Set<string>(),
    waterfall: { rows: [] } as Record<string, unknown>,
  };
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    fake.asked.push(path);
    fake.methods.add(request.method ?? "");
    if (fake.mode === "silent") return;
    if (token !== "" && request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end("{}");
      return;
    }
    if (fake.mode === "error") return void response.writeHead(500).end("{}");
    if (fake.mode === "garbage") return void response.end("<html>");
    if (fake.mode === "other") return void response.end(JSON.stringify({ status: "ok" }));
    const head = {
      state: fake.state, error: null, sequence: fake.sequence, age_s: 1, stale: fake.stale, origin: "synthetic", simulated: true,
      level_unit: "dBFS", calibrated: false,
    };
    const mask = { status: "ok", masks: { other_cases: { passed: fake.passed, worst_margin_db: fake.passed ? 3 : -4.5, worst_offset_hz: 970000 } } };
    const body = path.endsWith("/dab") ? { ...head, dab: fake.passed === null ? { status: "no_dab_signal" } : { status: "ok", mask } }
      : path.endsWith("/fm") ? { ...head, fm: { status: "not_an_fm_frequency" } }
      : path.endsWith("/spectrum") ? { ...head, spectrum: { bin_hz: 1000, levels: [-80, -20] } }
      : path.endsWith("/waterfall") ? { ...head, ...fake.waterfall }
      : { ...head, receive_only: true, frequency_hz: 227360000, channel: { power: -12 } };
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

const PARTS = ["", "/spectrum", "/waterfall", "/fm", "/dab"];

test("without an address nothing is asked, nothing is shown and there is no analyzer", async () => {
  const bench = build();
  await bench.system.analyzer.poll();
  for (const part of PARTS) {
    const answer = data(bench.get(`/api/v1/analyzer${part}`));
    assert.equal(answer.enabled, false);
    assert.equal(answer.link, "off");
    assert.equal(answer.reading, null);
  }
  assert.equal(data(bench.get("/api/v1/capabilities")).analyzer, false);
  assert.equal(data(bench.get("/api/v1/analyzer")).mask.exceeded, null);
});

test("the five answers of the analyzer are offered with the sessions and roles of the server", async () => {
  const token = randomUUID();
  const file = join(folder(), "token");
  writeFileSync(file, `${token}\n`);
  const fake = await fakeAnalyzer(token);
  const bench = build({ SYNWAVE_ANALYZER_URL: `${fake.url}/`, SYNWAVE_ANALYZER_TOKEN_FILE: file });
  assert.equal(data(bench.get("/api/v1/analyzer")).link, "waiting");
  await bench.system.analyzer.poll();
  assert.equal(data(bench.get("/api/v1/capabilities")).analyzer, true);
  assert.equal(data(bench.get("/api/v1/analyzer")).reading.channel.power, -12);
  assert.deepEqual(data(bench.get("/api/v1/analyzer/spectrum")).reading.spectrum.levels, [-80, -20]);
  assert.deepEqual(data(bench.get("/api/v1/analyzer/waterfall")).reading.rows, []);
  assert.equal(data(bench.get("/api/v1/analyzer/fm")).reading.fm.status, "not_an_fm_frequency");
  const dab = data(bench.get("/api/v1/analyzer/dab"));
  assert.equal(dab.link, "ok");
  assert.equal(dab.reading.simulated, true);
  assert.equal(dab.reading.calibrated, false);
  assert.deepEqual([...fake.methods], ["GET"]);
  for (const part of PARTS) {
    assert.equal(bench.get(`/api/v1/analyzer${part}`, "auditor").status, 403);
    assert.equal(bench.api.handle({ method: "GET", url: `/api/v1/analyzer${part}`, address: "nobody" }).status, 401);
  }
  assert.ok(!JSON.stringify(bench.get("/api/v1/analyzer").body).includes(`"${token}"`));
});

test("a waterfall can be asked smaller, keeping the peaks, and is whole without asking", async () => {
  const levels = Array.from({ length: 1000 }, (_, at) => (at === 777 ? -5 : -90));
  const rows = [1, 2, 3].map((sequence) => ({ sequence, center_hz: 100e6, simulated: true, levels }));
  const fake = await fakeAnalyzer();
  fake.waterfall = { bin_hz: 100, first_offset_hz: -50000, rows };
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url });
  await bench.system.analyzer.poll();
  const reading = (query: string) => data(bench.get(`/api/v1/analyzer/waterfall${query}`)).reading;
  assert.deepEqual(reading("").rows, rows);
  assert.equal(reading("").bin_hz, 100);
  const small = reading("?rows=2&cols=256");
  assert.deepEqual(small.rows.map((row: { sequence: number }) => row.sequence), [2, 3]);
  assert.equal(small.rows[0].levels.length, 256);
  assert.equal(small.rows[0].center_hz, 100e6);
  assert.equal(small.rows[0].levels.filter((level: number) => level === -5).length, 1, "one narrow signal stays one");
  assert.equal(small.rows[0].levels.indexOf(-5), 199); // the stretch of levels 777 to 780
  assert.equal(small.bin_hz, (100 * 1000) / 256);
  assert.equal(small.first_offset_hz, -50000);
  assert.equal(reading("?rows=1").rows[0].levels.length, 1000);
  assert.equal(reading("?rows=600&cols=4096").rows.length, 3);
  assert.equal(reading("?cols=4096").bin_hz, 100);
  for (const query of ["?rows=0", "?rows=601", "?cols=0", "?cols=16385", "?cols=a", "?rows=", "?rows=1.5"]) {
    const answer = bench.get(`/api/v1/analyzer/waterfall${query}`);
    assert.equal((answer.body.error as { code: string }).code, "INVALID_SCHEMA", query);
  }
  assert.equal(bench.get("/api/v1/analyzer/waterfall?rows=2", "auditor").status, 403);
});

test("the large documents are asked again only for a new measurement, and the age goes on", async () => {
  const fake = await fakeAnalyzer();
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url });
  await bench.system.analyzer.poll();
  assert.equal(fake.asked.length, 5);
  fake.stale = true;
  await bench.system.analyzer.poll();
  assert.equal(fake.asked.length, 6);
  assert.equal(data(bench.get("/api/v1/analyzer/waterfall")).reading.stale, true);
  bench.advance(2000);
  const answer = data(bench.get("/api/v1/analyzer"));
  assert.equal(answer.link_age_ms, 2000);
  assert.equal(answer.reading.age_s, 3);
  fake.sequence = 2;
  await bench.system.analyzer.poll();
  assert.equal(fake.asked.length, 11);
});

test("an analyzer that does not answer as one leaves nothing to show", async () => {
  const fake = await fakeAnalyzer();
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url, SYNWAVE_ANALYZER_TIMEOUT_MS: "200" });
  for (const [mode, link] of [["silent", "unreachable"], ["garbage", "invalid"], ["other", "invalid"], ["error", "invalid"]] as const) {
    fake.mode = "ok";
    await bench.system.analyzer.poll();
    assert.equal(data(bench.get("/api/v1/analyzer/dab")).link, "ok");
    fake.mode = mode;
    await bench.system.analyzer.poll();
    for (const part of PARTS) {
      const answer = data(bench.get(`/api/v1/analyzer${part}`));
      assert.equal(answer.link, link, mode);
      assert.equal(answer.reading, null, mode);
      assert.equal(answer.link_age_ms, null, mode);
    }
  }
  const nobody = build({ SYNWAVE_ANALYZER_URL: "http://127.0.0.1:1" });
  await nobody.system.analyzer.poll();
  assert.equal(data(nobody.get("/api/v1/analyzer")).link, "unreachable");
});

test("a token the analyzer does not take is said so", async () => {
  const fake = await fakeAnalyzer(randomUUID());
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url });
  await bench.system.analyzer.poll();
  assert.equal(data(bench.get("/api/v1/analyzer")).link, "refused");
});

test("a poll that stops coming back is no answer", async () => {
  const fake = await fakeAnalyzer();
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url });
  await bench.system.analyzer.poll();
  bench.advance(60_000);
  assert.equal(data(bench.get("/api/v1/analyzer")).link, "unreachable");
  assert.equal(data(bench.get("/api/v1/analyzer")).reading, null);
});

const alarms = (bench: ReturnType<typeof build>) =>
  [...bench.system.alarms.values()].filter((alarm) => alarm.code === "DAB_MASK_EXCEEDED" && alarm.active);

test("the mask alarm follows two measurements in a row, never the lack of them", async () => {
  const fake = await fakeAnalyzer();
  const bench = build({ SYNWAVE_ANALYZER_URL: fake.url });
  const measure = async (passed: boolean | null, sequence = fake.sequence + 1) => {
    fake.mode = "ok";
    fake.passed = passed;
    fake.sequence = sequence;
    await bench.system.analyzer.poll();
    bench.advance(1000);
  };
  const before = bench.system.transmitter;
  await measure(false);
  assert.equal(alarms(bench).length, 0, "one odd block says nothing");
  await measure(false, fake.sequence);
  assert.equal(alarms(bench).length, 0, "the same measurement counts once");
  await measure(false);
  const [alarm] = alarms(bench);
  assert.ok(alarm);
  assert.equal(alarm.severity, "WARNING");
  assert.equal(alarm.latched, false);
  assert.equal(alarm.source, "rf-analyzer");
  assert.match(alarm.activation_condition ?? "", /other_cases: margin -4\.5 dB at 970000 Hz \(simulated signal\)/);
  assert.equal(bench.system.transmitter, before, "a warning changes nothing");
  assert.equal(data(bench.get("/api/v1/analyzer")).mask.exceeded, true);

  await measure(null);
  await measure(true);
  await measure(null);
  await measure(true);
  assert.equal(alarms(bench).length, 1, "passes with a gap between them are not in a row");
  fake.mode = "garbage";
  await bench.system.analyzer.poll();
  bench.advance(60_000);
  assert.equal(alarms(bench).length, 1, "no answer closes nothing");
  fake.stale = true;
  await measure(true);
  await measure(true);
  assert.equal(alarms(bench).length, 1, "an old measurement closes nothing");
  fake.stale = false;
  await measure(true);
  await measure(true);
  assert.equal(alarms(bench).length, 0);
});

test("an alarm kept over a restart waits for a measurement, and closes when the analyzer is taken away", async () => {
  const fake = await fakeAnalyzer();
  const dataDir = folder();
  const first = build({ SYNWAVE_ANALYZER_URL: fake.url, SYNWAVE_DATA_DIR: dataDir });
  fake.passed = false;
  for (const sequence of [2, 3]) {
    fake.sequence = sequence;
    await first.system.analyzer.poll();
  }
  first.advance(1000);
  assert.equal(alarms(first).length, 1);
  const again = build({ SYNWAVE_ANALYZER_URL: fake.url, SYNWAVE_DATA_DIR: dataDir });
  again.advance(1000);
  assert.equal(alarms(again).length, 1);
  const without = build({ SYNWAVE_DATA_DIR: dataDir });
  without.advance(1000);
  assert.equal(alarms(without).length, 0);
});

test("the alarm is the fault of the catalog of SYNWAVE-CORE", () => {
  const fault = FAULT_SPECS.get("DAB_MASK_EXCEEDED");
  assert.ok(fault);
  assert.equal(fault.severity, "WARNING");
  assert.equal(fault.latched, false);
});

test("an address or a token that cannot be used stops the start, without repeating it", () => {
  const secret = "secret-part";
  const refused = (env: Record<string, string>, name: RegExp) =>
    assert.throws(() => loadConfig(env), (error: Error) => name.test(error.message) && !error.message.includes(secret));
  refused({ SYNWAVE_ANALYZER_URL: secret }, /SYNWAVE_ANALYZER_URL/);
  refused({ SYNWAVE_ANALYZER_URL: `ftp://${secret}` }, /http or https/);
  refused({ SYNWAVE_ANALYZER_URL: `https://user:${secret}@host` }, /cannot carry/);
  refused({ SYNWAVE_ANALYZER_URL: "http://192.0.2.1:8095" }, /ALLOW_PLAINTEXT/);
  refused({ SYNWAVE_ANALYZER_URL: "http://127.0.0.1:8095", SYNWAVE_ANALYZER_TOKEN_FILE: join(folder(), secret) }, /TOKEN_FILE/);
  refused({ SYNWAVE_ANALYZER_DAB_MASK: secret }, /DAB_MASK/);
  refused({ SYNWAVE_ANALYZER_POLL_MS: "1" }, /POLL_MS/);
  assert.equal(loadConfig({ SYNWAVE_ANALYZER_URL: "https://analyzer.example" }).analyzer.url, "https://analyzer.example");
  assert.equal(loadConfig({ SYNWAVE_ANALYZER_URL: "http://192.0.2.1:8095", SYNWAVE_ANALYZER_ALLOW_PLAINTEXT: "1" }).analyzer.mask, "other_cases");
});
