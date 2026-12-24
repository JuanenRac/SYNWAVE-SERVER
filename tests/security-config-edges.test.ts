// =============================================================================
// SYNWAVE - tests/security-config-edges.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Edges of the security file, of the bearer token, of the settings read from the
// environment, of the limits file and of the schema checker: boundaries, values
// that are not finite, booleans where a number is expected, things that are not
// objects and a final line break.
// Everything runs in memory or on a temporary file; there is no network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { parseLimits, violations } from "../src/limits.ts";
import { schemaErrors } from "../src/schema.ts";
import { DEFAULT_PERMISSIONS, identify, loadSecurity, parseSecurity } from "../src/security.ts";
import { removeFolder } from "./helpers.ts";

const DIGEST = createHash("sha256").update("secret").digest("hex");
const entry = (extra: Record<string, unknown> = {}) => ({ actor: "a", role: "viewer", token_sha256: DIGEST, ...extra });

function withFile(text: string, run: (path: string) => void) {
  const folder = mkdtempSync(join(tmpdir(), "synwave-edges-"));
  try {
    const path = join(folder, "file.json");
    writeFileSync(path, text);
    run(path);
  } finally {
    removeFolder(folder);
  }
}

test("the list of tokens must be a list and each token an object", () => {
  for (const tokens of [{}, "a", 1, true, null, undefined]) {
    assert.throws(() => parseSecurity({ tokens }), JSON.stringify(tokens));
  }
  for (const token of [null, [], 1, true, "a"]) {
    assert.throws(() => parseSecurity({ tokens: [token] }), JSON.stringify(token));
  }
  for (const document of [null, [], 1, true, "tokens"]) {
    assert.throws(() => parseSecurity(document), JSON.stringify(document));
  }
  assert.deepEqual(parseSecurity({ tokens: [] }).users, []);
});

test("an actor needs text, and a digest needs exactly 64 lower-case hexadecimal characters", () => {
  for (const actor of ["", 1, true, null, ["a"]]) assert.throws(() => parseSecurity({ tokens: [entry({ actor })] }), JSON.stringify(actor));
  for (const role of [undefined, null, 1, true, "Viewer", "ADMINISTRATOR", ""]) {
    assert.throws(() => parseSecurity({ tokens: [entry({ role })] }), JSON.stringify(role));
  }
  for (const digest of [DIGEST.slice(1), `${DIGEST}0`, DIGEST.toUpperCase(), `${DIGEST}\n`, ` ${DIGEST}`, `${DIGEST.slice(1)}g`, "", 1, true, null]) {
    assert.throws(() => parseSecurity({ tokens: [entry({ token_sha256: digest })] }), JSON.stringify(digest));
  }
  assert.equal(parseSecurity({ tokens: [entry()] }).users.length, 1);
});

test("the permissions of the file must be an object of lists of known roles, and never change the defaults", () => {
  for (const permissions of [null, [], "read", 1, true]) {
    assert.throws(() => parseSecurity({ tokens: [], permissions }), JSON.stringify(permissions));
  }
  for (const roles of [null, "viewer", 1, true, {}, ["viewer", 1], ["viewer", null], [["viewer"]]]) {
    assert.throws(() => parseSecurity({ tokens: [], permissions: { read: roles } }), JSON.stringify(roles));
  }
  const before = JSON.stringify(DEFAULT_PERMISSIONS);
  const security = parseSecurity({ tokens: [], permissions: { read: [], audit: ["viewer"] } });
  assert.deepEqual(security.permissions.read, []);
  assert.deepEqual(security.permissions.audit, ["viewer"]);
  assert.deepEqual(security.permissions.configure, ["engineer"]);
  assert.equal(JSON.stringify(DEFAULT_PERMISSIONS), before);
  assert.deepEqual(parseSecurity({ tokens: [], permissions: {} }).permissions, DEFAULT_PERMISSIONS);
});

test("a security file with a final line break is read, and one that is not valid is refused", () => {
  withFile(`${JSON.stringify({ tokens: [entry()] })}\n`, (path) => assert.equal(loadSecurity(path).users.length, 1));
  withFile("{\"tokens\": [", (path) => assert.throws(() => loadSecurity(path)));
  assert.deepEqual(loadSecurity("").users, []);
});

