// =============================================================================
// SYNWAVE - tests/sign-package.test.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The signing tool, with a key made for the test: program packages and the wheel of the analyzer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("../tools/sign_package.mjs", import.meta.url));

test("a server package and the wheel of the analyzer are signed with their component and version", (context) => {
  const folder = mkdtempSync(join(tmpdir(), "synwave-sign-"));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = join(folder, "key.pem");
  writeFileSync(key, privateKey.export({ format: "pem", type: "pkcs8" }));
  for (const [name, component] of [["synwave-server-1.2.3.tgz", "server"], ["synwave_analyzer-1.2.3-py3-none-any.whl", "analyzer"], ["synwave-mux-1.2.3.tgz", "mux"]]) {
    const file = join(folder, name);
    writeFileSync(file, name);
    execFileSync(process.execPath, [TOOL, "--key", key, file]);
    const digest = createHash("sha256").update(name).digest("hex");
    const signature = Buffer.from(readFileSync(`${file}.sig`, "utf8").trim(), "hex");
    assert.ok(verify(null, Buffer.from(`synwave-pkg/1|${component}|1.2.3|${digest}`), publicKey, signature), name);
  }
  const other = join(folder, "synwave_analyzer-1.2.3.tar.gz");
  writeFileSync(other, "x");
  assert.throws(() => execFileSync(process.execPath, [TOOL, "--key", key, other], { stdio: "pipe" }));
});
