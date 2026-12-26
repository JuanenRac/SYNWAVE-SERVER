// =============================================================================
// SYNWAVE - tools/run_pc.mjs
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The server (simulated subsystem, this computer only) and the USB link with the screen, on a PC without systemd,
// Windows or Linux. For trying a screen: build first (npm run build), then node tools/run_pc.mjs [COMn|/dev/...].
// A token for the bridge is made at each start and kept in the folder of the user; none is written in any script.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
// the built programs: dist/ of the repository, or beside this file
const programs = existsSync(join(here, "hmi-bridge.mjs")) ? here : join(here, "..", "dist");
for (const name of ["server.mjs", "hmi-bridge.mjs"]) {
  if (!existsSync(join(programs, name))) {
    console.error(`${name} is missing: run npm ci and npm run build first`);
    process.exit(1);
  }
}

const folder = join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "synwave-pc-bench");
const data = join(folder, "data");
mkdirSync(data, { recursive: true });
const token = randomBytes(32).toString("hex");
const tokenFile = join(folder, "hmi.token");
const securityFile = join(folder, "security.json");
writeFileSync(tokenFile, token + "\n", { mode: 0o600 });
writeFileSync(securityFile, JSON.stringify({
  tokens: [{ actor: "hmi-bridge", role: "operator", panel: true, token_sha256: createHash("sha256").update(token).digest("hex") }],
}), { mode: 0o600 });

// The simulated unit of this bench has a model name, so that the screens have one to show. No figure of a real one.
const equipmentFile = join(data, "equipment.json");
if (!existsSync(equipmentFile)) {
  writeFileSync(equipmentFile, JSON.stringify({
    version: 1, revision: 1, set_by: "run_pc", set_at: new Date().toISOString(),
    profile: { purpose: "FM_DAB", dac_module: null, power_model: { id: "SIMULATED-BENCH" } },
  }));
}

const env = {
  ...process.env,
  SYNWAVE_HOST: "127.0.0.1",
  SYNWAVE_PORT: process.env.SYNWAVE_PORT || "8470",
  SYNWAVE_DATA_DIR: data,
  SYNWAVE_SECURITY_FILE: securityFile,
  SYNWAVE_BACKEND: "simulator",
  SYNWAVE_HMI_USB: "1",
  SYNWAVE_HMI_TOKEN_FILE: tokenFile,
  SYNWAVE_HMI_PORT: process.argv[2] || process.env.SYNWAVE_HMI_PORT || "auto",
  SYNWAVE_HMI_API: process.env.SYNWAVE_HMI_API || "1",
  SYNWAVE_HMI_LIVE: process.env.SYNWAVE_HMI_LIVE || "1",
};
console.log("SIMULATED DATA: no transmitter is behind this server and nothing emits.");
console.log(`Only this computer: http://127.0.0.1:${env.SYNWAVE_PORT}. Ctrl+C stops both programs.`);
const children = ["server.mjs", "hmi-bridge.mjs"].map((name) => spawn(process.execPath, [join(programs, name)], { env, stdio: "inherit" }));
const stop = () => children.forEach((child) => child.kill());
for (const child of children) child.on("exit", (code) => {
  stop();
  process.exitCode ||= code ?? 0;
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stop);