test("the bearer token has exactly 1 to 512 visible characters after one space", () => {
  const security = parseSecurity({ tokens: [entry()] });
  assert.deepEqual(identify(security, "Bearer secret"), { actor: "a", role: "viewer" });
  for (const header of [undefined, "", "Bearer", "Bearer ", "Bearer  secret", "Bearer secret ", "Bearer secret\n", "Bearer\tsecret", "bearer secret",
    "BEARER secret", "Basic secret", "secret", "Bearer secret extra", "Bearer sec ret"]) {
    assert.equal(identify(security, header), null, JSON.stringify(header));
  }
  const longest = "x".repeat(512);
  const edge = parseSecurity({ tokens: [entry({ token_sha256: createHash("sha256").update(longest).digest("hex") })] });
  assert.deepEqual(identify(edge, `Bearer ${longest}`), { actor: "a", role: "viewer" });
  assert.equal(identify(edge, `Bearer ${longest}x`), null);
  assert.equal(identify(parseSecurity({ tokens: [] }), "Bearer secret"), null);
});

test("whole-number settings are refused outside their range, as text that is not a whole number and when not finite", () => {
  const limits: [string, string, number, number][] = [
    ["SYNWAVE_PORT", "port", 1, 65535], ["SYNWAVE_SAMPLE_PERIOD_MS", "samplePeriodMs", 100, 60_000],
    ["SYNWAVE_TXN_TTL_MS", "transactionTtlMs", 1000, 3_600_000], ["SYNWAVE_TXN_MAX_SETTINGS", "transactionMaxSettings", 1, 64],
    ["SYNWAVE_TXN_MAX_OPEN", "transactionMaxOpen", 1, 1000], ["SYNWAVE_COMMAND_MAX_AGE_MS", "commandMaxAgeMs", 1000, 600_000],
    ["SYNWAVE_AUTH_FAILURES_PER_MINUTE", "authFailuresPerMinute", 1, 1000],
  ];
  for (const [name, field, min, max] of limits) {
    const config = loadConfig({ [name]: String(min), SYNWAVE_FRESHNESS_MS: "600000" }) as unknown as Record<string, unknown>;
    assert.equal(config[field], min, `${name} at the minimum`);
    assert.equal((loadConfig({ [name]: String(max), SYNWAVE_FRESHNESS_MS: "600000" }) as unknown as Record<string, unknown>)[field], max, `${name} at the maximum`);
    for (const bad of [String(min - 1), String(max + 1), String(min + 0.5), "NaN", "Infinity", "-Infinity", "one", "1 2", "true"]) {
      assert.throws(() => loadConfig({ [name]: bad, SYNWAVE_FRESHNESS_MS: "600000" }), new RegExp(name), `${name}=${bad}`);
    }
  }
  assert.equal(loadConfig({ SYNWAVE_PORT: "" }).port, 8470);
});

test("freshness may equal the sampling period but not be shorter, and the range of each is checked first", () => {
  assert.equal(loadConfig({ SYNWAVE_SAMPLE_PERIOD_MS: "500", SYNWAVE_FRESHNESS_MS: "500" }).freshnessMs, 500);
  assert.throws(() => loadConfig({ SYNWAVE_SAMPLE_PERIOD_MS: "500", SYNWAVE_FRESHNESS_MS: "499" }), /cannot be shorter/);
  assert.throws(() => loadConfig({ SYNWAVE_FRESHNESS_MS: "99" }), /SYNWAVE_FRESHNESS_MS/);
  assert.throws(() => loadConfig({ SYNWAVE_FRESHNESS_MS: "600001" }), /SYNWAVE_FRESHNESS_MS/);
  assert.throws(() => loadConfig({ SYNWAVE_SAMPLE_PERIOD_MS: "60001", SYNWAVE_FRESHNESS_MS: "600000" }), /SYNWAVE_SAMPLE_PERIOD_MS/);
});

test("a switch is exactly 0 or 1: any other text is refused, also in other letters or with spaces", () => {
  const switches: [string, string][] = [["SYNWAVE_SIMULATOR_CONTROL", "simulatorControl"], ["SYNWAVE_TXN_AUTO_REVERT", "transactionAutoRevert"],
    ["SYNWAVE_TXN_ENABLED", "transactionsEnabled"]];
  for (const [name, field] of switches) {
    for (const bad of ["true", "TRUE", "false", "yes", "on", "2", "-1", "01", "00", " 1", "1 ", "1\n", "0.0", "NaN"]) {
      assert.throws(() => loadConfig({ [name]: bad }), new RegExp(name), `${name}=${JSON.stringify(bad)}`);
    }
    assert.equal((loadConfig({ [name]: "1" }) as unknown as Record<string, unknown>)[field], true);
    assert.equal((loadConfig({ [name]: "0" }) as unknown as Record<string, unknown>)[field], false);
  }
  assert.equal(loadConfig({ SYNWAVE_TXN_ENABLED: "" }).transactionsEnabled, true);
  assert.equal(loadConfig({ SYNWAVE_SIMULATOR_CONTROL: "" }).simulatorControl, false);
});

