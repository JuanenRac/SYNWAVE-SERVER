// =============================================================================
// SYNWAVE - tests/dab-chain.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The statistics file of the DAB chain service: off by default, bounded and
// checked, and old or unreadable is unknown, never the last figures.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { CHAIN_FILE_MAX } from "../src/dabChain.ts";
import { build, data } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "synwave-chain-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const file = join(folder, "statistics.json");
const START = "2000-01-01T00:00:00.000+00:00";

/** What synwave_chain.py writes, at the time the test clock starts. */
const statistics = (changes: Record<string, unknown> = {}) => ({
  schema_version: "1.0", service: "synwave-chain", origin: "SIMULATED", timestamp: START, state: "running", uptime_s: 12.5,
  ensemble: { eid: "4FFF", label: "Laboratory", short_label: null },
  sources: [{ subchannel: 1, source: "silence", bitrate_kbps: 64 }],
  processes: [
    { name: "mux", state: "running", pid: 10, restarts: 1, stalls: 0, last_exit: -9, uptime_s: 3 },
    { name: "encoder-1", state: "running", pid: 11, restarts: 2, stalls: 1, last_exit: null, uptime_s: 12.5 },
  ],
  mux: { service: "synwave-muxd", frames: 500, alarms: 0, inputs: [{ subchannel: 1, state: "ok", underruns: 3 }, { subchannel: 5, state: "silence", underruns: 0 }] },
  encoders: [{ subchannel: 1, status: { frames: 490 } }],
  ...changes,
});
const write = (value: unknown) => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
const chainOf = (bench: ReturnType<typeof build>) => (bench.get("/api/v1/telemetry/dab").body.data as { chain?: Record<string, any> }).chain;
const on = () => build({ SYNWAVE_DAB_CHAIN_FILE: file });

test("off by default: the answer has no chain", () => {
  write(statistics());
  assert.equal(chainOf(build()), undefined);
});

test("a current file is shown: ensemble, sub-channels, frames, restarts and age", () => {
  write(statistics());
  const bench = on();
  bench.advance(1500);
  const chain = chainOf(bench)!;
  assert.deepEqual([chain.link, chain.origin, chain.age_ms, chain.state], ["ok", "SIMULATED", 1500, "running"]);
  assert.deepEqual(chain.ensemble, { eid: "4FFF", label: "Laboratory", short_label: null });
  assert.deepEqual([chain.frames, chain.alarms, chain.restarts, chain.stalls], [500, 0, 3, 1]);
  assert.deepEqual(chain.subchannels, [
    { id: 1, source: "silence", bitrate_kbps: 64, input_state: "ok", underruns: 3, encoder_frames: 490, level_left: null, level_right: null },
    { id: 5, source: null, bitrate_kbps: null, input_state: "silence", underruns: 0, encoder_frames: null, level_left: null, level_right: null },
  ]);
  assert.equal(chain.processes[0].pid, undefined);
});

test("what an older service or a stopped program does not write is null, not zero", () => {
  write(statistics({ ensemble: undefined, mux: null, encoders: [{ subchannel: 1, status: null }], sources: [{ subchannel: 1, source: "silence" }] }));
  const chain = chainOf(on())!;
  assert.deepEqual([chain.link, chain.ensemble, chain.frames, chain.alarms], ["ok", null, null, null]);
  assert.deepEqual(chain.subchannels, [{ id: 1, source: "silence", bitrate_kbps: null, input_state: null, underruns: null, encoder_frames: null, level_left: null, level_right: null }]);
});

test("ZeroMQ levels, the switched off input, further destinations and live changes are shown as written", () => {
  write(statistics({
    mux: {
      frames: 500, alarms: 1, multiplex_updates: 2, multiplex_refused: "the sub-channels changed",
      inputs: [{ subchannel: 1, state: "ok", underruns: 0, level_left: 16384, level_right: 32767 }, { subchannel: 5, state: "disabled", underruns: 0 }],
      destinations: [
        { destination: 1, kind: "udp", enabled: true, packets: 40, errors: 1 },
        { destination: 2, kind: "tcp", enabled: false, packets: 0, connected: false, connections: 0, discarded: 0 },
      ],
    },
  }));
  const chain = chainOf(on())!;
  assert.deepEqual([chain.link, chain.multiplex_updates, chain.multiplex_refused], ["ok", 2, "the sub-channels changed"]);
  assert.deepEqual(chain.subchannels.map((item: any) => [item.input_state, item.level_left, item.level_right]), [["ok", 16384, 32767], ["disabled", null, null]]);
  assert.deepEqual(chain.destinations, [
    { id: 1, kind: "udp", enabled: true, packets: 40, errors: 1, connected: null, connections: null, discarded: null },
    { id: 2, kind: "tcp", enabled: false, packets: 0, errors: null, connected: false, connections: 0, discarded: 0 },
  ]);
  // An empty reason is none, and a level out of its range spoils the file.
  write(statistics({ mux: { frames: 1, alarms: 0, multiplex_refused: "", inputs: [] } }));
  assert.deepEqual([chainOf(on())!.multiplex_refused, chainOf(on())!.destinations], [null, []]);
  write(statistics({ mux: { frames: 1, alarms: 0, inputs: [{ subchannel: 1, state: "ok", underruns: 0, level_left: 40000 }] } }));
  assert.equal(chainOf(on())!.link, "invalid");
});

