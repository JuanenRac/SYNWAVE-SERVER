// =============================================================================
// SYNWAVE - src/update/package.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// What a package has to be before anything is taken from it: a known name, a
// SHA-256, an Ed25519 signature that binds component, version and hash, and an
// archive of plain files only. The public key comes from the machine, never
// from this repository. Both the server and the update agent use these checks.
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

export const COMPONENTS = {
  server: { repository: "SYNWAVE-SERVER", required: "dist/server.mjs" },
  studio: { repository: "SYNWAVE-STUDIO", required: "dist/index.html" },
} as const;
export type Component = keyof typeof COMPONENTS;

/** Unpacked size no package may exceed, so that a small file cannot fill the disk. */
export const UNPACKED_MAX = 200 * 1024 * 1024;
const FILES_MAX = 5000;

export class PackageError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function isComponent(value: unknown): value is Component {
  return typeof value === "string" && Object.hasOwn(COMPONENTS, value);
}

/** synwave-<component>-<major.minor.patch>.tgz and nothing else. */
export function parseName(name: unknown): { component: Component; version: string } {
  const match = typeof name === "string" ? /^synwave-(server|studio)-((?:[0-9]{1,6}\.){2,3}[0-9]{1,6})\.tgz$/.exec(name) : null;
  if (match === null) throw new PackageError("bad_name");
  return { component: match[1] as Component, version: match[2] as string };
}

export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** The text the signature of a package covers. */
export function signedText(component: Component, version: string, digest: string): Buffer {
  return Buffer.from(`synwave-pkg/1|${component}|${version}|${digest}`, "utf8");
}

/** The 32 bytes of an Ed25519 public key, written as 64 hexadecimal digits; empty: no key. */
export function isPublicKey(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

function signatureOk(publicKey: string, message: Buffer, signature: string): boolean {
  if (!/^[0-9a-f]{128}$/.test(signature)) return false;
  // The fixed DER header of an Ed25519 public key, followed by the key itself.
  const key = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${publicKey}`, "hex"), format: "der", type: "spki" });
  return verify(null, message, key, Buffer.from(signature, "hex"));
}

export interface PackedFile {
  path: string;
  data: Buffer;
}

function text(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? length : end).toString("utf8");
}

/** The files of a .tgz; anything that is not a plain file or a folder, or that would leave its folder, is refused. */
export function readArchive(archive: Buffer): PackedFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: UNPACKED_MAX });
  } catch {
    throw new PackageError("bad_archive");
  }
  const files: PackedFile[] = [];
  const seen = new Set<string>();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return files;
    const sizeField = text(header, 124, 12).trim();
    if (!/^[0-7]{1,11}$/.test(sizeField)) throw new PackageError("bad_archive");
    const size = Number.parseInt(sizeField, 8);
    const type = String.fromCharCode(header[156] as number);
    const prefix = text(header, 345, 6) && text(header, 257, 6) === "ustar" ? text(header, 345, 155) : "";
    const path = `${prefix ? `${prefix}/` : ""}${text(header, 0, 100)}`.replace(/\/$/, "");
    offset += 512;
    if (offset + size > tar.length) throw new PackageError("bad_archive");
    if (type === "0" || type === "\0") {
      const parts = path.split("/");
      if (!/^[A-Za-z0-9._@+/-]{1,255}$/.test(path) || parts.some((part) => part === "" || part === "." || part === "..")) {
        throw new PackageError("unsafe_path");
      }
      if (seen.has(path) || files.length >= FILES_MAX) throw new PackageError("bad_archive");
      seen.add(path);
      files.push({ path, data: tar.subarray(offset, offset + size) });
    } else if (type !== "5") {
      throw new PackageError("unsafe_path");
    }
    offset += Math.ceil(size / 512) * 512;
  }
  throw new PackageError("bad_archive");
}

export interface Verified {
  component: Component;
  version: string;
  sha256: string;
  files: PackedFile[];
}

/** Every check, in order; nothing of the archive is read before its signature is known to be right. */
export function verifyPackage(name: unknown, archive: Buffer, signature: string, publicKey: string): Verified {
  const { component, version } = parseName(name);
  if (!isPublicKey(publicKey)) throw new PackageError("no_key");
  const digest = sha256(archive);
  if (!signatureOk(publicKey, signedText(component, version, digest), signature)) throw new PackageError("bad_signature");
  const files = readArchive(archive);
  if (!files.some((file) => file.path === COMPONENTS[component].required)) throw new PackageError("wrong_content");
  if (component === "server") {
    let stated: unknown;
    try {
      stated = (JSON.parse(files.find((file) => file.path === "package.json")?.data.toString("utf8") ?? "") as { version?: unknown }).version;
    } catch {
      throw new PackageError("wrong_content");
    }
    if (stated !== version) throw new PackageError("wrong_content");
  }
  return { component, version, sha256: digest, files };
}

export function extract(files: PackedFile[], folder: string): void {
  for (const file of files) {
    const target = join(folder, ...file.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data, { flag: "wx", mode: 0o644 });
  }
}
