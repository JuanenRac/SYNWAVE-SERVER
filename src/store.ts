// =============================================================================
// SYNWAVE - src/store.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The JSON files the server keeps in its data folder. A file is replaced whole
// or not at all, and only the account of the server may read it.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export function writePrivate(path: string, data: string | Buffer): void {
  const part = `${path}.part`;
  rmSync(part, { force: true });
  const handle = openSync(part, "wx", 0o600);
  try {
    writeSync(handle, typeof data === "string" ? Buffer.from(data) : data);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(part, path);
}

/** A copy made once and never written over; nothing happens without the file, and a failure stops nothing. */
export function keepCopy(path: string, copy: string): void {
  if (!existsSync(path) || existsSync(copy)) return;
  try {
    writePrivate(copy, readFileSync(path));
  } catch (error) {
    console.error("the copy of the state cannot be made:", (error as Error).message);
  }
}

export class JsonFile {
  readonly path: string;

  constructor(folder: string, name: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.path = join(folder, name);
  }

  /** null when there is no file yet; it throws when there is one that cannot be read or understood. */
  read(): unknown {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    return JSON.parse(text) as unknown;
  }

  write(value: unknown): void {
    writePrivate(this.path, JSON.stringify(value));
  }

  /** Puts a file that is not understood out of the way, without losing it. */
  setAside(stamp: number): void {
    renameSync(this.path, `${this.path}.bad-${stamp}`);
  }
}
