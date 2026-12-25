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
import { gunzipSync, inflateRawSync } from "node:zlib";

/**
 * What can be updated on the machine. `link` is the folder of /opt/synwave the programs use (a link into releases/), `required`
 * a file every package of the component carries, `executables` the files that are written as programs, and `versioned` a file
 * that has to state the same version as the name. The order is the one a client shows.
 */
export const COMPONENTS = {
  server: { repository: "SYNWAVE-SERVER", link: "server", required: "dist/server.mjs", versioned: "package.json", executables: [] },
  studio: { repository: "SYNWAVE-STUDIO", link: "studio", required: "dist/index.html", versioned: "", executables: [] },
  analyzer: { repository: "SYNWAVE-RF-ANALYZER", link: "analyzer", required: "synwave_analyzer/__main__.py", versioned: "", executables: [] },
  mux: {
    repository: "SYNWAVE-MUX", link: "dab", required: "synwave_stations.py", versioned: "VERSION",
    executables: ["synwave-muxd", "libsynwave-leveller.so"],
  },
  encoder: {
    repository: "SYNWAVE-ENCODER", link: "encoder", required: "synwave-encoderd", versioned: "VERSION",
    executables: ["synwave-encoderd", "synwave-aacenc"],
  },
  tools: { repository: "SYNWAVE-TOOLS", link: "dab-tools", required: "synwave_tools/receiver.py", versioned: "VERSION", executables: [] },
  os: { repository: "SYNWAVE-OS", link: "os", required: "tools/os_apply.py", versioned: "VERSION", executables: [] },
  agent: { repository: "SYNWAVE-SERVER", link: "update-agent", required: "update-agent.mjs", versioned: "VERSION", executables: [] },
} as const;
export type Component = keyof typeof COMPONENTS;

/** The server and Studio can be installed where they are not yet; every other part is only updated, its units come with the machine. */
export const installable = (component: Component): boolean => component === "server" || component === "studio";

/** The file name of the package of a version; the analyzer is published as a Python wheel. */
export function packageName(component: Component, version: string): string {
  return component === "analyzer" ? `synwave_analyzer-${version}-py3-none-any.whl` : `synwave-${component}-${version}.tgz`;
}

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

const VERSION_PATTERN = "((?:[0-9]{1,6}\\.){2,3}[0-9]{1,6})";
const TGZ_NAME = new RegExp(`^synwave-(${Object.keys(COMPONENTS).filter((id) => id !== "analyzer").join("|")})-${VERSION_PATTERN}\\.tgz$`);
const WHEEL_NAME = new RegExp(`^synwave_analyzer-${VERSION_PATTERN}-py3-none-any\\.whl$`);

/** synwave-<component>-<major.minor.patch>.tgz, or the wheel of the analyzer, and nothing else. */
export function parseName(name: unknown): { component: Component; version: string } {
  const value = typeof name === "string" ? name : "";
  const wheel = WHEEL_NAME.exec(value);
  if (wheel !== null) return { component: "analyzer", version: wheel[1] as string };
  const match = TGZ_NAME.exec(value);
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

function safePath(path: string): boolean {
  return /^[A-Za-z0-9._@+/-]{1,255}$/.test(path) && !path.split("/").some((part) => part === "" || part === "." || part === "..");
}

/** The files of a wheel (a zip archive: stored or deflated entries only), under the same rules as those of a .tgz. */
export function readWheel(archive: Buffer): PackedFile[] {
  const files: PackedFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  try {
    let end = archive.length - 22;
    while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1;
    if (end < 0) throw new PackageError("bad_archive");
    const count = archive.readUInt16LE(end + 10);
    let offset = archive.readUInt32LE(end + 16);
    for (let index = 0; index < count; index += 1) {
      if (archive.readUInt32LE(offset) !== 0x02014b50) throw new PackageError("bad_archive");
      const method = archive.readUInt16LE(offset + 10);
      const packed = archive.readUInt32LE(offset + 20);
      const size = archive.readUInt32LE(offset + 24);
      const nameLength = archive.readUInt16LE(offset + 28);
      const mode = archive.readUInt32LE(offset + 38) >>> 16;
      const local = archive.readUInt32LE(offset + 42);
      const path = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
      offset += 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32);
      if (path.endsWith("/")) continue;
      if (!safePath(path) || (mode & 0o170000) === 0o120000) throw new PackageError("unsafe_path");
      total += size;
      if (seen.has(path) || files.length >= FILES_MAX || total > UNPACKED_MAX) throw new PackageError("bad_archive");
      seen.add(path);
      const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
      const raw = archive.subarray(start, start + packed);
      if (raw.length !== packed || (method !== 0 && method !== 8)) throw new PackageError("bad_archive");
      const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size + 1 });
      if (data.length !== size) throw new PackageError("bad_archive");
      files.push({ path, data });
    }
  } catch (error) {
    throw error instanceof PackageError ? error : new PackageError("bad_archive");
  }
  return files;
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
  const files = component === "analyzer" ? readWheel(archive) : readArchive(archive);
  const spec = COMPONENTS[component];
  if (!files.some((file) => file.path === spec.required)) throw new PackageError("wrong_content");
  if (spec.versioned !== "") {
    let stated: unknown;
    try {
      const text = files.find((file) => file.path === spec.versioned)?.data.toString("utf8") ?? "";
      stated = spec.versioned === "VERSION" ? text.trim() : (JSON.parse(text) as { version?: unknown }).version;
    } catch {
      throw new PackageError("wrong_content");
    }
    if (stated !== version) throw new PackageError("wrong_content");
  }
  return { component, version, sha256: digest, files };
}

export function extract(files: PackedFile[], folder: string, executables: readonly string[] = []): void {
  for (const file of files) {
    const target = join(folder, ...file.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data, { flag: "wx", mode: executables.includes(file.path) ? 0o755 : 0o644 });
  }
}
