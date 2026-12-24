// =============================================================================
// SYNWAVE - tests/contract.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import * as contract from "../src/contract.ts";
import { checkSchema, schemaErrors, type SchemaName } from "../src/schema.ts";

const conformance = new URL("../schemas/conformance/", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, conformance), "utf8")) as Record<string, never>;

test("the copies of the contracts were not edited here (tools/sync_contracts.py)", () => {
  const folder = new URL("../schemas/", import.meta.url);
  const record = JSON.parse(readFileSync(new URL("SOURCE.json", folder), "utf8")) as { sha256: Record<string, string> };
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".json") && name !== "SOURCE.json");
  assert.deepEqual(names.sort(), Object.keys(record.sha256).sort());
  for (const name of names) {
    const text = readFileSync(new URL(name, folder), "utf8").replaceAll("\r\n", "\n");
    assert.equal(createHash("sha256").update(text).digest("hex"), record.sha256[name], name);
  }
});

test("the shared lists of SYNWAVE-CORE are the copied file, and nothing else in src/ writes one of them again", () => {
  const root = new URL("../", import.meta.url);
  const record = JSON.parse(readFileSync(new URL("schemas/SOURCE.json", root), "utf8")) as { generated: Record<string, string> };
  const shared = readFileSync(new URL("src/shared.ts", root), "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(shared).digest("hex"), record.generated["shared.ts"]);

  const model = read("model.json") as unknown as { enums: Record<string, string[]>; responses: { api_errors: Record<string, unknown> } };
  const lists: [string, string[]][] = [...Object.entries(model.enums), ["ApiCode", Object.keys(model.responses.api_errors)]];
  const sources = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && name !== "shared.ts");
  for (const name of sources) {
    const text = readFileSync(new URL(`src/${name.replaceAll("\\", "/")}`, root), "utf8");
    // Every array literal of texts in the file.
    for (const literal of text.match(/\[\s*"[^[\]]*\]/g) ?? []) {
      const values = new Set([...literal.matchAll(/"([^"]*)"/g)].map((found) => found[1]));
      for (const [list, wanted] of lists) {
        assert.ok(!wanted.every((value) => values.has(value)), `${name} writes its own copy of ${list}`);
      }
    }
  }
});

test("every conformance document is accepted or refused as SYNWAVE-CORE says", () => {
  // The other files are cases of rules of SYNWAVE-CORE that are not schema documents (model, canonical states, variants).
  const files = readdirSync(conformance).filter((name) => "schema" in read(name));
  assert.ok(files.length >= 7);
  for (const file of files) {
    const vectors = read(file) as unknown as { schema: string; valid: unknown[]; invalid: { why: string; document: unknown }[] };
    const name = vectors.schema.replace(".schema.json", "") as SchemaName;
    for (const document of vectors.valid) assert.deepEqual(checkSchema(document, name), [], `${file}: a valid document was refused`);
    for (const { why, document } of vectors.invalid) assert.notDeepEqual(checkSchema(document, name), [], `${file}: ${why}`);
  }
});

test("an unknown schema keyword is refused instead of skipped", () => {
  assert.throws(() => schemaErrors(1, { pattern: "x" }));
});

test("the values and transitions are the ones of the shared model", () => {
  const model = read("model.json") as unknown as { enums: Record<string, string[]>; transitions: Record<string, Record<string, string[]>> };
  const enums: Record<string, readonly string[]> = {
    Quality: contract.QUALITIES, Health: contract.HEALTHS, ConfigState: contract.CONFIG_STATES, CommitGuard: contract.COMMIT_GUARDS,
    Role: contract.ROLES, ErrorCode: contract.ABI_ERRORS, TransmitterState: contract.TRANSMITTER_STATES, RfCondition: contract.RF_CONDITIONS,
    CanonicalState: contract.CANONICAL_STATES, Permission: contract.ACTIONS,
    TxCondition: contract.TX_CONDITIONS, ProfileState: contract.PROFILE_STATES, RuleResult: contract.RULE_RESULTS, Severity: contract.SEVERITIES,
    ReferenceSource: contract.REFERENCE_SOURCES, StopCause: contract.STOP_CAUSES, Refused: contract.REFUSALS,
  };
  assert.deepEqual(Object.keys(enums).sort(), Object.keys(model.enums).sort());
  for (const [name, values] of Object.entries(enums)) assert.deepEqual([...values], model.enums[name], name);
  const tables: Record<string, Partial<Record<string, readonly string[]>>> = {
    ConfigState: contract.CONFIG_TRANSITIONS, TransmitterState: contract.TRANSMITTER_TRANSITIONS, ProfileState: contract.PROFILE_TRANSITIONS,
  };
  for (const [name, table] of Object.entries(tables)) {
    for (const [state, next] of Object.entries(model.transitions[name] as Record<string, string[]>)) {
      assert.deepEqual([...(table[state] ?? [])].sort(), [...next].sort(), `${name} ${state}`);
    }
  }
});

test("a missing or old reading is never good, and a silent subsystem is unknown", () => {
  assert.equal(contract.qualityAt(null, 100), "UNAVAILABLE");
  assert.equal(contract.qualityAt(101, 100), "STALE");
  assert.equal(contract.qualityAt(100, 100), "VALID");
  assert.equal(contract.qualityAt(500, 100, "SENSOR_FAULT"), "SENSOR_FAULT");
  assert.equal(contract.healthAt(101, 100, "ONLINE"), "UNKNOWN");
});

test("a rule without evaluation does not pass", () => {
  assert.equal(contract.passes(["PASS", "NOT_APPLICABLE", "WARNING"]), true);
  assert.equal(contract.passes(["PASS", "NOT_EVALUATED"]), false);
  assert.equal(contract.passes(["BLOCK"]), false);
  assert.equal(contract.passes([]), false);
});

test("unknown readings block the commit and the transmit permission", () => {
  const txn: contract.Transaction = {
    txn_id: "t", boot_id: "b", base_generation: 0, target_generation: 1, payload_digest: "d", state: "PREPARED",
  };
  const good: contract.CommitContext = {
    bootId: "b", activeGeneration: 0, stagedDigest: "d", expired: false, muteConfirmed: true, disarmed: true, hardwareCompatible: true,
    latchedFault: false,
  };
  assert.deepEqual(contract.commitBlockers(txn, good), []);
  assert.deepEqual(
    contract.commitBlockers(txn, { ...good, expired: null, muteConfirmed: null, disarmed: null, hardwareCompatible: null, latchedFault: null }),
    ["NOT_EXPIRED", "MUTE_CONFIRMED", "DISARMED", "HARDWARE_COMPATIBLE", "NO_LATCHED_FAULT"]);
  assert.equal(contract.txBlockers({}).length, contract.TX_CONDITIONS.length);
  assert.ok(contract.txBlockers({ INTERLOCK_OK: { value: true, ageMs: 11, limitMs: 10 } }).includes("INTERLOCK_OK"));
  assert.equal(contract.rfCondition("STOPPED", null), "UNKNOWN");
  assert.equal(contract.rfCondition("STOPPED", false), "UNKNOWN");
  assert.equal(contract.rfCondition("STOPPED", true), "MUTED");
});

test("events lost or from another boot ask for a snapshot", () => {
  assert.equal(contract.eventsMissed(null, null, "a", 5), null);
  assert.equal(contract.eventsMissed("a", 3, "b", 5), null);
  assert.equal(contract.eventsMissed("a", 3, "a", 6), 2);
});