test("only this computer is listened to without the plain-text switch, and the web origins are trimmed", () => {
  for (const host of ["::1", "localhost", "127.0.0.1"]) assert.equal(loadConfig({ SYNWAVE_HOST: host }).host, host);
  assert.equal(loadConfig({ SYNWAVE_HOST: "" }).host, "127.0.0.1");
  for (const host of ["127.0.0.2", "LOCALHOST", "0.0.0.0", "::", "example.org", " 127.0.0.1", "localhost\n"]) {
    assert.throws(() => loadConfig({ SYNWAVE_HOST: host }), /SYNWAVE_ALLOW_PLAINTEXT_REMOTE/, JSON.stringify(host));
  }
  assert.throws(() => loadConfig({ SYNWAVE_HOST: "0.0.0.0", SYNWAVE_ALLOW_PLAINTEXT_REMOTE: "2" }), /SYNWAVE_ALLOW_PLAINTEXT_REMOTE/);
  assert.deepEqual(loadConfig({}).allowedOrigins, []);
  assert.deepEqual(loadConfig({ SYNWAVE_ALLOWED_ORIGINS: " , ,, " }).allowedOrigins, []);
  assert.deepEqual(loadConfig({ SYNWAVE_ALLOWED_ORIGINS: " http://a.test , ,http://b.test,\n" }).allowedOrigins, ["http://a.test", "http://b.test"]);
});

test("a limits file with a final line break is read and one with a byte order mark or no text is refused", () => {
  const document = { rules: { alpha: { type: "number", min: 0, max: 10 } } };
  withFile(`${JSON.stringify(document)}\n`, (path) => assert.equal(loadConfig({ SYNWAVE_TXN_LIMITS_FILE: path }).transactionLimits?.rules.alpha?.type, "number"));
  withFile(`\uFEFF${JSON.stringify(document)}`, (path) => assert.throws(() => loadConfig({ SYNWAVE_TXN_LIMITS_FILE: path }), /not valid JSON/));
  withFile("", (path) => assert.throws(() => loadConfig({ SYNWAVE_TXN_LIMITS_FILE: path }), /not valid JSON/));
  withFile("null", (path) => assert.throws(() => loadConfig({ SYNWAVE_TXN_LIMITS_FILE: path }), /must hold an object/));
});

test("a rule needs finite bounds: not a number, null, a boolean or a number outside JSON are refused", () => {
  for (const bound of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, true, false, "1", [1], {}]) {
    for (const key of ["min", "max"]) {
      assert.throws(() => parseLimits({ rules: { a: { type: "number", [key]: bound } } }), /must be a number/, `${key}=${String(bound)}`);
    }
    assert.throws(() => parseLimits({ rules: { a: { type: "string", max_length: bound } } }), /must be a number/, `max_length=${String(bound)}`);
  }
  assert.deepEqual(parseLimits({ rules: { a: { type: "number", min: 2, max: 2 } } }).rules.a, { type: "number", min: 2, max: 2 });
  assert.deepEqual(parseLimits({ rules: { a: { type: "number", min: -0 } } }).rules.a, { type: "number", min: -0 });
});

test("a rule that is not an object, has no known type or lists something that is not text is refused", () => {
  for (const rule of [null, [], 1, true, "number"]) assert.throws(() => parseLimits({ rules: { a: rule } }), /must be an object/, JSON.stringify(rule));
  for (const type of [undefined, null, 1, true, "Number", "integer", "NUMBER", ["number"]]) {
    assert.throws(() => parseLimits({ rules: { a: { type } } }), /needs a type/, JSON.stringify(type));
  }
  for (const values of [null, "a", 1, true, {}, [], ["a", 1], ["a", null], [["a"]]]) {
    assert.throws(() => parseLimits({ rules: { a: { type: "string", values } } }), /list of texts/, JSON.stringify(values));
  }
  for (const document of [null, [], 1, true, "rules"]) assert.throws(() => parseLimits(document), /must hold an object/, JSON.stringify(document));
  for (const rules of [null, [], 1, true, "x", undefined]) assert.throws(() => parseLimits({ rules }), /rules must be an object/, JSON.stringify(rules));
  for (const allow of [null, 1, 0, "true", []]) assert.throws(() => parseLimits({ allow_unknown: allow, rules: {} }), /true or false/, JSON.stringify(allow));
});

test("a text is checked against its list and its length, and a boolean is only a boolean", () => {
  const limits = parseLimits({ rules: { s: { type: "string", values: ["on", "off"], max_length: 2 }, t: { type: "string", max_length: 0 }, b: { type: "boolean" } } });
  assert.deepEqual(violations({ s: "on", t: "", b: false }, limits), []);
  assert.deepEqual(violations({ s: "ON" }, limits).map((v) => v.reason), ["not an allowed value"]);
  assert.deepEqual(violations({ s: "on " }, limits).map((v) => v.reason), ["not an allowed value"]);
  assert.deepEqual(violations({ s: "on\n" }, limits).map((v) => v.reason), ["not an allowed value"]);
  assert.deepEqual(violations({ t: "x" }, limits).map((v) => v.reason), ["too long"]);
  for (const value of [0, 1, "true", "false", null, undefined]) {
    assert.deepEqual(violations({ b: value } as never, limits).map((v) => v.reason), ["expected boolean"], JSON.stringify(value));
  }
  for (const value of [0, true, null]) assert.deepEqual(violations({ s: value } as never, limits).map((v) => v.reason), ["expected string"]);
});

