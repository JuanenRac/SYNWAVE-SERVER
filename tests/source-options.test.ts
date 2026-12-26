// =============================================================================
// SYNWAVE - tests/source-options.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The further things of an audio source of the DAB chain: checked, handed over
// only when the service lists them, and read back without addresses for a reader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sourceNeeds, sourcesProblem } from "../src/chainSources.ts";
import { hideChainAddresses } from "../src/privacy.ts";
import type { DabChain } from "../src/dabChain.ts";

const audio = (more: Record<string, unknown> = {}) => ({ subchannel: 1, codec: "aac", input: "file:a.wav", ...more });
const packets = (list: unknown, more: Record<string, unknown> = {}) => ({ subchannel: 7, codec: "packets", packets: list, ...more });

test("test signals, a backup input and the stereo alarm are checked", () => {
  for (const input of ["test:tone", "test:tone:20", "test:tone:997", "test:tone:20000", "test:sweep", "test:noise", "test:channels"]) {
    assert.equal(sourcesProblem([audio({ input })]), null, input);
  }
  for (const input of ["test:", "test:tone:19", "test:tone:20001", "test:tone:abc", "test:silence", "test:noise:1"]) {
    assert.notEqual(sourcesProblem([audio({ input })]), null, input);
  }
  assert.equal(sourcesProblem([audio({ input_backup: "test:tone", backup_after_s: 1, backup_return_s: 0, stereo_alarm_after_s: 0 })]), null);
  assert.match(sourcesProblem([audio({ input_backup: "file:../x" })])!, /input_backup/);
  assert.match(sourcesProblem([audio({ input_backup: "command:sh" })])!, /input_backup/);
  assert.match(sourcesProblem([audio({ backup_after_s: 5 })])!, /backup_after_s/);
  assert.match(sourcesProblem([audio({ input_backup: "file:b", backup_after_s: 0 })])!, /backup_after_s/);
  assert.match(sourcesProblem([audio({ input_backup: "file:b", backup_return_s: 3601 })])!, /backup_return_s/);
  assert.match(sourcesProblem([audio({ stereo_alarm_after_s: -1 })])!, /stereo_alarm_after_s/);
});

test("a packets source names folders inside the audio folder or a datagram port", () => {
  assert.equal(sourcesProblem([packets([{ address: 1, input: "dir:epg" }, { address: 1021, input: "udp:127.0.0.1:9310" }])]), null);
  for (const bad of [[], [{ address: 0, input: "dir:a" }], [{ address: 1022, input: "dir:a" }], [{ address: 5, input: "dir:../a" }],
    [{ address: 5, input: "dir:/etc" }], [{ address: 5, input: "udp:999.0.0.1:1" }], [{ address: 5, input: "udp:127.0.0.1:0" }],
    [{ address: 5, input: "file:a" }], [{ address: 5, input: "dir:a" }, { address: 5, input: "dir:b" }], [{ address: 5, input: "dir:a", x: 1 }]]) {
    assert.notEqual(sourcesProblem([packets(bad)]), null, JSON.stringify(bad));
  }
  assert.match(sourcesProblem([packets([{ address: 1, input: "dir:a" }], { input: "file:a" })])!, /packets source holds/);
  assert.match(sourcesProblem([audio({ packets: [] })])!, /codec packets/);
});

test("each new thing asks the service for its own name", () => {
  assert.deepEqual(sourceNeeds(audio()), []);
  assert.deepEqual(sourceNeeds(audio({ input: "test:noise" })), ["test_input"]);
  assert.deepEqual(sourceNeeds(audio({ input_backup: "test:tone", stereo_alarm_after_s: 10 })), ["test_input", "input_backup", "stereo_alarm_after_s"]);
  assert.deepEqual(sourceNeeds(packets([{ address: 1, input: "dir:a" }])), ["packets"]);
});

test("who only reads is told neither the backup input nor the packet inputs", () => {
  const chain = { network: null, audio_settings: [
    { subchannel: 1, input: "file:a", input_backup: "http://example.invalid/b" },
    { subchannel: 7, input: null, packets: [{ address: 1, input: "udp:127.0.0.1:9310" }] },
  ] } as unknown as DabChain;
  const shown = hideChainAddresses(chain).audio_settings!;
  assert.deepEqual([shown[0]!.input, shown[0]!.input_backup], [null, null]);
  assert.deepEqual(shown[1]!.packets, [{ address: 1, input: null }]);
});
