// =============================================================================
// SYNWAVE - tests/dab-multiplex.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Handing a multiplex to the DAB chain service: off by default, a confirmation
// and the permission are needed, only what can be a configuration is written,
// and the order and what became of it reach the audit. The service is played by
// the test here; tests/dab-multiplex-chain.test.ts runs the real one.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { MULTIPLEX_MAX, multiplexProblem } from "../src/dabMultiplex.ts";
import type { Role } from "../src/contract.ts";
import { build, data } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-apply-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const statistics = join(folder, "statistics.json");
const request = join(folder, "request.json");
beforeEach(() => rmSync(request, { force: true }));

const START = Date.parse("2000-01-01T00:00:00Z");
const CONF = "[ensemble]\nid = 4FFF\nlabel = Lab\n\n[subchannel 1]\nbitrate_kbps = 64\nlevel = 3\n\n[service 4001]\nlabel = One\ncomponent = 1 dab+\n";

/** What the service writes, at `ms` of the test clock. */
function service(ms: number, apply: Record<string, unknown> | null | undefined = {}) {
  writeFileSync(statistics, JSON.stringify({
    schema_version: "1.1", service: "synwave-chain", origin: "SIMULATED", timestamp: new Date(START + ms).toISOString(),
    state: "running", uptime_s: 1, sources: [], processes: [], mux: null, encoders: [],
    ...(apply === null ? {} : { apply: { request_id: null, action: null, state: "idle", detail: "", revision: "0".repeat(64), can_revert: false, ...apply } }),
  }));
}

const on = () => build({ SYNWAVE_DAB_CHAIN_FILE: statistics, SYNWAVE_DAB_APPLY_FILE: request });
type Bench = ReturnType<typeof build>;
const view = (bench: Bench) => data(bench.get("/api/v1/dab/multiplex"));
const apply = (bench: Bench, parameters: Record<string, unknown> = { multiplex: CONF, confirm: true }, role: Role = "engineer") =>
  bench.post("/api/v1/dab/multiplex", role, bench.command(role, "multiplex.apply", "multiplex", parameters));
const revert = (bench: Bench, confirm = true) =>
  bench.post("/api/v1/dab/multiplex/revert", "engineer", bench.command("engineer", "multiplex.revert", "multiplex", { confirm }));
const reason = (response: ReturnType<Bench["get"]>) => (response.body.error as { details?: { reason?: string } }).details?.reason;
const written = () => JSON.parse(readFileSync(request, "utf8")) as Record<string, string>;
const audit = (bench: Bench) => bench.system.audit.map((entry) => `${entry.action} ${entry.outcome}`);

test("off by default: nothing is offered and nothing is written", () => {
  service(0);
  const bench = build({ SYNWAVE_DAB_CHAIN_FILE: statistics });
  assert.deepEqual([view(bench).enabled, view(bench).can_apply, view(bench).state], [false, false, null]);
  const answer = apply(bench);
  assert.deepEqual([answer.status, reason(answer)], [409, "apply_not_enabled"]);
  assert.equal(existsSync(request), false);
});

test("the request file needs the statistics file, another one", () => {
  assert.throws(() => loadConfig({ SYNWAVE_DAB_APPLY_FILE: request }), /SYNWAVE_DAB_CHAIN_FILE/);
  assert.throws(() => loadConfig({ SYNWAVE_DAB_APPLY_FILE: statistics, SYNWAVE_DAB_CHAIN_FILE: statistics }), /another/);
});

