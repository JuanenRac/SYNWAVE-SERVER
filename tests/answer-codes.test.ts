// =============================================================================
// SYNWAVE - tests/answer-codes.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Which codes of the list of answers this server can give. A code that starts or stops being given changes the list here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { API_ERROR_CODES } from "../src/shared.ts";

/** Codes no route of this server gives yet: the contract of SYNWAVE-CORE says why for each one. */
const NOT_GIVEN = [
  "LICENSE_DENIED", "MODE_NOT_SUPPORTED", "PA_ROUTE_UNAVAILABLE", "CALIBRATION_INVALID", "INTEGRITY_ERROR", "RF_CHAIN_OPEN",
  "SYNC_NOT_READY", "TIMEOUT",
];

test("every code but the ones set apart is given by some part of the server", () => {
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const text = readdirSync(src, { recursive: true, encoding: "utf-8" })
    .filter((name) => name.endsWith(".ts") && !["shared.ts", "errors.ts"].includes(name))
    .map((name) => readFileSync(join(src, name), "utf-8"))
    .join("\n");
  const unnamed = API_ERROR_CODES.filter((code) => !text.includes(`"${code}"`));
  assert.deepEqual([...unnamed].sort(), [...NOT_GIVEN].sort());
});
