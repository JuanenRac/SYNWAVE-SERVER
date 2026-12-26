// =============================================================================
// SYNWAVE - src/update/system.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The packages of the operating system (Debian). The server has no right to
// change them: it leaves a request in its control folder and a root program of
// SYNWAVE-OS does it with apt and writes a report. A check lists what would
// change; an upgrade names the list that was seen (its digest), so nothing else
// is installed. Never a new release of the distribution and never a restart of
// the machine. Off unless SYNWAVE_UPDATE_SYSTEM=1.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeWhole } from "./files.ts";

export interface SystemReport {
  state: "running" | "done" | "failed";
  action: "list" | "upgrade";
  finished_at: string;
  packages: { name: string; from: string | null; to: string }[];
  /** Names the list; an upgrade has to carry it. */
  digest: string;
  reboot_required: boolean;
  /** Why this list cannot be installed from here ("new_distribution"), or null. */
  blocked: string | null;
  error: string | null;
  /** The last lines apt wrote. */
  log: string[];
}

export interface SystemView {
  enabled: boolean;
  /** This installation has the program that does it. */
  available: boolean;
  /** An order is waiting to be done or being done. */
  pending: boolean;
  report: SystemReport | null;
}

const text = (value: unknown): value is string => typeof value === "string";

export class SystemPackages {
  private readonly folder: string;
  private readonly report: string;

  constructor(folder: string, report: string) {
    this.folder = folder;
    this.report = report;
  }

  static from(env: Record<string, string | undefined>): SystemPackages {
    return new SystemPackages(env.SYNWAVE_CONTROL_DIR ?? "", join(env.SYNWAVE_CONTROL_STATE_DIR || "/var/lib/synwave-control", "system.json"));
  }

  private last(): SystemReport | null {
    const found = readJson(this.report) as Partial<SystemReport> | null;
    const whole = found !== null && ["running", "done", "failed"].includes(found.state as string) && ["list", "upgrade"].includes(found.action as string) &&
      text(found.finished_at) && text(found.digest) && Array.isArray(found.packages) && Array.isArray(found.log) && typeof found.reboot_required === "boolean";
    return whole ? (found as SystemReport) : null;
  }

  view(enabled: boolean): SystemView {
    const report = this.last();
    const waiting = this.folder !== "" && existsSync(join(this.folder, "system.json"));
    return { enabled, available: this.folder !== "", pending: waiting || report?.state === "running", report };
  }

  request(order: { action: "list" } | { action: "upgrade"; digest: string }): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeWhole(join(this.folder, "system.json"), JSON.stringify(order), 0o600);
  }
}
