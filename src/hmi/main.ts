// =============================================================================
// SYNWAVE - src/hmi/main.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The program hmi-bridge (dist/hmi-bridge.mjs).
import { runBridge } from "./bridge.ts";
import { loadBridgeConfig } from "./config.ts";

const config = loadBridgeConfig(process.env);
if (!config.enabled) {
  console.log("hmi-bridge is switched off (SYNWAVE_HMI_USB)");
} else {
  if (config.tokenFile === "") console.log("no SYNWAVE_HMI_TOKEN_FILE: the screen is told nothing but UNKNOWN");
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
  await runBridge(config, stop.signal);
}
