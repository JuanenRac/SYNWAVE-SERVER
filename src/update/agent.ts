// =============================================================================
// SYNWAVE - src/update/agent.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The update agent: one run for the request that waits, then it ends. systemd
// starts it when the request file appears (see SYNWAVE-OS). Its settings come
// from an environment file that only root can write.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Installer, type AgentOptions, type AgentSystem } from "./installer.ts";
import { COMPONENTS, type Component } from "./package.ts";

// A new agent is tried by starting it with this argument, before it replaces the one in place.
if (process.argv.includes("--self-test")) process.exit(0);

const execute = promisify(execFile);
const env = process.env;

const options: AgentOptions = {
  enabled: env.SYNWAVE_AGENT_ENABLED === "1",
  allowDowngrade: env.SYNWAVE_AGENT_ALLOW_DOWNGRADE === "1",
  publicKey: env.SYNWAVE_UPDATE_PUBLIC_KEY ?? "",
  maxBytes: (Number(env.SYNWAVE_UPDATE_MAX_MB) || 50) * 1024 * 1024,
  spool: env.SYNWAVE_UPDATE_DIR || "/var/lib/synwave/update",
  state: env.SYNWAVE_UPDATE_STATE_DIR || "/var/lib/synwave-update",
  prefix: env.SYNWAVE_UPDATE_PREFIX || "/opt/synwave",
};
const healthUrl = env.SYNWAVE_AGENT_HEALTH_URL || "http://127.0.0.1:8470/api/health";
const analyzerUrl = env.SYNWAVE_AGENT_ANALYZER_HEALTH_URL || "http://127.0.0.1:8472/api/health";

const folderOf = (component: Component): string => join(options.prefix, COMPONENTS[component].link);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The state systemd gives a unit: "active", "inactive" (not switched on), "activating" (starting over and over), "failed". */
async function unitState(unit: string): Promise<string> {
  try {
    return (await execute("systemctl", ["is-active", unit])).stdout.trim();
  } catch (error) {
    return String((error as { stdout?: unknown }).stdout ?? "").trim() || "unknown";
  }
}

async function answers(url: string, version: string): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const answer = (await (await fetch(url, { signal: AbortSignal.timeout(2000) })).json()) as { status?: unknown; version?: unknown };
      if ((answer.status === undefined || answer.status === "ok") && answer.version === version) return true;
    } catch {
      // Not up yet.
    }
    await pause(1000);
  }
  return false;
}

/** A unit that was switched on has to stay up; one that is off stays off and is not a failure. */
async function settled(unit: string): Promise<boolean> {
  await pause(5000);
  const state = await unitState(unit);
  return state === "active" || state === "inactive";
}

/** The encoder reads a silent configuration with --check: a program of another processor or a missing library fails here. */
async function encoderRuns(folder: string): Promise<boolean> {
  const work = mkdtempSync(join(tmpdir(), "synwave-check-"));
  try {
    const file = join(work, "probe.conf");
    writeFileSync(file, "source = silence\nchannel_mode = mono\n");
    await execute(join(folder, "synwave-encoderd"), ["--config", file, "--check"], { timeout: 30_000 });
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** True when the program starts at all: whatever it answers to --help, only a program that cannot be loaded fails. */
async function loads(program: string): Promise<boolean> {
  try {
    await execute(program, ["--help"], { timeout: 30_000 });
    return true;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "number" && code < 126;
  }
}

async function imports(folder: string, module: string): Promise<boolean> {
  await execute("/usr/bin/python3", ["-c", `import ${module}`], { env: { PYTHONPATH: folder, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 60_000 });
  return true;
}

const RESTARTS: Partial<Record<Component, string[]>> = {
  server: ["restart", "synwave-server.service"],
  mux: ["try-restart", "synwave-stations.service"],
  encoder: ["try-restart", "synwave-stations.service"],
  analyzer: ["try-restart", "synwave-analyzer.service"],
  // One run of root that writes the units of the new release, restarts what was running and undoes itself when that does not answer.
  os: ["restart", "synwave-os-apply.service"],
};

const system: AgentSystem = {
  async installDependencies(folder) {
    await execute("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: folder, timeout: 600_000 });
  },
  async restart(component) {
    const order = RESTARTS[component];
    if (order !== undefined) await execute("systemctl", order, { timeout: 600_000 });
  },
  async healthy(component, version) {
    const folder = folderOf(component);
    switch (component) {
      case "server":
        return answers(healthUrl, version);
      case "studio":
        return existsSync(join(folder, "dist", "index.html"));
      case "analyzer":
        return (await unitState("synwave-analyzer.service")) === "inactive" ? imports(folder, "synwave_analyzer") : answers(analyzerUrl, version);
      case "mux":
        return (await loads(join(folder, "synwave-muxd"))) && (await imports(folder, "synwave_stations")) && settled("synwave-stations.service");
      case "encoder":
        return (await encoderRuns(folder)) && settled("synwave-stations.service");
      case "tools":
        return imports(folder, "synwave_tools.receiver");
      case "os":
        // synwave-os-apply ended well, or restart() above would have thrown.
        return true;
      case "agent":
        await execute(process.execPath, [join(folder, "update-agent.mjs"), "--self-test"], { timeout: 30_000 });
        return true;
    }
  },
};

const report = await new Installer(options, system).run();
if (report !== null) console.log(`synwave-update: ${report.action} ${report.component ?? "?"} ${report.version ?? "?"}: ${report.state}${report.error ? ` (${report.error})` : ""}`);