const nothing = (chain: Record<string, any>) => {
  for (const name of ["state", "uptime_s", "ensemble", "frames", "alarms", "restarts", "stalls"]) assert.equal(chain[name], null, name);
  assert.deepEqual([chain.processes, chain.subchannels], [[], []]);
};

test("an old file is unknown and keeps only its age", () => {
  write(statistics());
  const bench = on();
  assert.equal(chainOf(bench)!.link, "ok");
  bench.advance(5001);
  const chain = chainOf(bench)!;
  assert.deepEqual([chain.link, chain.age_ms], ["stale", 5001]);
  nothing(chain);
});

test("a file that goes away or breaks is unknown, never the last one read", () => {
  write(statistics());
  const bench = on();
  assert.equal(chainOf(bench)!.frames, 500);
  write("{\"service\":");
  assert.equal(chainOf(bench)!.link, "invalid");
  nothing(chainOf(bench)!);
  rmSync(file);
  assert.equal(chainOf(bench)!.link, "unreadable");
  nothing(chainOf(bench)!);
});

test("a folder, a file too large or what is not the statistics is not accepted", () => {
  assert.notEqual(chainOf(build({ SYNWAVE_DAB_CHAIN_FILE: folder }))!.link, "ok");
  const bad: unknown[] = [
    "[]", "null", JSON.stringify(statistics()) + " ".repeat(CHAIN_FILE_MAX),
    statistics({ origin: "HARDWARE" }), statistics({ service: "other" }), statistics({ schema_version: "2.0" }),
    statistics({ timestamp: "yesterday" }), statistics({ timestamp: "2000-01-01T01:00:00Z" }), statistics({ state: "on_air" }),
    statistics({ uptime_s: -1 }), statistics({ processes: "none" }), statistics({ ensemble: { label: "x".repeat(65) } }),
    statistics({ sources: [{ subchannel: 64, source: "silence" }] }), statistics({ mux: { frames: "500", alarms: 0, inputs: [] } }),
  ];
  for (const value of bad) {
    write(value);
    const chain = chainOf(on())!;
    assert.equal(chain.link, "invalid", JSON.stringify(value).slice(0, 80));
    nothing(chain);
  }
});

test("the age that makes a file old can be set, within limits", () => {
  assert.equal(loadConfig({}).dabChain.file, "");
  assert.equal(loadConfig({ SYNWAVE_DAB_CHAIN_STALE_MS: "20000" }).dabChain.staleMs, 20000);
  for (const bad of ["10", "200000", "5s"]) assert.throws(() => loadConfig({ SYNWAVE_DAB_CHAIN_STALE_MS: bad }), /SYNWAVE_DAB_CHAIN_STALE_MS/);
});

test("the network settings in use are shown as written, and null from a service without them", () => {
  write(statistics());
  assert.equal(chainOf(on())!.network, null);
  const network = {
    zmq_enabled: true, watch_multiplex: false, inputs: [{ subchannel: 1, address: "127.0.0.1", port: 9201 }],
    destinations: [{ id: 2, kind: "tcp", address: "192.0.2.10", port: 12000, pft: false, fec: null, enabled: false }],
  };
  write(statistics({ network }));
  // The addresses are shown to who works on the equipment; a viewer gets them empty (tests/dab-multiplex.test.ts).
  const shown = (data(on().get("/api/v1/telemetry/dab", "engineer")).chain as { network: unknown }).network;
  assert.deepEqual(shown, network);
  write(statistics({ network: { ...network, zmq_enabled: "on" } }));
  assert.equal(chainOf(on())!.link, "invalid");
});
