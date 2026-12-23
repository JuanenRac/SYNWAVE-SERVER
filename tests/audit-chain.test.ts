// =============================================================================
// SYNWAVE - tests/audit-chain.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { seal, verifyChain } from "../src/auditChain.ts";
import { API_ERRORS } from "../src/errors.ts";
import type { AuditEntry } from "../src/system.ts";
import { build } from "./helpers.ts";

const entry = (action: string): AuditEntry =>
  ({ timestamp_utc: "2000-01-01T00:00:00.000Z", actor: "a", role: "operator", action, target: "t", outcome: "ACCEPTED" });

function chain(length: number): AuditEntry[] {
  const entries: AuditEntry[] = [];
  for (let n = 0; n < length; n++) entries.push(seal(entry(`act-${n}`), entries.at(-1)));
  return entries;
}

test("a changed, removed or moved entry is located", () => {
  const entries = chain(5);
  assert.deepEqual(verifyChain(entries), { intact: true, entries: 5, unsealed: 0, broken_at: null, head: entries[4]?.hash });
  const changed = entries.map((item, n) => (n === 2 ? { ...item, actor: "b" } : item));
  assert.equal(verifyChain(changed).broken_at, 2);
  assert.equal(verifyChain(entries.filter((_item, n) => n !== 2)).broken_at, 2);
  assert.equal(verifyChain([entries[0]!, entries[2]!, entries[1]!]).broken_at, 1);
  const stripped = entries.map((item, n) => (n === 3 ? entry("act-3") : item));
  assert.equal(verifyChain(stripped).broken_at, 3);
});

test("the oldest entries may be gone, and those from before the chain are counted apart", () => {
  const entries = chain(4);
  assert.equal(verifyChain(entries.slice(2)).intact, true);
  const old = [entry("old-1"), entry("old-2"), ...entries];
  assert.deepEqual({ ...verifyChain(old), head: null }, { intact: true, entries: 6, unsealed: 2, broken_at: null, head: null });
});

test("the audit of the server is chained and only those who read it may check it", () => {
  const bench = build();
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  bench.post("/api/v1/rf/inhibit", "viewer", bench.command("viewer", "rf.inhibit", "rf"));
  const check = () => bench.get("/api/v1/audit/verify", "auditor").body.data as { intact: boolean; entries: number; broken_at: number | null };
  assert.equal(check().intact, true);
  assert.equal(check().entries, 2);
  assert.equal(bench.get("/api/v1/audit/verify", "engineer").status, 403);
  bench.system.audit[0]!.outcome = "REJECTED";
  assert.equal(check().broken_at, 0);
});

test("the chain goes on after a restart and after a backup that brings other lines", () => {
  const first = build();
  first.system.record({ actor: "x", role: "operator", action: "one", target: "t", outcome: "ACCEPTED" });
  const saved = first.system.savedState();
  const second = build();
  second.system.record({ actor: "y", role: "operator", action: "two", target: "t", outcome: "ACCEPTED" });
  second.system.tick();
  second.system.restoreBackup(saved);
  assert.equal(verifyChain(second.system.audit).intact, true);
  assert.deepEqual(second.system.audit.map((item) => item.action).sort(), ["audit.merge", "one", "two"]);
  const length = second.system.audit.length;
  second.system.restoreBackup(second.system.savedState());
  assert.equal(second.system.audit.length, length);
});

test("every error code of the server is in the single list of SYNWAVE-CORE with the same status and retry rule", () => {
  const model = JSON.parse(readFileSync(new URL("../schemas/conformance/model.json", import.meta.url), "utf8")) as
    { responses: { api_errors: Record<string, { http: number; retryable: boolean }> } };
  for (const [code, { http, retryable }] of Object.entries(API_ERRORS)) {
    assert.deepEqual(model.responses.api_errors[code], { http, retryable }, code);
  }
});