test("an engineer applies with a confirmation; the order and its result are audited", () => {
  service(0);
  const bench = on();
  assert.deepEqual([view(bench).can_apply, view(bench).can_revert, view(bench).state], [true, false, "idle"]);
  const answer = apply(bench);
  assert.equal(answer.status, 200);
  assert.equal(data(answer).resource.state, "pending");
  const sent = written();
  assert.deepEqual([sent.service, sent.action, sent.multiplex], ["synwave-apply", "apply", CONF]);
  assert.equal(reason(apply(bench)), "request_pending");
  service(1000, { request_id: sent.request_id, action: "apply", state: "applying" });
  bench.advance(1000);
  assert.deepEqual([view(bench).state, view(bench).can_apply], ["applying", false]);
  service(2000, { request_id: sent.request_id, action: "apply", state: "applied", revision: "a".repeat(64), can_revert: true });
  bench.advance(1000);
  assert.deepEqual([view(bench).state, view(bench).can_apply, view(bench).can_revert], ["applied", true, true]);
  bench.advance(1000);
  assert.deepEqual(audit(bench).filter((line) => line.startsWith("multiplex.")), ["multiplex.apply ACCEPTED", "multiplex.apply INVALID_STATE", "multiplex.result APPLIED"]);

  service(3000, { request_id: sent.request_id, action: "apply", state: "applied", can_revert: true });
  assert.equal(revert(bench).status, 200);
  const back = written();
  assert.deepEqual([back.action, back.multiplex], ["revert", undefined]);
  assert.notEqual(back.request_id, sent.request_id);
});

test("a refusal of the service is shown with its words and audited", () => {
  service(0);
  const bench = on();
  apply(bench);
  service(1000, { request_id: written().request_id, action: "apply", state: "rejected", detail: "mux: line 7: bad value" });
  bench.advance(1000);
  assert.deepEqual([view(bench).state, view(bench).detail], ["rejected", "mux: line 7: bad value"]);
  assert.ok(audit(bench).includes("multiplex.result REJECTED"));
});

test("nobody takes the request: no answer, and a new one may be sent", () => {
  service(0);
  const bench = on();
  apply(bench);
  service(61_000);
  bench.advance(61_000);
  assert.deepEqual([view(bench).state, view(bench).can_apply], ["no_answer", true]);
  service(121_000);
  bench.advance(60_000);
  assert.ok(audit(bench).includes("multiplex.result NO_ANSWER"));
});

test("without the permission, the confirmation, a running service or an earlier one, nothing is written", () => {
  service(0);
  const bench = on();
  for (const role of ["viewer", "operator"] as const) assert.equal(apply(bench, undefined, role).status, 403, role);
  assert.equal(reason(apply(bench, { multiplex: CONF })), "confirmation_required");
  assert.equal(reason(revert(bench, false)), "confirmation_required");
  assert.equal(reason(revert(bench)), "nothing_to_revert");
  service(0, null); // a service that takes no configurations
  assert.equal(reason(apply(bench)), "chain_not_reporting");
  service(0);
  bench.advance(6000); // and one that stopped
  assert.deepEqual([view(bench).link, view(bench).can_apply], ["stale", false]);
  assert.equal(reason(apply(bench)), "chain_not_reporting");
  assert.equal(existsSync(request), false);
});

test("what cannot be a configuration is refused before it is written", () => {
  service(0);
  const bench = on();
  for (const [text, words] of [
    ["", "text of"], [5, "text of"], [`${CONF}#${"x".repeat(MULTIPLEX_MAX)}`, "larger"], [`${CONF}\u0000`, "control"],
    ["label = x\n", "inside a section"], [`${CONF}[weather]\n`, "unknown section"], [`${CONF}[subchannel 1]\n`, "used once"],
    [`${CONF}[subchannel 64]\n`, "used once"], [`${CONF}[ensemble]\n`, "one [ensemble]"], ["[ensemble]\nid = 1\n", "no sub-channel"],
    [`${CONF}rm -rf\n`, "key = value"],
  ] as const) {
    const answer = apply(bench, { multiplex: text, confirm: true });
    assert.equal(answer.status, 400, String(words));
    assert.ok((answer.body.error as { message: string }).message.includes(words), String(words));
  }
  assert.equal(existsSync(request), false);
  assert.equal(multiplexProblem(CONF.replaceAll("\n", "\r\n")), null);
});

