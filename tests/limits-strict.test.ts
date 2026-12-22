// =============================================================================
// SYNWAVE - tests/limits-strict.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The limits file and the checks of a setting are strict: a field of a rule that
// is not known is an error, a setting called like a property of every object is
// an ordinary name, and a number that is not finite never passes a range.
// Everything runs in memory; there is no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLimits, violations } from "../src/limits.ts";

test("a field of a rule that the rule does not know is refused, never ignored", () => {
  for (const rule of [{ type: "number", mn: 1 }, { type: "number", minimum: 1 }, { type: "number", values: ["a"] }, { type: "string", min: 1 },
    { type: "string", maxlength: 3 }, { type: "boolean", min: 1 }, { type: "boolean", values: [true] }]) {
    assert.throws(() => parseLimits({ rules: { a: rule } }), /unknown field/, JSON.stringify(rule));
  }
});

test("the rules keep a setting called like a property of every object as an ordinary name", () => {
  const limits = parseLimits(JSON.parse('{"rules":{"__proto__":{"type":"number","max":1},"constructor":{"type":"boolean"}}}'));
  assert.deepEqual(violations({ __proto__x: 1 } as never, { ...limits, allowUnknown: true }), []);
  assert.deepEqual(Object.keys(limits.rules).sort(), ["__proto__", "constructor"]);
  assert.deepEqual(violations(JSON.parse('{"__proto__": 5}'), limits).map((v) => v.reason), ["above the maximum"]);
  assert.deepEqual(violations({ constructor: 1 } as never, limits).map((v) => v.reason), ["expected boolean"]);
  const open = parseLimits({ allow_unknown: true, rules: {} });
  assert.deepEqual(violations({ constructor: 1, toString: "x", hasOwnProperty: true } as never, open), []);
});

test("a number is checked against both ends and a value that is not finite or not a number never passes", () => {
  const limits = parseLimits({ rules: { a: { type: "number", min: 0, max: 10 }, up: { type: "number", min: 0 }, down: { type: "number", max: 0 } } });
  assert.deepEqual(violations({ a: 0 }, limits), []);
  assert.deepEqual(violations({ a: 10 }, limits), []);
  assert.deepEqual(violations({ a: -0 }, limits), []);
  assert.deepEqual(violations({ a: 10.000001 }, limits).map((v) => v.reason), ["above the maximum"]);
  assert.deepEqual(violations({ a: -0.000001 }, limits).map((v) => v.reason), ["below the minimum"]);
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    for (const name of ["a", "up", "down"]) {
      assert.equal(violations({ [name]: value } as never, limits).length, 1, `${name}=${String(value)}`);
    }
  }
  for (const value of [true, false, "5", null, undefined, [5], { n: 5 }]) {
    assert.deepEqual(violations({ a: value } as never, limits).map((v) => v.reason), ["expected number"], JSON.stringify(value));
  }
});

