// =============================================================================
// SYNWAVE - tests/openapi.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The routes of the server against the OpenAPI contract of SYNWAVE-CORE (schemas/synwave-server.yaml):
// a route that is not in the contract, or the other way round, fails here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { API_ERRORS } from "../src/errors.ts";
import { ROLES } from "../src/contract.ts";
import { ACTIONS, DEFAULT_PERMISSIONS } from "../src/security.ts";
import { build, TOKENS } from "./helpers.ts";

const FILE = new URL("../schemas/synwave-server.yaml", import.meta.url);
const text = readFileSync(FILE, "utf8").replaceAll("\r\n", "\n");

interface Operation {
  method: string;
  path: string;
  fields: Record<string, string>;
  statuses: string[];
}

/** The little of the YAML this test needs: paths, their methods, their x-synwave fields and the statuses they document. */
function operations(): Operation[] {
  const found: Operation[] = [];
  let inPaths = false;
  let path = "";
  let current: Operation | undefined;
  let inResponses = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      inPaths = line === "paths:";
      continue;
    }
    if (!inPaths || line.trim() === "") continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 2) {
      path = body.replace(/:$/, "");
      current = undefined;
    } else if (indent === 4) {
      current = { method: body.replace(/:$/, "").toUpperCase(), path, fields: {}, statuses: [] };
      found.push(current);
      inResponses = false;
    } else if (indent === 6 && current !== undefined) {
      inResponses = body === "responses:";
      const match = /^(x-synwave-[a-z]+): "?([^"]*)"?$/.exec(body);
      if (match !== null) current.fields[match[1] as string] = match[2] as string;
    } else if (indent === 8 && inResponses && current !== undefined) {
      const status = /^"(\d{3})":$/.exec(body)?.[1];
      if (status !== undefined) current.statuses.push(status);
    }
  }
  return found;
}

/** The lines under `    name:` of components/schemas, at the given depth. */
function schemaLines(name: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf(`    ${name}:`);
  assert.ok(start >= 0, `${name} is not in the contract`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,4}\S/.test(line)) break;
    out.push(line);
  }
  return out;
}

const list = (value: string): string[] => value.replace(/^\[|\]$/g, "").split(",").map((item) => item.trim()).filter(Boolean);
const enumOf = (name: string): string[] => list((schemaLines(name).find((line) => line.startsWith("      enum:")) ?? "").replace("      enum:", "").trim());

const contract = operations().filter((operation) => operation.path.startsWith("/api/v1/"));
const key = (method: string, path: string) => `${method} ${path}`;

test("the copy of the OpenAPI contract was not edited here (tools/sync_contracts.py)", () => {
  const record = JSON.parse(readFileSync(new URL("../schemas/SOURCE.json", import.meta.url), "utf8")) as { openapi: Record<string, string> };
  assert.equal(createHash("sha256").update(text).digest("hex"), record.openapi["synwave-server.yaml"]);
});

test("the contract describes the public routes and every route of /api/v1", () => {
  const all = operations();
  assert.deepEqual(
    all.filter((operation) => !operation.path.startsWith("/api/v1/")).map((operation) => key(operation.method, operation.path)).sort(),
    ["GET /api/health", "GET /api/info"],
  );
  assert.ok(contract.length >= 21);
});

test("every route the server answers is in the contract, and every route of the contract is answered", () => {
  for (const control of ["1", "0"]) {
    const bench = build({ SYNWAVE_SIMULATOR_CONTROL: control });
    const served = bench.api.routeTable().map((route) => key(route.method, route.path)).sort();
    const described = contract.filter((operation) => control === "1" || operation.fields["x-synwave-requires"] !== "simulator_control")
      .map((operation) => key(operation.method, operation.path)).sort();
    assert.deepEqual(served, described, `with simulator control ${control}`);
  }
});

test("each route has the permission and the command action that the contract says", () => {
  const bench = build();
  const served = new Map(bench.api.routeTable().map((route) => [key(route.method, route.path), route]));
  for (const operation of contract) {
    const route = served.get(key(operation.method, operation.path));
    assert.ok(route, key(operation.method, operation.path));
    assert.equal(route.permission, operation.fields["x-synwave-permission"], key(operation.method, operation.path));
    assert.equal(route.action, operation.fields["x-synwave-action"], key(operation.method, operation.path));
  }
});

test("the error catalogue, the roles and the permission names are those of the contract", () => {
  const row = /^ {8}([A-Z_]+): \{http: (\d{3}), retryable: (true|false)\}$/;
  const described = Object.fromEntries(schemaLines("ApiErrorCode").flatMap((line) => {
    const match = row.exec(line);
    return match === null ? [] : [[match[1], { http: Number(match[2]), retryable: match[3] === "true" }]];
  }));
  assert.deepEqual(described, Object.fromEntries(Object.entries(API_ERRORS).map(([code, error]) => [code, { http: error.http, retryable: error.retryable }])));
  assert.deepEqual(enumOf("ApiErrorCode").sort(), Object.keys(API_ERRORS).sort());
  assert.deepEqual(enumOf("Role").sort(), [...ROLES].sort());
  assert.deepEqual(enumOf("Action").sort(), [...ACTIONS].sort());
});

