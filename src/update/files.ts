// =============================================================================
// SYNWAVE - src/update/files.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Small files shared by the server and the update agent.
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** Reads a plain file and never through a link, for folders another account can write to. */
export function readPlain(path: string, limit: number): Buffer {
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(handle);
    if (!stat.isFile() || stat.size > limit) throw new Error("not a plain file within the limit");
    return readFileSync(handle);
  } finally {
    closeSync(handle);
  }
}

/** The file appears whole or not at all. */
export function writeWhole(path: string, data: string | Buffer, mode = 0o644): void {
  const part = `${path}.part`;
  rmSync(part, { force: true });
  writeFileSync(part, data, { flag: "wx", mode });
  renameSync(part, path);
}

export function readJson(path: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readPlain(path, 1024 * 1024).toString("utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
