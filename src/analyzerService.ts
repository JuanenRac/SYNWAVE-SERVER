// =============================================================================
// SYNWAVE - src/analyzerService.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// Switching the RF analyzer service of this computer on or off. The server has
// no right to do it: it leaves a request in a folder of its own, and a small
// program of the installation (SYNWAVE-OS), run by the service manager, does it.
// The request says only on or off. Without SYNWAVE_CONTROL_DIR there is none.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isObject } from "./schema.ts";
import { writeWhole } from "./update/files.ts";

export interface AnalyzerServiceView {
  /** The program of the analyzer is on this computer. */
  installed: boolean;
  /** Chosen on; a service that does not answer is told by the analyzer readings. */
  on: boolean;
  /** A request is waiting to be done. */
  pending: boolean;
  /** How the last request ended; null when none was done. */
  last: { on: boolean; ok: boolean; finished_at: string } | null;
}

export class AnalyzerService {
  private readonly folder: string;
  private readonly program: string;
  private readonly offMarker: string;
  private readonly report: string;

  constructor(folder: string, program: string, offMarker: string, report: string) {
    this.folder = folder;
    this.program = program;
    this.offMarker = offMarker;
    this.report = report;
  }

  static from(env: Record<string, string | undefined>): AnalyzerService | undefined {
    const folder = env.SYNWAVE_CONTROL_DIR ?? "";
    if (folder === "") return undefined;
    return new AnalyzerService(
      folder,
      env.SYNWAVE_ANALYZER_DIR || "/opt/synwave/analyzer",
      env.SYNWAVE_ANALYZER_OFF_FILE || "/etc/synwave/analyzer.off",
      join(env.SYNWAVE_CONTROL_STATE_DIR || "/var/lib/synwave-control", "report.json"),
    );
  }

  private lastReport(): AnalyzerServiceView["last"] {
    try {
      const found = JSON.parse(readFileSync(this.report, "utf8")) as unknown;
      if (!isObject(found) || typeof found.on !== "boolean" || typeof found.ok !== "boolean" || typeof found.finished_at !== "string") return null;
      return { on: found.on, ok: found.ok, finished_at: found.finished_at };
    } catch {
      return null;
    }
  }

  view(): AnalyzerServiceView {
    const installed = existsSync(this.program);
    return {
      installed,
      on: installed && !existsSync(this.offMarker),
      pending: existsSync(join(this.folder, "analyzer.json")),
      last: this.lastReport(),
    };
  }

  /** The last request wins. */
  request(on: boolean): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeWhole(join(this.folder, "analyzer.json"), JSON.stringify({ on }), 0o600);
  }
}
