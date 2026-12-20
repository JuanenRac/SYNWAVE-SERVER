// =============================================================================
// SYNWAVE - src/server.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
import { Api } from "./api.ts";
import { createSynwaveServer } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startMqtt } from "./mqtt.ts";
import { loadSecurity } from "./security.ts";
import { System } from "./system.ts";

const config = loadConfig();
const system = new System(config);
const api = new Api(system, loadSecurity(config.securityFile));
createSynwaveServer(api).listen(config.port, config.host, () => {
  console.log(`SYNWAVE-SERVER listening on http://${config.host}:${config.port} (simulated subsystem, transmit inhibited)`);
});
setInterval(() => system.tick(), config.samplePeriodMs);
if (config.mqttUrl) {
  startMqtt(config.mqttUrl, system);
}
