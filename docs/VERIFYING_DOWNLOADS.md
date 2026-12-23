# Verifying SYNWAVE downloads

Every release of SYNWAVE-SERVER and SYNWAVE-STUDIO carries three files:

| File | Content |
|---|---|
| `synwave-<component>-<version>.tgz` | the package |
| `synwave-<component>-<version>.tgz.sha256` | its SHA-256 |
| `synwave-<component>-<version>.tgz.sig` | an Ed25519 signature, 128 hexadecimal digits |

The signature is made over the text `synwave-pkg/1|<component>|<version>|<sha256>`, with no line break at the end. `<component>` is `server` or `studio`. It therefore binds the content of the package to its name and version.

## The public key

[`synwave-update-key.pem`](synwave-update-key.pem), the public half of the key that signs the packages:

| Form | Value |
|---|---|
| Raw, 64 hexadecimal digits (`SYNWAVE_UPDATE_PUBLIC_KEY`, `--public-key`) | `9f82f117a95f161e0aed3801250b510f038ca524f43d83624fc1273050c54bf0` |
| SHA-256 of the key in DER form | `0d08a5e5a09cc42e2b66255710e1160e79bcc916500e2c11d9b1dee7cbf2d544` |

The same key is built into the firmware of the screen (`core/update_trust.hpp` of SYNWAVE-HMI), so the two copies can be compared.

## Verify with OpenSSL 3 (Linux)

Put the three files and the key in one folder and set the component and the version:

```bash
component=server
version=0.0.3
package="synwave-$component-$version.tgz"
sha256sum -c "$package.sha256"
printf 'synwave-pkg/1|%s|%s|%s' "$component" "$version" "$(sha256sum "$package" | cut -d ' ' -f 1)" > message.bin
xxd -r -p "$package.sig" > signature.bin
openssl pkeyutl -verify -pubin -inkey synwave-update-key.pem -rawin -in message.bin -sigfile signature.bin
```

A good package answers `Signature Verified Successfully`. Anything else: do not install it.

## Verify with Node.js 22 (any system)

Save as `verify.mjs` next to the files and run `node verify.mjs server 0.0.3`:

```js
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const [component, version] = process.argv.slice(2);
const name = `synwave-${component}-${version}.tgz`;
const digest = createHash("sha256").update(readFileSync(name)).digest("hex");
const signature = Buffer.from(readFileSync(`${name}.sig`, "utf8").trim(), "hex");
const key = createPublicKey(readFileSync("synwave-update-key.pem"));
const good = verify(null, Buffer.from(`synwave-pkg/1|${component}|${version}|${digest}`), key, signature);
console.log(good ? "signature good" : "BAD signature: do not install");
process.exit(good ? 0 : 1);
```

## What this does and does not show

A good signature shows that the package is the one signed with this key for that component and version. It says nothing about whether the software is fit for a purpose: nothing in SYNWAVE has been tried on real hardware.

The server and its update agent check the same signature on their own, with the key set in `SYNWAVE_UPDATE_PUBLIC_KEY`.
