// =============================================================================
// SYNWAVE - tests/transmitter-state.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyChain } from "../src/auditChain.ts";
import { loadConfig } from "../src/config.ts";
import { CANONICAL_STATES, canonicalState, type TransmitterState } from "../src/contract.ts";
import { build, data } from "./helpers.ts";

const cases = JSON.parse(readFileSync(new URL("../schemas/conformance/canonical-states.json", import.meta.url), "utf8")) as {
  states: string[];
  transmitter_equivalents: Record<TransmitterState, string[]>;
};

const view = (bench: ReturnType<typeof build>) => data(bench.get("/api/v1/transmitter"));

test("the canonical states are those of SYNWAVE-CORE and each operating state reads as one of its equivalents", () => {
  assert.deepEqual([...CANONICAL_STATES], cases.states);
  for (const [state, equivalents] of Object.entries(cases.transmitter_equivalents)) {
    assert.ok(equivalents.includes(canonicalState(state as TransmitterState, true)), state);
  }
});

test("the transmitter carries the canonical state and its reason", () => {
  const bench = build();
  assert.deepEqual([view(bench).canonical_state, view(bench).reason], ["DISARMED_READY", "NO_CONFIG"]);
  bench.prepared("txn-state");
  bench.step("txn-state", "commit");
  assert.deepEqual([view(bench).canonical_state, view(bench).reason], ["DISARMED_READY", null]);
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  assert.equal(view(bench).reason, "OPERATOR");
  bench.fault("critical_fault");
  assert.deepEqual([view(bench).canonical_state, view(bench).reason], ["FAULT_LATCHED", null]);
});

test("a unit that reads as armed, or is not read, is never shown as disarmed", () => {
  const armed = build();
  armed.fault("armed");
  assert.equal(view(armed).canonical_state, "ARMED_MUTED");
  const silent = build();
  silent.fault("link_lost");
  silent.advance(60_000);
  assert.equal(view(silent).canonical_state, "DISCOVERY");
});

test("the capabilities say that nothing arms and that no figure is known", () => {
  const capabilities = data(build().get("/api/v1/capabilities"));
  assert.equal(capabilities.arm, false);
  assert.equal(capabilities.transmit, "never");
  assert.equal(capabilities.dac_module, null);
  assert.deepEqual(capabilities.max_carriers, { fm: null, dab: null });
  assert.deepEqual(capabilities.services, ["programme", "rds", "nodes"]);
});

test("the export is the trail as JSONL, noted in itself, and unsigned without a key", () => {
  const bench = build();
  bench.fault("sensor_fault");
  const out = data(bench.get("/api/v1/audit/export", "auditor"));
  const entries = (out.jsonl as string).trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.length, out.entries);
  assert.equal(entries.at(-1).action, "audit.export");
  assert.equal(entries.at(-1).actor, "auditor-1");
  assert.equal(entries.at(-1).hash, out.head);
  assert.equal(verifyChain(entries).intact, true);
  assert.equal(out.sha256, createHash("sha256").update(out.jsonl).digest("hex"));
  assert.deepEqual([out.signature, out.public_key], [null, null]);
  assert.equal(bench.get("/api/v1/audit/export", "viewer").status, 403);
});

test("with an Ed25519 key the export is signed, and another kind of file stops the start", () => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-audit-"));
  try {
    const file = join(folder, "audit.pem");
    writeFileSync(file, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
    const bench = build({ SYNWAVE_AUDIT_SIGNING_KEY_FILE: file });
    const out = data(bench.get("/api/v1/audit/export", "administrator"));
    assert.equal(verify(null, Buffer.from(out.jsonl), out.public_key, Buffer.from(out.signature, "base64")), true);
    writeFileSync(file, "not a key");
    assert.throws(() => loadConfig({ SYNWAVE_AUDIT_SIGNING_KEY_FILE: file }), /cannot be read as a private key/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
