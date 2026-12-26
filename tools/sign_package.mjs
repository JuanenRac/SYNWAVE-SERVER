// =============================================================================
// SYNWAVE - tools/sign_package.mjs
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Writes <package>.sha256 and <package>.sig next to a package, with an Ed25519
// private key kept outside every repository. It also prints the public key the
// machines have to be given (SYNWAVE_UPDATE_PUBLIC_KEY).
//
//   node tools/sign_package.mjs --key /path/outside/key.pem synwave-server-X.Y.Z.tgz [more...]
//
// The other parts (mux, encoder, tools, os, agent, broadcast, control) are synwave-<part>-X.Y.Z.tgz. The wheel of SYNWAVE-RF-ANALYZER (synwave_analyzer-X.Y.Z-py3-none-any.whl) is signed the same way, as "analyzer".
//
// A key is made with: openssl genpkey -algorithm ed25519 -out key.pem
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [flag, keyFile, ...packages] = process.argv.slice(2);
if (flag !== "--key" || !keyFile || packages.length === 0) {
  console.error("usage: node tools/sign_package.mjs --key <private-key.pem> <package.tgz|analyzer.whl> [...]");
  process.exit(2);
}
const key = createPrivateKey(readFileSync(keyFile));
for (const file of packages) {
  const name = basename(file);
  const program = /^synwave-(server|studio|mux|encoder|tools|os|agent|broadcast|control)-((?:[0-9]+\.){2,3}[0-9]+)\.tgz$/.exec(name);
  const wheel = /^synwave_analyzer-((?:[0-9]+\.){2,3}[0-9]+)-py3-none-any\.whl$/.exec(name);
  if (program === null && wheel === null) throw new Error(`not a package name: ${name}`);
  const [component, version] = program === null ? ["analyzer", wheel[1]] : [program[1], program[2]];
  const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
  const signature = sign(null, Buffer.from(`synwave-pkg/1|${component}|${version}|${digest}`), key).toString("hex");
  writeFileSync(`${file}.sha256`, `${digest}  ${basename(file)}\n`);
  writeFileSync(`${file}.sig`, `${signature}\n`);
  console.log(`signed ${basename(file)}`);
}
console.log(`public key: ${createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}`);
