// =============================================================================
// SYNWAVE - src/blackbox.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The captures of the black box of the supervisor of SYNWAVE-CONTROL: the files
// `bb-<number>-<cause>.jsonl` of its folder, listed and handed over, with the
// mark that keeps one (`<id>.keep`). Off as shipped: without a folder there is
// nothing. The server never writes or removes a capture.
import { closeSync, lstatSync, openSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "./errors.ts";
import { isObject } from "./schema.ts";

const NAME = /^bb-(\d{1,15})-[A-Za-z0-9_]{0,40}$/;
const LISTED = 200;

export interface Capture {
  id: string;
  cause: string;
  /** The clock of the supervisor at the fault, not the time of day. */
  fault_ms: number | null;
  complete: boolean | null;
  simulated: boolean | null;
  bytes: number;
  written_at: string;
  kept: boolean;
}

function headerOf(path: string): Record<string, unknown> {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, "r");
    const buffer = Buffer.alloc(1024);
    const got = readSync(descriptor, buffer, 0, buffer.length, 0);
    const value: unknown = JSON.parse(buffer.subarray(0, got).toString("utf8").split("\n")[0] as string);
    return isObject(value) ? value : {};
  } catch {
    return {};
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

function regular(path: string): { size: number; mtime: Date } | null {
  try {
    const found = lstatSync(path);
    return found.isFile() ? found : null;
  } catch {
    return null;
  }
}

/** The captures, newest first; null when the folder cannot be read. */
export function captures(folder: string): Capture[] | null {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  const present = new Set(names);
  const number = (id: string) => Number(NAME.exec(id)?.[1] ?? 0);
  return names.filter((name) => name.endsWith(".jsonl") && NAME.test(name.slice(0, -6))).map((name) => name.slice(0, -6))
    .sort((a, b) => number(b) - number(a)).slice(0, LISTED).flatMap((id) => {
      const path = join(folder, `${id}.jsonl`);
      const found = regular(path);
      if (found === null) return [];
      const header = headerOf(path);
      const truth = (value: unknown) => (typeof value === "boolean" ? value : null);
      return [{
        id,
        cause: typeof header.cause === "string" ? header.cause.slice(0, 40) : "",
        fault_ms: typeof header.fault_ms === "number" ? header.fault_ms : null,
        complete: truth(header.complete),
        simulated: truth(header.simulated),
        bytes: found.size,
        written_at: found.mtime.toISOString(),
        kept: present.has(`${id}.keep`),
      }];
    });
}

function known(folder: string, id: string): void {
  if (folder === "") throw new ApiError("INVALID_STATE", "The black box is not set up.", { reason: "feature_off", feature: "blackbox" });
  if (!NAME.test(id) || regular(join(folder, `${id}.jsonl`)) === null) throw new ApiError("NOT_FOUND");
}

/** The folder and the name of the file of a capture that exists. */
export function captureFile(folder: string, id: string): { root: string; name: string } {
  known(folder, id);
  return { root: realpathSync(folder), name: `${id}.jsonl` };
}

/** Sets or clears the keep mark, which the supervisor respects when it makes room. */
export function keepCapture(folder: string, id: string, keep: boolean): void {
  known(folder, id);
  const mark = join(folder, `${id}.keep`);
  try {
    if (!keep) rmSync(mark, { force: true });
    else writeFileSync(mark, "", { flag: "a" });
  } catch {
    throw new ApiError("INVALID_STATE", "The folder of the black box cannot be written.", { reason: "not_writable" });
  }
}