const NETWORK = { zmq_enabled: true, watch_multiplex: false, inputs: [{ subchannel: 1, address: "127.0.0.1", port: 9201 }], destinations: [] };

test("network settings are applied alone or with the multiplex, only where the service takes them", () => {
  service(0);
  const bench = on();
  assert.equal(view(bench).takes_network, false);
  assert.equal(reason(apply(bench, { network: NETWORK, confirm: true })), "network_not_taken");
  service(0, { takes_network: true });
  assert.equal(view(bench).takes_network, true);
  for (const network of [null, "on", { other: 1 }, { zmq_enabled: "yes" }, { inputs: {} }, { destinations: new Array(17).fill({}) }]) {
    assert.equal(apply(bench, { network, confirm: true }).status, 400, JSON.stringify(network));
  }
  assert.equal(apply(bench, { confirm: true }).status, 400);
  assert.equal(reason(apply(bench, { network: NETWORK })), "confirmation_required");
  assert.equal(apply(bench, { network: NETWORK, confirm: true }).status, 200);
  assert.deepEqual([written().network, "multiplex" in written()], [NETWORK, false]);
  rmSync(request, { force: true });
  assert.equal(apply(bench, { multiplex: CONF, network: NETWORK, confirm: true }).status, 200);
  assert.deepEqual([written().network, written().multiplex], [NETWORK, CONF]);
});

const SOURCE = { subchannel: 1, codec: "aac", input: "https://radio.example/live", channel_mode: "mono", sbr: false, silence_after_s: 30, tls_verify: true };

test("audio sources: written with a confirmation, only to a service that takes them, and only when their switch is on", () => {
  service(0);
  const old = on();
  assert.equal(reason(apply(old, { sources: [SOURCE], confirm: true })), "sources_not_taken");
  service(0, { takes_sources: true });
  const bench = on();
  assert.deepEqual([view(bench).takes_sources, view(bench).sources_on], [true, true]);
  assert.equal(reason(apply(bench, { sources: [SOURCE] })), "confirmation_required");
  assert.equal(apply(bench, { sources: [SOURCE], confirm: true }, "operator").status, 403);
  bench.system.stationSwitches.write({ sources: false });
  assert.equal(reason(apply(bench, { sources: [SOURCE], confirm: true })), "feature_off");
  assert.equal(existsSync(request), false);
  // Taking the chosen sources away is never refused.
  assert.equal(apply(bench, { sources: [], confirm: true }).status, 200);
  assert.deepEqual((written() as Record<string, unknown>).sources, []);
  rmSync(request);
  bench.system.stationSwitches.write({ sources: true });
  assert.equal(apply(bench, { sources: [SOURCE], confirm: true }).status, 200);
  const sent = written() as Record<string, unknown>;
  assert.deepEqual([sent.sources, "multiplex" in sent], [[SOURCE], false]);
});

test("audio sources: what cannot be one is not written", () => {
  service(0, { takes_sources: true });
  const bench = on();
  const changes: Record<string, unknown>[] = [
    ...["command:ls", "-i", "file:../x.wav", "file:/etc/passwd", "file:a/../../x", "file:-x", "file:concat:a", "sdp:..",
      "https://user:secret@radio.example/", "https://radio.example/a b", "https://radio.example/a\nsbr = on",
      "https://radio.example/`id`", "ftp://radio.example/a", "alsa:-d", `http://${"a".repeat(900)}`].map((input) => ({ input })),
    { codec: "opus" }, { codec: "mp2" }, { channel_mode: "dual_mono" }, { sbr: "on" }, { silence_after_s: 3601 }, { subchannel: 64 },
    { subchannel: "1" }, { pad_file: "x" }, { tls_verify: 1 }, { input: "alsa:default" },
  ];
  for (const change of changes) {
    const answer = apply(bench, { sources: [{ ...SOURCE, ...change }], confirm: true });
    assert.equal(answer.status, 400, JSON.stringify(change));
  }
  for (const sources of [{}, "x", [SOURCE, SOURCE]]) assert.equal(apply(bench, { sources, confirm: true }).status, 400);
  assert.equal(existsSync(request), false);
});