test("the answer envelope of the contract names the fields every answer carries", () => {
  const bench = build();
  const answer = bench.get("/api/v1/me").body;
  const required = list((schemaLines("Envelope").find((line) => line.startsWith("      required:")) ?? "").replace("      required:", "").trim());
  assert.deepEqual([...required].sort(), ["config_generation", "request_id", "status", "system_boot_id", "timestamp_utc"]);
  for (const field of required) assert.ok(field in answer, field);
  const refusal = bench.get("/api/v1/nowhere").body.error as Record<string, unknown>;
  for (const field of ["code", "message", "retryable", "correlation_id"]) assert.ok(field in refusal, field);
});

test("without a token every route of /api/v1 answers UNAUTHENTICATED, as documented", () => {
  const bench = build();
  for (const operation of contract) {
    const url = operation.path.replace("{id}", "x");
    const answer = bench.api.handle({ method: operation.method, url, address: "probe-anonymous", ...(operation.method === "POST" ? { body: {} } : {}) });
    assert.equal(answer.status, 401, key(operation.method, operation.path));
    assert.ok(operation.statuses.includes("401"), key(operation.method, operation.path));
  }
});

test("each role is allowed on a route exactly as the contract's permission says, and the refusals are documented", () => {
  for (const operation of contract) {
    const permission = operation.fields["x-synwave-permission"] as keyof typeof DEFAULT_PERMISSIONS | "any";
    for (const role of ROLES) {
      const bench = build();
      const url = operation.path.replace("{id}", "x");
      const answer = bench.api.handle({
        method: operation.method, url, authorization: `Bearer ${TOKENS[role]}`, address: `probe-${role}`,
        ...(operation.method === "POST" ? { body: {} } : {}),
      });
      const allowed = permission === "any" || DEFAULT_PERMISSIONS[permission].includes(role);
      assert.equal(answer.status === 403, !allowed, `${key(operation.method, operation.path)} as ${role}`);
      assert.ok(operation.statuses.includes(String(answer.status)), `${key(operation.method, operation.path)} as ${role} answered ${answer.status}, which is not documented`);
    }
  }
});

test("a method or a path the contract does not describe is NOT_FOUND", () => {
  const bench = build();
  const described = new Set(contract.map((operation) => key(operation.method, operation.path)));
  for (const operation of contract) {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (described.has(key(method, operation.path))) continue;
      const answer = bench.api.handle({ method, url: operation.path.replace("{id}", "x"), authorization: `Bearer ${TOKENS.administrator}`, address: "probe-methods", body: {} });
      assert.equal(answer.status, 404, key(method, operation.path));
    }
  }
  assert.equal(bench.get("/api/v1/rf/transmit", "administrator").status, 404);
  assert.equal(bench.get("/api/v1/rf/arm", "administrator").status, 404);
});

test("the simulator route is documented as existing only with simulator control", () => {
  const route = contract.find((operation) => operation.path === "/api/v1/sim/faults");
  assert.equal(route?.fields["x-synwave-requires"], "simulator_control");
  assert.equal(contract.filter((operation) => operation.fields["x-synwave-requires"] !== undefined).length, 1);
  const off = build({ SYNWAVE_SIMULATOR_CONTROL: "0" });
  assert.equal(off.fault("critical_fault").status, 404);
  assert.equal((off.get("/api/v1/capabilities").body.data as { simulator_control: boolean }).simulator_control, false);
});

test("only the two transmitter orders arm or activate, off by default, and nothing transmits after a whole configuration", () => {
  const orders = ["/api/v1/transmitter/arm-request", "/api/v1/transmitter/activate-request"];
  for (const operation of contract.filter((item) => !orders.includes(item.path))) {
    assert.doesNotMatch(operation.path, /(^|[/-])(arm|activate|transmit|tx|start|enable|power)([/-]|$)/, key(operation.method, operation.path));
  }
  const rf = contract.filter((operation) => operation.path.includes("/rf/"));
  assert.deepEqual(rf.map((operation) => key(operation.method, operation.path)), ["POST /api/v1/rf/inhibit"]);
  const bench = build();
  bench.prepared("txn-safe");
  assert.equal(bench.step("txn-safe", "commit").status, 200);
  bench.post("/api/v1/rf/inhibit", "operator", bench.command("operator", "rf.inhibit", "rf"));
  const transmitter = bench.get("/api/v1/transmitter").body.data as { transmit: string; state: string };
  assert.equal(transmitter.transmit, "inhibited");
  assert.notEqual(transmitter.state, "TX_ACTIVE");
  assert.equal((bench.get("/api/v1/capabilities").body.data as { transmit: string }).transmit, "never");
});
