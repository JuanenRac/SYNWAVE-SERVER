// =============================================================================
// SYNWAVE - src/update/agent.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The update agent: one run for the request that waits, then it ends. systemd
// starts it when the request file appears (see SYNWAVE-OS). Its settings come
// from an environment file that only root can write.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Installer, type AgentOptions, type AgentSystem } from "./installer.ts";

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

const system: AgentSystem = {
  async installDependencies(folder) {
    await execute("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: folder, timeout: 600_000 });
  },
  async restart() {
    await execute("systemctl", ["restart", "synwave-server.service"], { timeout: 90_000 });
  },
  async healthy(component, version) {
    if (component === "studio") return existsSync(join(options.prefix, "studio", "dist", "index.html"));
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const answer = (await (await fetch(healthUrl, { signal: AbortSignal.timeout(2000) })).json()) as { status?: unknown; version?: unknown };
        if (answer.status === "ok" && answer.version === version) return true;
      } catch {
        // Not up yet.
      }
      await new Promise((done) => setTimeout(done, 1000));
    }
    return false;
  },
};

const report = await new Installer(options, system).run();
if (report !== null) console.log(`synwave-update: ${report.action} ${report.component ?? "?"} ${report.version ?? "?"}: ${report.state}${report.error ? ` (${report.error})` : ""}`);