test("who may only read is not shown where the EDI goes or where the audio comes from", () => {
  writeFileSync(statistics, JSON.stringify({
    schema_version: "1.3", service: "synwave-chain", origin: "SIMULATED", timestamp: new Date(START).toISOString(), state: "running", uptime_s: 1,
    sources: [{ subchannel: 1, source: "external", bitrate_kbps: 64, codec: "aac", input: "https", channel_mode: "mono",
      audio: { state: "ok", restarts: 0, starved_frames: 2, level: { peak_dbfs: [-6, -7], rms_dbfs: [-9, -10], hold_dbfs: [-6, -7], clip: [false, false], silent: false, silent_s: 0 } } }],
    processes: [], mux: null, encoders: [],
    audio_settings: [{ subchannel: 1, codec: "aac", input: "https://radio.example/live", channel_mode: "mono", sbr: false, silence_after_s: null, tls_verify: true, chosen: true }],
    network: { zmq_enabled: true, watch_multiplex: false, inputs: [{ subchannel: 2, address: "192.0.2.7", port: 9201 }],
      destinations: [{ id: 1, kind: "udp", address: "192.0.2.10", port: 12000, pft: false, fec: null, enabled: true }] },
  }));
  const bench = on();
  const told = (role: Role) => JSON.stringify(data(bench.get("/api/v1/telemetry/dab", role)));
  const engineer = told("engineer");
  for (const address of ["radio.example", "192.0.2.7", "192.0.2.10"]) assert.ok(engineer.includes(address), address);
  const viewer = told("viewer");
  for (const address of ["radio.example", "192.0.2.7", "192.0.2.10", "127.0.0.1"]) assert.ok(!viewer.includes(address), address);
  const chain = (data(bench.get("/api/v1/telemetry/dab", "viewer")).chain as { subchannels: Record<string, any>[]; audio_settings: Record<string, any>[] });
  assert.deepEqual([chain.subchannels[0]?.codec, chain.subchannels[0]?.input_kind, chain.subchannels[0]?.audio.level.peak_dbfs], ["aac", "https", [-6, -7]]);
  assert.equal(chain.audio_settings[0]?.input, null);
  for (const url of ["/api/v1/settings", "/api/v1/configs"]) {
    const values = data(bench.get(url, "viewer"));
    const held = (values.values ?? values.settings) as Record<string, unknown>;
    for (const [name, value] of Object.entries(held)) if (name.endsWith(".edi_destination")) assert.equal(value, "", `${url} ${name}`);
  }
});

test("the signalling and packet mode sections of the multiplexer are accepted, in any transmission mode", () => {
  // docs/examples/multiplex_signalling.conf of SYNWAVE-MUX.
  const example = readFileSync(new URL("./fixtures/multiplex_signalling.conf", import.meta.url), "utf8");
  assert.equal(multiplexProblem(example), null);
  for (const mode of [1, 2, 3, 4]) assert.equal(multiplexProblem(CONF.replace("[ensemble]", `[ensemble]\nmode = ${mode}`)), null);
  const data = "[service E1C00001]\nlabel = Data\ncomponent = 1 packet\n[component E1C00001 0]\nscid = 1\npacket_address = 1\ndata_type = 60\n";
  assert.equal(multiplexProblem(`${CONF}\n${data}`), null);
  for (const section of ["[component 4001]", "[frequency am 1]", "[linkage 10000]", "[other_service]", "[change 4001 x]", "[ensemble 1]", "[anything]"]) {
    assert.match(multiplexProblem(`${CONF}\n${section}\n`) ?? "", /unknown section/, section);
  }
});
