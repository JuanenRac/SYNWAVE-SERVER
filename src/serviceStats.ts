// =============================================================================
// SYNWAVE - src/serviceStats.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Processor time and memory of the services of this computer, as the control
// groups of systemd (version 2) count them. Read only. What cannot be read is
// null; on a system without control groups every service is unknown.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const UNIT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}(@[A-Za-z0-9_.-]{1,40})?\.service$/;
export const DEFAULT_UNITS = ["synwave-server.service", "synwave-stations.service", "synwave-chain.service"];

export interface ServiceStat {
  unit: string;
  state: "running" | "not_running" | "unknown";
  memory_bytes: number | null;
  /** Of one processor: 100 is a whole core. Null until there are two readings. */
  cpu_percent: number | null;
}

/** The unit names of SYNWAVE_SERVICE_UNITS: empty is the usual three, "none" is no unit at all. */
export function serviceUnitsFrom(value: string): string[] {
  if (value === "") return DEFAULT_UNITS;
  if (value === "none") return [];
  const units = value.split(",").map((unit) => unit.trim()).filter(Boolean);
  if (units.length > 16 || !units.every((unit) => UNIT.test(unit))) {
    throw new Error("SYNWAVE_SERVICE_UNITS is none or at most 16 unit names ending in .service, separated by commas");
  }
  return units;
}

function folderOf(root: string, unit: string): string {
  const at = unit.indexOf("@");
  if (at < 0) return join(root, "system.slice", unit);
  // An instance of a template lives in a slice of its template.
  return join(root, "system.slice", `system-${unit.slice(0, at).replaceAll("-", "\\x2d")}.slice`, unit);
}

const read = (path: string, pattern: RegExp): number | null => {
  try {
    const found = pattern.exec(readFileSync(path, "utf8"));
    return found === null ? null : Number(found[1]);
  } catch {
    return null;
  }
};

export class ServiceStats {
  private readonly units: string[];
  private readonly root: string;
  private readonly mono: () => number;
  private readonly seen = new Map<string, { at: number; usage: number; percent: number | null }>();

  constructor(units: string[], root: string, mono: () => number) {
    this.units = units;
    this.root = root;
    this.mono = mono;
  }

  read(): ServiceStat[] {
    const known = existsSync(join(this.root, "system.slice"));
    return this.units.map((unit) => {
      const folder = folderOf(this.root, unit);
      if (!known || !existsSync(folder)) {
        this.seen.delete(unit);
        return { unit, state: known ? "not_running" : "unknown", memory_bytes: null, cpu_percent: null };
      }
      return { unit, state: "running", memory_bytes: read(join(folder, "memory.current"), /^(\d+)/), cpu_percent: this.cpu(unit, folder) };
    });
  }

  /** The share since the reading before, at least a second apart, so that several clients see the same figure. */
  private cpu(unit: string, folder: string): number | null {
    const usage = read(join(folder, "cpu.stat"), /^usage_usec (\d+)$/m);
    if (usage === null) return null;
    const now = this.mono();
    const before = this.seen.get(unit);
    if (before === undefined || usage < before.usage) {
      this.seen.set(unit, { at: now, usage, percent: null });
      return null;
    }
    if (now - before.at < 1000) return before.percent;
    const percent = Math.round(((usage - before.usage) / ((now - before.at) * 1000)) * 1000) / 10;
    this.seen.set(unit, { at: now, usage, percent });
    return percent;
  }
}
