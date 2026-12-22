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
// A key is made with: openssl genpkey -algorithm ed25519 -out key.pem
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [flag, keyFile, ...packages] = process.argv.slice(2);
if (flag !== "--key" || !keyFile || packages.length === 0) {
  console.error("usage: node tools/sign_package.mjs --key <private-key.pem> <package.tgz> [...]");
  process.exit(2);
}
const key = createPrivateKey(readFileSync(keyFile));
for (const file of packages) {
  const match = /^synwave-(server|studio)-((?:[0-9]+\.){2,3}[0-9]+)\.tgz$/.exec(basename(file));
  if (match === null) throw new Error(`not a package name: ${basename(file)}`);
  const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
  const signature = sign(null, Buffer.from(`synwave-pkg/1|${match[1]}|${match[2]}|${digest}`), key).toString("hex");
  writeFileSync(`${file}.sha256`, `${digest}  ${basename(file)}\n`);
  writeFileSync(`${file}.sig`, `${signature}\n`);
  console.log(`signed ${basename(file)}`);
}
console.log(`public key: ${createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}`);