test("the schema checker reads numbers, integers, booleans and things that are not objects strictly", () => {
  const number = { type: "number", minimum: 0 };
  const integer = { type: "integer" };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, false, "1", null, [], {}, undefined]) {
    assert.match(schemaErrors(bad, number)[0] ?? "", /not of type number/, String(bad));
  }
  for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY, true, "1", null, [1], {}]) {
    assert.match(schemaErrors(bad, integer)[0] ?? "", /not of type integer/, String(bad));
  }
  assert.deepEqual(schemaErrors(0, number), []);
  assert.deepEqual(schemaErrors(-0, number), []);
  assert.deepEqual(schemaErrors(-1, number), ["$: below 0"]);
  for (const bad of [[], null, 1, "x", true, undefined]) {
    assert.match(schemaErrors(bad, { type: "object" })[0] ?? "", /not of type object/, JSON.stringify(bad));
  }
  assert.match(schemaErrors({}, { type: "array" })[0] ?? "", /not of type array/);
  assert.match(schemaErrors(1, { type: "boolean" })[0] ?? "", /not of type boolean/);
  assert.match(schemaErrors(null, { type: "string" })[0] ?? "", /not of type string/);
  assert.deepEqual(schemaErrors(null, { type: ["string", "null"] }), []);
});

test("the schema checker reads dates and required fields strictly", () => {
  const date = { type: "string", format: "date-time" };
  for (const good of ["2000-01-01T00:00Z", "2000-01-01T00:00:00Z", "2000-01-01T00:00:00.123+01:00", "2000-01-01T00:00:00-0130"]) {
    assert.deepEqual(schemaErrors(good, date), [], good);
  }
  for (const bad of ["2000-01-01", "2000-01-01T00:00:00", "2000-01-01T00:00:00Z\n", " 2000-01-01T00:00:00Z", "2000-13-01T00:00:00Z", "2000-01-01T25:00:00Z",
    "2000-01-01 00:00:00Z", "", "now"]) {
    assert.match(schemaErrors(bad, date)[0] ?? "", /not a date/, JSON.stringify(bad));
  }
  const object = { type: "object", required: ["a"], properties: { a: { type: "number" } }, additionalProperties: false };
  assert.deepEqual(schemaErrors({}, object), ["$: a is missing"]);
  assert.deepEqual(schemaErrors({ a: undefined }, object).length, 1);
  assert.deepEqual(schemaErrors({ a: 1, b: 2 }, object), ["$: b is not a known field"]);
  assert.deepEqual(schemaErrors(JSON.parse('{"a":1,"__proto__":{"x":1}}'), object), ["$: __proto__ is not a known field"]);
  assert.throws(() => schemaErrors(1, { type: "number", pattern: "x" }), /unsupported keywords: pattern/);
  assert.throws(() => schemaErrors("x", { type: "string", format: "uri" }), /unsupported format/);
});

test("whole-number settings are plain decimal digits: no hexadecimal, exponent, sign, spaces or other scripts", () => {
  const names = [
    "SYNWAVE_PORT", "SYNWAVE_SAMPLE_PERIOD_MS", "SYNWAVE_FRESHNESS_MS", "SYNWAVE_TXN_TTL_MS", "SYNWAVE_TXN_MAX_SETTINGS",
    "SYNWAVE_TXN_MAX_OPEN", "SYNWAVE_COMMAND_MAX_AGE_MS", "SYNWAVE_AUTH_FAILURES_PER_MINUTE",
  ];
  for (const name of names) {
    for (const bad of ["0x1F90", "0b101", "0o17", "1e4", "1E3", "+1000", " 1000", "1000 ", "\t1000", "1000\n", " ", "1_000", "1,000", "1000.", "１０００", "٣٠٠٠"]) {
      assert.throws(() => loadConfig({ [name]: bad }), new RegExp(name), `${name}=${JSON.stringify(bad)}`);
    }
  }
  assert.equal(loadConfig({ SYNWAVE_PORT: "8470" }).port, 8470);
  assert.equal(loadConfig({ SYNWAVE_PORT: "08470" }).port, 8470);
  assert.throws(() => loadConfig({ SYNWAVE_PORT: "9".repeat(400) }), /SYNWAVE_PORT/);
});
